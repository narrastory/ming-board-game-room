// Batched Xiangqi MCTS engine for self-play and arena matches.
//
// The engine owns rules (Px0 ChessBoard / PositionHistory), search trees,
// Gumbel / PUCT selection, move choice and training-sample bookkeeping.
// Python only runs the network: it asks a pool for a batch of encoded leaves
// (`xq_pool_collect`), evaluates them on the GPU and hands the gathered
// policy logits and WDL back (`xq_pool_apply`).  Many games run per pool and
// leaf collection / backup is parallelised across games with worker threads.
//
// Build: python build_native.py (links Px0 chess/board.cc, chess/position.cc, utils/logging.cc).
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>
#include <numeric>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "chess/position.h"

#if defined(_WIN32)
#define XQ_EXPORT __declspec(dllexport)
#else
#define XQ_EXPORT __attribute__((visibility("default")))
#endif

using lczero::BitBoard;
using lczero::ChessBoard;
using lczero::GameResult;
using lczero::Move;
using lczero::MoveList;
using lczero::Position;
using lczero::PositionHistory;
using lczero::Square;

namespace {

constexpr int kActions = 2062;
constexpr int kMaxLegal = 192;
constexpr int kOutStride = kMaxLegal + 3;  // gathered logits, then W, D, L
constexpr int kNoValue = 2;                // "no adjudicated result"

std::mutex g_error_mutex;
std::string g_error;

void SetError(const std::string& message) {
  std::lock_guard<std::mutex> lock(g_error_mutex);
  g_error = message;
}

int16_t g_action[90 * 90];

bool InSet(const int (*set)[2], int count, int file, int rank) {
  for (int i = 0; i < count; ++i)
    if (set[i][0] == file && set[i][1] == rank) return true;
  return false;
}

// Mirrors ming_xiangqi.network.action_table(): lexicographic by (file, rank) of source,
// then destination; squares are rank * 9 + file.
void InitActions() {
  static const int advisors[][2] = {{3, 0}, {5, 0}, {4, 1}, {3, 2}, {5, 2}};
  static const int elephants[][2] = {{0, 2}, {2, 0}, {2, 4}, {4, 2}, {6, 0}, {6, 4}, {8, 2}};
  std::fill(std::begin(g_action), std::end(g_action), int16_t(-1));
  int index = 0;
  for (int f1 = 0; f1 < 9; ++f1)
    for (int r1 = 0; r1 < 10; ++r1)
      for (int f2 = 0; f2 < 9; ++f2)
        for (int r2 = 0; r2 < 10; ++r2) {
          const int dx = std::abs(f1 - f2), dy = std::abs(r1 - r2);
          const bool straight = dx + dy > 0 && dx * dy == 0;
          const bool horse = dx * dy == 2;
          const bool advisor = dx == 1 && dy == 1 && InSet(advisors, 5, f1, r1) && InSet(advisors, 5, f2, r2);
          const bool elephant = dx == 2 && dy == 2 && InSet(elephants, 7, f1, r1) && InSet(elephants, 7, f2, r2);
          if (straight || horse || advisor || elephant)
            g_action[(r1 * 9 + f1) * 90 + r2 * 9 + f2] = int16_t(index++);
        }
  if (index != kActions) throw std::runtime_error("Action table size mismatch");
}

inline int ActionOf(Move move) {
  return g_action[move.from().as_idx() * 90 + move.to().as_idx()];
}

inline uint16_t RawOf(Move move) { return uint16_t(move.from().as_idx() << 7 | move.to().as_idx()); }

inline Move MoveFromRaw(uint16_t raw) {
  return Move::White(Square::FromIdx((raw >> 7) & 127), Square::FromIdx(raw & 127));
}

// Absolute (red-fixed) square index of a move given in mover perspective.
inline uint16_t AbsolutePacked(Move move, bool black) {
  if (black) move.Flip();
  return uint16_t(90 * move.from().as_idx() + move.to().as_idx());
}

std::string SquareName(int sq) {
  std::string s;
  s += char('a' + sq % 9);
  s += char('0' + sq / 9);
  return s;
}

std::string MoveName(Move move, bool black) {
  const uint16_t packed = AbsolutePacked(move, black);
  return SquareName(packed / 90) + SquareName(packed % 90);
}

// Absolute ICCS-like move ("h2e2") to mover-perspective Move.
Move ParseAbsolute(const std::string& text, bool black) {
  if (text.size() != 4 || text[0] < 'a' || text[0] > 'i' || text[2] < 'a' || text[2] > 'i' ||
      text[1] < '0' || text[1] > '9' || text[3] < '0' || text[3] > '9')
    throw std::invalid_argument("Invalid move text: " + text);
  const int from = (text[1] - '0') * 9 + (text[0] - 'a');
  const int to = (text[3] - '0') * 9 + (text[2] - 'a');
  Move move = Move::White(Square::FromIdx(from), Square::FromIdx(to));
  if (black) move.Flip();
  return move;
}

struct Outcome {
  int value = 0;  // from the side to move
  int cause = 0;  // 0 none, 1 mate, 2 stalemate, 3 repetition, 4 material, 5 no capture
};

const char* kCauses[] = {"", "mate", "stalemate", "repetition", "material", "no_capture",
                         "ply_cap", "resign", "mate_proof", "solved"};
constexpr int kPlyCap = 6, kResign = 7, kMateProof = 8, kSolved = 9;

Outcome Adjudicate(const PositionHistory& state, bool no_moves) {
  const auto& pos = state.Last();
  const auto& board = pos.GetBoard();
  if (no_moves) return {-1, board.IsUnderCheck() ? 1 : 2};
  if (pos.GetRepetitions() >= 2) {
    const auto result = state.ComputeGameResult();
    if (result == GameResult::DRAW) return {0, 3};
    if (result != GameResult::UNDECIDED) {
      const int value = ((result == GameResult::BLACK_WON) == state.IsBlackToMove()) ? 1 : -1;
      return {value, 3};
    }
  } else if (!board.HasMatingMaterial()) {
    return {0, 4};
  } else if (pos.GetRule50Ply() >= 120) {
    return {0, 5};
  }
  return {};
}

// Same input as xiangqi_mcts.encode_position(frames=1): the board from the
// side to move, our pieces RACPNBK = 1..7 and theirs 8..14.
void Encode(const Position& pos, uint8_t* pieces, float* rules, uint8_t* repetition) {
  const ChessBoard& b = pos.GetBoard();
  std::memset(pieces, 0, 90);
  const BitBoard ours = b.ours(), theirs = b.theirs();
  const BitBoard types[7] = {b.rooks(), b.advisors(), b.cannons(), b.pawns(),
                             b.knights(), b.bishops(), b.kings()};
  for (int t = 0; t < 7; ++t) {
    for (auto sq : types[t] & ours) pieces[sq.as_idx()] = uint8_t(t + 1);
    for (auto sq : types[t] & theirs) pieces[sq.as_idx()] = uint8_t(t + 8);
  }
  const bool repeated = pos.GetRepetitions() > 0;
  rules[0] = pos.IsBlackToMove() ? 1.0f : 0.0f;
  rules[1] = repeated ? 1.0f : 0.0f;
  rules[2] = float(pos.GetRule50Ply()) / 119.0f;
  *repetition = repeated;
}

// ---------------------------------------------------------------- mate probe

struct MateBudget {
  int limit;
  int used = 0;
  bool Available() const { return used < limit; }
};

bool ProveCheckingWin(PositionHistory& history, bool attacker_black, int depth, bool require_check,
                      MateBudget& budget, Move* root_move) {
  if (!budget.Available()) return false;
  ++budget.used;
  const auto& board = history.Last().GetBoard();
  if (require_check && !board.IsUnderCheck()) return false;
  const auto moves = board.GenerateLegalMoves();
  const auto outcome = Adjudicate(history, moves.empty());
  const bool attacking = history.IsBlackToMove() == attacker_black;
  if (outcome.cause) return (attacking ? outcome.value : -outcome.value) == 1;
  if (depth == 0) return false;
  for (const Move move : moves) {
    if (!budget.Available()) return false;
    history.Append(move);
    const bool proved = ProveCheckingWin(history, attacker_black, depth - 1, attacking, budget, nullptr);
    history.Pop();
    if (attacking && proved) {
      if (root_move) *root_move = move;
      return true;
    }
    if (!attacking && !proved) return false;
  }
  return !attacking;
}

// --------------------------------------------------------------- worker pool

class Workers {
 public:
  explicit Workers(int threads) {
    for (int i = 1; i < threads; ++i) threads_.emplace_back([this] { Loop(); });
  }
  ~Workers() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stop_ = true;
    }
    wake_.notify_all();
    for (auto& t : threads_) t.join();
  }

  // Runs fn(i) for i in [0, count) on all threads; rethrows the first error.
  void Run(int count, const std::function<void(int)>& fn) {
    if (count <= 0) return;
    if (threads_.empty() || count == 1) {
      for (int i = 0; i < count; ++i) fn(i);
      return;
    }
    {
      std::lock_guard<std::mutex> lock(mutex_);
      fn_ = &fn;
      count_ = count;
      next_.store(0);
      busy_ = int(threads_.size());
      error_ = nullptr;
      ++generation_;
    }
    wake_.notify_all();
    Work();
    std::unique_lock<std::mutex> lock(mutex_);
    done_.wait(lock, [this] { return busy_ == 0; });
    fn_ = nullptr;
    if (error_) std::rethrow_exception(error_);
  }

 private:
  void Work() {
    for (;;) {
      const int i = next_.fetch_add(1);
      if (i >= count_) return;
      try {
        (*fn_)(i);
      } catch (...) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!error_) error_ = std::current_exception();
      }
    }
  }

  void Loop() {
    uint64_t seen = 0;
    for (;;) {
      {
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait(lock, [&] { return stop_ || generation_ != seen; });
        if (stop_) return;
        seen = generation_;
      }
      Work();
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (--busy_ == 0) done_.notify_one();
      }
    }
  }

  std::vector<std::thread> threads_;
  std::mutex mutex_;
  std::condition_variable wake_, done_;
  const std::function<void(int)>* fn_ = nullptr;
  int count_ = 0;
  std::atomic<int> next_{0};
  int busy_ = 0;
  uint64_t generation_ = 0;
  bool stop_ = false;
  std::exception_ptr error_;
};

}  // namespace

// ------------------------------------------------------------------ config

extern "C" {

struct XqPlayerConfig {
  int32_t algorithm;        // 0 PUCT, 1 Gumbel
  int32_t sims;             // simulations of a full search
  int32_t sims_fast;        // simulations of a fast search (playout cap randomisation), 0 = off
  float p_full;             // probability of a full search when sims_fast > 0
  float cpuct;              // PUCT exploration
  float cpuct_base;         // cpuct growth base
  float cpuct_factor;       // cpuct growth factor (0 = constant)
  float fpu_reduction;      // first-play urgency reduction, interior nodes
  float fpu_reduction_root; // first-play urgency reduction, root
  float policy_temp;        // softmax temperature for PUCT priors
  int32_t gumbel_m;         // root actions considered by Gumbel sequential halving
  float gumbel_c_visit;     // sigma(q) = (c_visit + max N) * c_scale * q
  float gumbel_c_scale;
  int32_t gumbel_noise;     // sample Gumbel noise at the root (self-play exploration)
  int32_t gumbel_interior;  // 1: Gumbel MuZero deterministic interior selection, 0: PUCT
  float dirichlet_alpha;    // PUCT root noise, 0 = off
  float dirichlet_frac;
  int32_t temp_plies;       // PUCT: sample proportional to visits for the first plies
  int32_t tree_reuse;
  int32_t mate_nodes;       // root checking-win probe budget, 0 = off
  int32_t mate_depth;
  int32_t fpu_absolute;     // 1: unvisited children use fpu_reduction(_root) as an absolute Q
  int32_t solver;           // MCTS-Solver: propagate proven wins / losses / draws through the tree
  int32_t mate_child_nodes; // checking-win probe of each root child (opponent to move), 0 = off
  int32_t mate_child_depth;
  int32_t net;              // network id used for this player's leaves
};

struct XqPoolConfig {
  XqPlayerConfig players[2];
  int32_t mode;              // 0 self-play (player 0 both colours, samples), 1 arena
  int32_t concurrent;        // simultaneous games
  int32_t total_games;       // self-play: games to play (0 = unlimited); arena: schedule length
  int32_t leaves_per_game;   // leaves collected per game per batch
  int32_t max_plies;         // half moves played after the opening
  float resign_threshold;    // mover root q below this counts towards resignation (<= -1 disables)
  int32_t resign_plies;      // consecutive own moves below the threshold
  float resign_disable_frac; // fraction of self-play games that never resign
  int32_t threads;
  uint64_t seed;
};

}  // extern "C"

namespace {

// --------------------------------------------------------------------- tree

enum : uint8_t { kNew = 0, kPending = 1, kExpanded = 2, kTerminal = 3 };

struct Node {
  int32_t first = -1;     // first child index
  int16_t nchild = 0;
  int16_t action = -1;    // action index, parent's perspective
  uint16_t move = 0;      // raw move, parent's perspective
  uint8_t state = kNew;
  int8_t terminal = 0;    // value for the side to move at this node
  int8_t solved = 0;      // 1 when the game-theoretic value is known
  int8_t svalue = 0;      // proven value for the side to move at this node
  float prior = 0.f;
  float logit = 0.f;      // log-softmax of the network policy
  float vnet = 0.f;       // network value, own perspective
  int32_t n = 0;
  int32_t inflight = 0;
  double w = 0.0;         // value sum from the parent's perspective
  double d = 0.0;         // draw probability sum
};

struct Tree {
  std::vector<Node> nodes;
  Tree() { Reset(); }
  void Reset() {
    nodes.clear();
    nodes.emplace_back();
  }
  Node& root() { return nodes[0]; }

  // Keep only the subtree below `child` (a child of the root).
  void Advance(int child) {
    std::vector<Node> out;
    out.reserve(nodes.size());
    out.push_back(nodes[child]);
    for (size_t i = 0; i < out.size(); ++i) {
      const int first = out[i].first;
      if (first < 0) continue;
      const int count = out[i].nchild;
      out[i].first = int(out.size());
      for (int c = 0; c < count; ++c) out.push_back(nodes[first + c]);
    }
    for (auto& node : out) {
      node.inflight = 0;
      if (node.state == kPending) {  // never expected; drop the stale expansion
        node.state = kNew;
        node.first = -1;
        node.nchild = 0;
      }
    }
    nodes.swap(out);
  }
};

struct Sample {
  uint8_t pieces[90];
  float rules[3];
  uint8_t black;
  uint8_t full;
  int16_t count;
  int16_t idx[kMaxLegal];
  float prob[kMaxLegal];
  float root_wdl[3];
  int32_t ply;
};

struct OutSample {
  Sample s;
  float z[3];
  int32_t z_known;
  int32_t game;
};

struct Leaf {
  int32_t node;
  std::vector<int32_t> path;
};

struct Stats {
  int64_t evals = 0, sims = 0, moves = 0, collisions = 0, mate_proofs = 0, mate_nodes = 0, child_proofs = 0,
          solved_roots = 0;
};

std::vector<float> SequenceOfVisits(int m, int n, std::vector<int>* phases) {
  std::vector<float> seq;
  if (phases) phases->clear();
  if (m <= 1) {
    for (int i = 0; i < n; ++i) {
      seq.push_back(float(i));
      if (phases) phases->push_back(0);
    }
    return seq;
  }
  const int log2max = int(std::ceil(std::log2(double(m))));
  std::vector<int> visits(m, 0);
  int considered = m, phase = 0;
  while (int(seq.size()) < n) {
    const int extra = std::max(1, n / (log2max * considered));
    for (int e = 0; e < extra; ++e) {
      for (int i = 0; i < considered; ++i) {
        seq.push_back(float(visits[i]));
        if (phases) phases->push_back(phase);
      }
      for (int i = 0; i < considered; ++i) ++visits[i];
    }
    considered = std::max(2, considered / 2);
    ++phase;
  }
  seq.resize(n);
  if (phases) phases->resize(n);
  return seq;
}

class Pool;

class Game {
 public:
  Game(Pool* pool, int serial, int opening, int red_player, uint64_t seed);

  bool finished() const { return finished_; }
  int serial() const { return serial_; }

  // Plays out any completed searches and gathers up to `limit` leaves for `net`.
  void Collect(int net, int limit);
  void Apply(const float* rows, int count);
  void Advance();

  // Staging written by Collect().
  int staged = 0;
  std::vector<uint8_t> st_pieces, st_rep;
  std::vector<float> st_rules;
  std::vector<int64_t> st_idx;
  std::vector<int32_t> st_count;
  std::vector<Leaf> leaves;
  Stats stats;

  std::vector<OutSample> out_samples;
  std::string record;

 private:
  enum Select { kLeaf, kBacked, kCollision, kWait };

  int Mover() const { return hist_.IsBlackToMove() ? 1 : 0; }
  int PlayerToMove() const;
  const XqPlayerConfig& Cfg() const;
  Tree& TreeToMove() { return trees_[PlayerToMove()]; }

  void StartMove();
  void PrepareRoot();
  bool SearchDone();
  int BudgetUsed(bool with_inflight);
  Select SelectLeaf(int slot);
  int SelectChild(Tree& tree, int node, bool root);
  int SelectPuct(Tree& tree, int node, bool root);
  int SelectGumbelInterior(Tree& tree, int node);
  int SelectGumbelRoot(Tree& tree);
  void CompletedQ(Tree& tree, int node, std::vector<float>& out);
  void Backup(Tree& tree, const std::vector<int32_t>& path, double value, double draw);
  bool TrySolve(Tree& tree, int node);
  void Propagate(Tree& tree, const std::vector<int32_t>& path);
  bool RootSolved() { return Cfg().solver && TreeToMove().root().solved; }
  bool Losing(const Node& child) const { return Cfg().solver && child.solved && child.svalue == 1; }
  int SolvedChoice(Tree& tree);
  void ProbeChildren(Tree& tree);
  void Expand(Tree& tree, int node, const float* row);
  void MakeMove();
  void PlayMove(Move move, double root_q);
  void Finish(int red_value, int cause);

  Pool* pool_;
  int serial_, opening_, red_player_;
  std::mt19937_64 rng_;
  PositionHistory hist_, scratch_;
  Tree trees_[2];
  int opening_plies_ = 0;

  // Current move search state.
  bool started_ = false;
  bool prepared_ = false;
  bool full_ = true;
  int sims_ = 0;
  std::vector<int32_t> base_;          // child visits at move start
  std::vector<float> gumbel_;          // per child
  std::vector<int32_t> considered_;    // child offsets
  std::vector<float> seq_;
  std::vector<int> phases_;
  bool forced_proof_ = false;
  Move proof_move_;

  std::vector<std::string> moves_;
  std::vector<float> move_q_;
  std::vector<Sample> samples_;
  int resign_count_[2] = {0, 0};
  bool resign_disabled_ = false;
  int would_resign_ply_ = -1;
  int would_resign_value_ = 0;
  bool finished_ = false;
  std::vector<float> scratch_q_;
  std::vector<int32_t> path_;
};

class Pool {
 public:
  Pool(const XqPoolConfig& cfg, const char* openings, const int32_t* schedule, int schedule_len)
      : cfg(cfg), workers_(std::max(1, cfg.threads)), rng_(cfg.seed) {
    if (cfg.mode != 0 && cfg.mode != 1) throw std::invalid_argument("mode must be 0 or 1");
    if (cfg.concurrent <= 0 || cfg.leaves_per_game <= 0 || cfg.max_plies <= 0)
      throw std::invalid_argument("concurrent, leaves_per_game and max_plies must be positive");
    for (int p = 0; p < 2; ++p) {
      const auto& pc = cfg.players[p];
      if (pc.algorithm != 0 && pc.algorithm != 1) throw std::invalid_argument("algorithm must be 0 or 1");
      if (pc.sims <= 0 || pc.sims_fast < 0) throw std::invalid_argument("simulation budgets must be positive");
      if (pc.algorithm == 1 && pc.gumbel_m <= 0) throw std::invalid_argument("gumbel_m must be positive");
    }
    ParseOpenings(openings ? openings : "");
    if (cfg.mode == 1) {
      if (!schedule || schedule_len <= 0) throw std::invalid_argument("arena mode needs a schedule");
      for (int i = 0; i < schedule_len; ++i) {
        const int opening = schedule[2 * i], red = schedule[2 * i + 1];
        if (opening < 0 || opening >= int(openings_.size()) || (red != 0 && red != 1))
          throw std::invalid_argument("invalid arena schedule entry");
        schedule_.push_back({opening, red});
      }
      total_ = schedule_len;
    } else {
      total_ = cfg.total_games > 0 ? cfg.total_games : -1;
    }
    slots_.resize(cfg.concurrent);
    const int rows = cfg.concurrent * cfg.leaves_per_game;
    row_game_.reserve(rows);
  }

  struct Opening {
    std::string fen;
    std::vector<std::string> moves;
  };

  const Opening& opening(int i) const { return openings_[i]; }
  int opening_count() const { return int(openings_.size()); }

  bool Active() const { return started_ < total_ || total_ < 0 || AnyRunning(); }

  int Collect(int net, uint8_t* pieces, uint8_t* rep, float* rules, int64_t* idx, int32_t* count) {
    if (!row_game_.empty()) throw std::logic_error("collect called with unapplied rows");
    Refill();
    const int k = cfg.leaves_per_game;
    workers_.Run(int(slots_.size()), [&](int i) {
      if (slots_[i] && !slots_[i]->finished()) slots_[i]->Collect(net, k);
    });
    Harvest();
    int rows = 0;
    for (int i = 0; i < int(slots_.size()); ++i) {
      Game* g = slots_[i].get();
      if (!g || g->staged == 0) continue;
      const int s = g->staged;
      std::memcpy(pieces + size_t(rows) * 90, g->st_pieces.data(), size_t(s) * 90);
      std::memcpy(rep + rows, g->st_rep.data(), size_t(s));
      std::memcpy(rules + size_t(rows) * 3, g->st_rules.data(), size_t(s) * 3 * sizeof(float));
      std::memcpy(idx + size_t(rows) * kMaxLegal, g->st_idx.data(), size_t(s) * kMaxLegal * sizeof(int64_t));
      std::memcpy(count + rows, g->st_count.data(), size_t(s) * sizeof(int32_t));
      row_game_.push_back({i, rows, s});
      rows += s;
    }
    return rows;
  }

  void Apply(const float* out, int rows) {
    int expected = 0;
    for (auto& r : row_game_) expected += r.count;
    if (rows != expected) throw std::invalid_argument("apply row count does not match collect");
    workers_.Run(int(row_game_.size()), [&](int j) {
      const auto& r = row_game_[j];
      slots_[r.slot]->Apply(out + size_t(r.first) * kOutStride, r.count);
    });
    row_game_.clear();
    Harvest();
  }

  void GetStats(int64_t* out) const {
    int running = 0;
    for (auto& s : slots_) running += s && !s->finished();
    out[0] = running;
    out[1] = started_;
    out[2] = finished_games_;
    out[3] = totals_.moves;
    out[4] = totals_.sims;
    out[5] = totals_.evals;
    out[6] = int64_t(samples_.size());
    out[7] = totals_.collisions;
    out[8] = totals_.mate_proofs;
    out[9] = totals_.mate_nodes;
    out[10] = totals_.child_proofs;
    out[11] = totals_.solved_roots;
  }

  std::vector<OutSample> samples_;
  std::string records_;
  XqPoolConfig cfg;

 private:
  struct RowGroup {
    int slot, first, count;
  };

  bool AnyRunning() const {
    for (auto& s : slots_)
      if (s && !s->finished()) return true;
    return false;
  }

  void ParseOpenings(const std::string& text) {
    std::istringstream lines(text);
    std::string line;
    while (std::getline(lines, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.find_first_not_of(" \t") == std::string::npos) continue;
      Opening o;
      std::string moves = line;
      const auto semi = line.find(';');
      if (semi != std::string::npos) {
        o.fen = line.substr(0, semi);
        moves = line.substr(semi + 1);
      }
      std::istringstream words(moves);
      std::string w;
      while (words >> w) o.moves.push_back(w);
      openings_.push_back(o);
    }
    if (openings_.empty()) openings_.push_back(Opening{});
  }

  void Refill() {
    for (auto& slot : slots_) {
      if (slot && !slot->finished()) continue;
      if (total_ >= 0 && started_ >= total_) {
        slot.reset();
        continue;
      }
      int opening = 0, red = 0;
      if (cfg.mode == 1) {
        opening = schedule_[started_].first;
        red = schedule_[started_].second;
      } else {
        opening = int(rng_() % openings_.size());
      }
      const uint64_t seed = cfg.seed * 0x9E3779B97F4A7C15ull + uint64_t(started_) * 0xBF58476D1CE4E5B9ull + 1;
      slot = std::make_unique<Game>(this, started_, opening, red, seed);
      ++started_;
      if (slot->finished()) Harvest();
    }
  }

  void Harvest() {
    for (auto& slot : slots_) {
      if (!slot) continue;
      Game& g = *slot;
      totals_.evals += g.stats.evals;
      totals_.sims += g.stats.sims;
      totals_.moves += g.stats.moves;
      totals_.collisions += g.stats.collisions;
      totals_.mate_proofs += g.stats.mate_proofs;
      totals_.mate_nodes += g.stats.mate_nodes;
      totals_.child_proofs += g.stats.child_proofs;
      totals_.solved_roots += g.stats.solved_roots;
      g.stats = {};
      if (g.finished() && !g.record.empty()) {
        for (auto& s : g.out_samples) samples_.push_back(s);
        g.out_samples.clear();
        records_ += g.record;
        records_ += '\n';
        g.record.clear();
        ++finished_games_;
      }
    }
  }

  Workers workers_;
  std::mt19937_64 rng_;
  std::vector<Opening> openings_;
  std::vector<std::pair<int, int>> schedule_;
  std::vector<std::unique_ptr<Game>> slots_;
  std::vector<RowGroup> row_game_;
  int total_ = 0;
  int started_ = 0;
  int finished_games_ = 0;
  Stats totals_;
};

// ---------------------------------------------------------------- Game impl

Game::Game(Pool* pool, int serial, int opening, int red_player, uint64_t seed)
    : pool_(pool), serial_(serial), opening_(opening), red_player_(red_player), rng_(seed) {
  const auto& cfg = pool_->cfg;
  const int k = cfg.leaves_per_game;
  st_pieces.resize(size_t(k) * 90);
  st_rep.resize(k);
  st_rules.resize(size_t(k) * 3);
  st_idx.resize(size_t(k) * kMaxLegal);
  st_count.resize(k);
  const auto& o = pool_->opening(opening);
  const std::string start = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";
  hist_.Reset(Position::FromFen(o.fen.empty() ? start : o.fen));
  hist_.Reserve(cfg.max_plies + int(o.moves.size()) + 64);
  for (const auto& text : o.moves) {
    const Move move = ParseAbsolute(text, hist_.IsBlackToMove());
    const auto legal = hist_.Last().GetBoard().GenerateLegalMoves();
    if (std::find(legal.begin(), legal.end(), move) == legal.end())
      throw std::invalid_argument("Illegal opening move " + text);
    hist_.Append(move);
  }
  opening_plies_ = int(o.moves.size());
  scratch_ = hist_;
  scratch_.Reserve(hist_.GetLength() + cfg.max_plies + 256);
  std::uniform_real_distribution<double> unit(0.0, 1.0);
  resign_disabled_ = cfg.mode != 0 || unit(rng_) < cfg.resign_disable_frac;
  const auto legal = hist_.Last().GetBoard().GenerateLegalMoves();
  const auto outcome = Adjudicate(hist_, legal.empty());
  if (outcome.cause) {
    Finish(hist_.IsBlackToMove() ? -outcome.value : outcome.value, outcome.cause);
    return;
  }
  StartMove();
  Advance();
}

int Game::PlayerToMove() const {
  if (pool_->cfg.mode == 0) return 0;
  return Mover() == 0 ? red_player_ : 1 - red_player_;
}

const XqPlayerConfig& Game::Cfg() const { return pool_->cfg.players[PlayerToMove()]; }

void Game::StartMove() {
  const auto& cfg = Cfg();
  std::uniform_real_distribution<double> unit(0.0, 1.0);
  full_ = cfg.sims_fast <= 0 || unit(rng_) < cfg.p_full;
  sims_ = full_ ? cfg.sims : cfg.sims_fast;
  started_ = true;
  prepared_ = false;
  forced_proof_ = false;
  if (cfg.mate_nodes > 0) {
    PositionHistory probe = hist_;
    probe.Reserve(probe.GetLength() + cfg.mate_depth + 2);
    MateBudget budget{cfg.mate_nodes};
    Move move;
    const bool proved = ProveCheckingWin(probe, hist_.IsBlackToMove(), cfg.mate_depth, false, budget, &move);
    stats.mate_nodes += budget.used;
    if (proved) {
      ++stats.mate_proofs;
      forced_proof_ = true;
      proof_move_ = move;
      return;
    }
  }
  if (TreeToMove().root().state == kExpanded) PrepareRoot();
}

void Game::PrepareRoot() {
  Tree& tree = TreeToMove();
  Node& root = tree.root();
  const auto& cfg = Cfg();
  const int n = root.nchild;
  base_.assign(n, 0);
  for (int c = 0; c < n; ++c) base_[c] = tree.nodes[root.first + c].n;
  if (n == 1) sims_ = 0;  // forced move: nothing to search
  if (cfg.solver && cfg.mate_child_nodes > 0 && n > 1) ProbeChildren(tree);
  if (cfg.algorithm == 1) {
    gumbel_.assign(n, 0.f);
    if (cfg.gumbel_noise) {
      std::extreme_value_distribution<float> gumbel(0.f, 1.f);
      for (auto& g : gumbel_) g = gumbel(rng_);
    }
    std::vector<int32_t> order(n);
    std::iota(order.begin(), order.end(), 0);
    const int m = std::min(cfg.gumbel_m, n);
    std::partial_sort(order.begin(), order.begin() + m, order.end(), [&](int a, int b) {
      return gumbel_[a] + tree.nodes[root.first + a].logit > gumbel_[b] + tree.nodes[root.first + b].logit;
    });
    considered_.assign(order.begin(), order.begin() + m);
    seq_ = SequenceOfVisits(m, sims_, &phases_);
  } else if (cfg.dirichlet_alpha > 0 && cfg.dirichlet_frac > 0 && n > 1) {
    std::gamma_distribution<double> gamma(cfg.dirichlet_alpha, 1.0);
    std::vector<double> noise(n);
    double total = 0;
    for (auto& x : noise) total += (x = gamma(rng_));
    if (total > 0)
      for (int c = 0; c < n; ++c) {
        Node& child = tree.nodes[root.first + c];
        child.prior = float((1 - cfg.dirichlet_frac) * child.prior + cfg.dirichlet_frac * noise[c] / total);
      }
  }
  prepared_ = true;
}

int Game::BudgetUsed(bool with_inflight) {
  Tree& tree = TreeToMove();
  const Node& root = tree.root();
  int used = 0;
  for (int c = 0; c < root.nchild; ++c) {
    const Node& child = tree.nodes[root.first + c];
    used += child.n - base_[c] + (with_inflight ? child.inflight : 0);
  }
  return used;
}

bool Game::SearchDone() {
  if (!started_) return false;
  if (forced_proof_) return true;
  if (!prepared_) return false;
  Tree& tree = TreeToMove();
  if (tree.root().inflight) return false;
  if (RootSolved()) return true;
  return BudgetUsed(false) >= sims_;
}

void Game::Advance() {
  while (!finished_ && SearchDone()) MakeMove();
}

void Game::Collect(int net, int limit) {
  staged = 0;
  leaves.clear();
  Advance();
  if (finished_ || Cfg().net != net) return;
  for (int k = 0; k < limit; ++k) {
    if (forced_proof_ || RootSolved() || (prepared_ && BudgetUsed(true) >= sims_)) break;
    const Select r = SelectLeaf(staged);
    if (r == kCollision) {
      ++stats.collisions;
      break;
    }
    if (r == kWait) break;
    if (r == kBacked) {
      if (SearchDone()) {
        if (staged) break;  // let pending leaves settle before moving on
        Advance();
        if (finished_ || Cfg().net != net) return;
      }
      continue;
    }
    if (TreeToMove().root().state == kPending) break;  // root expansion first
  }
}

Game::Select Game::SelectLeaf(int slot) {
  Tree& tree = TreeToMove();
  path_.clear();
  path_.push_back(0);
  int node = 0;
  bool root = true;
  int appended = 0;
  const bool solver = Cfg().solver;
  while (tree.nodes[node].state == kExpanded && !(solver && tree.nodes[node].solved)) {
    const int child = SelectChild(tree, node, root);
    if (child < 0) {
      for (int i = 0; i < appended; ++i) scratch_.Pop();
      return kWait;
    }
    node = child;
    path_.push_back(node);
    scratch_.Append(MoveFromRaw(tree.nodes[node].move));
    ++appended;
    root = false;
  }
  Node& leaf = tree.nodes[node];
  Select result;
  if (leaf.state == kTerminal || (solver && leaf.solved)) {
    const int value = leaf.state == kTerminal ? leaf.terminal : leaf.svalue;
    Backup(tree, path_, value, value == 0 ? 1.0 : 0.0);
    ++stats.sims;
    result = kBacked;
  } else if (leaf.state == kPending) {
    result = kCollision;
  } else {
    const auto legal = scratch_.Last().GetBoard().GenerateLegalMoves();
    const auto outcome = Adjudicate(scratch_, legal.empty());
    if (outcome.cause) {
      Node& l = tree.nodes[node];
      l.state = kTerminal;
      l.terminal = int8_t(outcome.value);
      l.solved = 1;
      l.svalue = int8_t(outcome.value);
      Backup(tree, path_, outcome.value, outcome.value == 0 ? 1.0 : 0.0);
      if (solver) Propagate(tree, path_);
      ++stats.sims;
      result = kBacked;
    } else {
      if (int(legal.size()) > kMaxLegal) throw std::runtime_error("Too many legal moves");
      const int first = int(tree.nodes.size());
      for (const Move move : legal) {
        Node c;
        c.move = RawOf(move);
        c.action = int16_t(ActionOf(move));
        if (c.action < 0) throw std::runtime_error("Legal move outside the action table");
        tree.nodes.push_back(c);
      }
      Node& l = tree.nodes[node];
      l.first = first;
      l.nchild = int16_t(legal.size());
      l.state = kPending;
      Encode(scratch_.Last(), &st_pieces[size_t(slot) * 90], &st_rules[size_t(slot) * 3], &st_rep[slot]);
      int64_t* idx = &st_idx[size_t(slot) * kMaxLegal];
      for (int c = 0; c < l.nchild; ++c) idx[c] = tree.nodes[first + c].action;
      for (int c = l.nchild; c < kMaxLegal; ++c) idx[c] = 0;
      st_count[slot] = l.nchild;
      for (int p : path_) ++tree.nodes[p].inflight;
      leaves.push_back(Leaf{node, path_});
      ++staged;
      result = kLeaf;
    }
  }
  for (int i = 0; i < appended; ++i) scratch_.Pop();
  return result;
}

int Game::SelectChild(Tree& tree, int node, bool root) {
  const auto& cfg = Cfg();
  if (cfg.algorithm == 1) {
    if (root) return SelectGumbelRoot(tree);
    if (cfg.gumbel_interior) return SelectGumbelInterior(tree, node);
  }
  return SelectPuct(tree, node, root);
}

int Game::SelectPuct(Tree& tree, int node, bool root) {
  const auto& cfg = Cfg();
  const Node& p = tree.nodes[node];
  const double parent_n = double(p.n + p.inflight);
  const double cpuct = cfg.cpuct + (cfg.cpuct_factor > 0
      ? cfg.cpuct_factor * std::log((parent_n + cfg.cpuct_base) / cfg.cpuct_base) : 0.0);
  const double scale = cpuct * std::sqrt(std::max(parent_n, 1.0));
  const double parent_q = p.n > 0 ? -p.w / p.n : 0.0;
  double visited_policy = 0;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    if (ch.n + ch.inflight > 0) visited_policy += ch.prior;
  }
  const double fpu_param = root ? cfg.fpu_reduction_root : cfg.fpu_reduction;
  const double fpu = cfg.fpu_absolute ? fpu_param : parent_q - fpu_param * std::sqrt(visited_policy);
  const bool solver = cfg.solver;
  int best = -1;
  double best_score = -1e300;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    if (solver && ch.solved && ch.svalue == 1) continue;  // proven loss for the mover
    const int visits = ch.n + ch.inflight;
    const double q = solver && ch.solved ? -ch.svalue : visits ? (ch.w - ch.inflight) / visits : fpu;
    const double score = q + scale * ch.prior / (1 + visits);
    if (score > best_score) {
      best_score = score;
      best = c;
    }
  }
  return p.first + std::max(best, 0);
}

// Completed Q values (Gumbel MuZero, mix value), rescaled to [0, 1] and
// multiplied by sigma's (c_visit + max N) * c_scale.
void Game::CompletedQ(Tree& tree, int node, std::vector<float>& out) {
  const auto& cfg = Cfg();
  const Node& p = tree.nodes[node];
  out.resize(p.nchild);
  int sum_n = 0, max_n = 0;
  double prior_visited = 0, weighted = 0;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    sum_n += ch.n;
    max_n = std::max(max_n, ch.n);
    if (ch.n > 0) {
      prior_visited += ch.prior;
      weighted += ch.prior * (ch.w / ch.n);
    }
  }
  double mix = p.vnet;
  if (sum_n > 0 && prior_visited > 0) mix = (p.vnet + sum_n * (weighted / prior_visited)) / (1.0 + sum_n);
  float lo = 1e30f, hi = -1e30f;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    const float q = float(cfg.solver && ch.solved ? -ch.svalue : ch.n > 0 ? ch.w / ch.n : mix);
    out[c] = q;
    lo = std::min(lo, q);
    hi = std::max(hi, q);
  }
  const float range = std::max(hi - lo, 1e-8f);
  const float scale = (cfg.gumbel_c_visit + float(max_n)) * cfg.gumbel_c_scale;
  for (auto& q : out) q = scale * (q - lo) / range;
}

int Game::SelectGumbelInterior(Tree& tree, int node) {
  CompletedQ(tree, node, scratch_q_);
  const Node& p = tree.nodes[node];
  float max_logit = -1e30f;
  for (int c = 0; c < p.nchild; ++c)
    max_logit = std::max(max_logit, tree.nodes[p.first + c].logit + scratch_q_[c]);
  double total = 0;
  int visits = 0;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    scratch_q_[c] = std::exp(ch.logit + scratch_q_[c] - max_logit);
    total += scratch_q_[c];
    visits += ch.n + ch.inflight;
  }
  int best = 0;
  double best_score = -1e300;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    const double score = scratch_q_[c] / total - double(ch.n + ch.inflight) / (1.0 + visits);
    if (score > best_score) {
      best_score = score;
      best = c;
    }
  }
  return p.first + best;
}

int Game::SelectGumbelRoot(Tree& tree) {
  const Node& root = tree.nodes[0];
  const int used = BudgetUsed(true);
  if (used >= int(seq_.size())) return -1;
  // Do not start a new halving phase before the previous one has finished.
  int inflight = 0;
  for (int c : considered_) inflight += tree.nodes[root.first + c].inflight;
  if (inflight && phases_[used] != phases_[used - inflight]) return -1;
  CompletedQ(tree, 0, scratch_q_);
  const float target = seq_[used];
  int best = -1;
  double best_score = -1e300;
  for (int c : considered_) {
    const Node& ch = tree.nodes[root.first + c];
    if (float(ch.n - base_[c] + ch.inflight) != target) continue;
    const double score = gumbel_[c] + ch.logit + scratch_q_[c];
    if (score > best_score) {
      best_score = score;
      best = c;
    }
  }
  if (best < 0) return -1;
  return root.first + best;
}

void Game::Backup(Tree& tree, const std::vector<int32_t>& path, double value, double draw) {
  double v = -value;  // the leaf stores values from its parent's perspective
  for (auto it = path.rbegin(); it != path.rend(); ++it) {
    Node& node = tree.nodes[*it];
    node.n += 1;
    node.w += v;
    node.d += draw;
    v = -v;
  }
}

void Game::Expand(Tree& tree, int node, const float* row) {
  Node& l = tree.nodes[node];
  const auto& cfg = Cfg();
  const int n = l.nchild;
  float max_logit = -1e30f;
  for (int c = 0; c < n; ++c) max_logit = std::max(max_logit, row[c]);
  double total = 0, total_t = 0;
  const double inv_t = cfg.policy_temp > 0 ? 1.0 / cfg.policy_temp : 1.0;
  for (int c = 0; c < n; ++c) {
    total += std::exp(double(row[c] - max_logit));
    total_t += std::exp(double(row[c] - max_logit) * inv_t);
  }
  const double log_total = std::log(total);
  for (int c = 0; c < n; ++c) {
    Node& ch = tree.nodes[l.first + c];
    ch.logit = float(double(row[c] - max_logit) - log_total);
    ch.prior = float(std::exp(double(row[c] - max_logit) * inv_t) / total_t);
  }
  l.state = kExpanded;
}

void Game::Apply(const float* rows, int count) {
  if (count != int(leaves.size())) throw std::logic_error("leaf count mismatch");
  Tree& tree = TreeToMove();
  for (int i = 0; i < count; ++i) {
    const float* row = rows + size_t(i) * kOutStride;
    const Leaf& leaf = leaves[i];
    for (int p : leaf.path) --tree.nodes[p].inflight;
    Expand(tree, leaf.node, row);
    const double win = row[kMaxLegal], draw = row[kMaxLegal + 1], loss = row[kMaxLegal + 2];
    tree.nodes[leaf.node].vnet = float(win - loss);
    Backup(tree, leaf.path, win - loss, draw);
    ++stats.evals;
    ++stats.sims;
  }
  leaves.clear();
  staged = 0;
  if (started_ && !prepared_ && !forced_proof_ && tree.root().state == kExpanded) PrepareRoot();
  Advance();
}

bool Game::TrySolve(Tree& tree, int node) {
  Node& p = tree.nodes[node];
  if (p.solved) return true;
  if (p.state != kExpanded || p.nchild == 0) return false;
  bool unresolved = false;
  int best = -1;
  for (int c = 0; c < p.nchild; ++c) {
    const Node& ch = tree.nodes[p.first + c];
    if (!ch.solved) {
      unresolved = true;
      continue;
    }
    const int value = -ch.svalue;
    if (value == 1) {  // one winning move proves the node
      p.solved = 1;
      p.svalue = 1;
      return true;
    }
    best = std::max(best, value);
  }
  if (unresolved) return false;
  p.solved = 1;
  p.svalue = int8_t(best);
  return true;
}

void Game::Propagate(Tree& tree, const std::vector<int32_t>& path) {
  for (int i = int(path.size()) - 2; i >= 0; --i)
    if (!TrySolve(tree, path[i])) break;
}

int Game::SolvedChoice(Tree& tree) {
  if (!RootSolved()) return -1;
  const Node& root = tree.root();
  int chosen = -1;
  for (int c = 0; c < root.nchild; ++c) {
    const Node& ch = tree.nodes[root.first + c];
    if (!ch.solved || -ch.svalue != root.svalue) continue;
    if (chosen < 0 || ch.n > tree.nodes[root.first + chosen].n ||
        (ch.n == tree.nodes[root.first + chosen].n && ch.prior > tree.nodes[root.first + chosen].prior))
      chosen = c;
  }
  return chosen;
}

// Marks root children after which the opponent has a forced checking win.
void Game::ProbeChildren(Tree& tree) {
  const auto& cfg = Cfg();
  const int first = tree.root().first, n = tree.root().nchild;
  const bool attacker_black = !hist_.IsBlackToMove();
  for (int c = 0; c < n; ++c) {
    Node& ch = tree.nodes[first + c];
    if (ch.solved) continue;
    scratch_.Append(MoveFromRaw(ch.move));
    MateBudget budget{cfg.mate_child_nodes};
    Move unused;
    const bool proved = ProveCheckingWin(scratch_, attacker_black, cfg.mate_child_depth, false, budget, &unused);
    scratch_.Pop();
    stats.mate_nodes += budget.used;
    if (proved) {
      ch.solved = 1;
      ch.svalue = 1;
      ++stats.child_proofs;
    }
  }
  TrySolve(tree, 0);
}

void Game::MakeMove() {
  Tree& tree = TreeToMove();
  Node& root = tree.root();
  const auto& cfg = Cfg();
  const bool black = hist_.IsBlackToMove();
  const double root_q = root.n > 0 ? -root.w / root.n : 0.0;
  const double root_d = root.n > 0 ? root.d / root.n : 0.0;

  Sample sample{};
  const bool record = pool_->cfg.mode == 0;
  if (record) {
    uint8_t rep;
    Encode(hist_.Last(), sample.pieces, sample.rules, &rep);
    sample.black = black;
    sample.ply = int32_t(moves_.size());
    sample.root_wdl[0] = float(std::clamp((1 + root_q - root_d) / 2, 0.0, 1.0));
    sample.root_wdl[1] = float(std::clamp(root_d, 0.0, 1.0));
    sample.root_wdl[2] = float(std::clamp((1 - root_q - root_d) / 2, 0.0, 1.0));
  }

  if (forced_proof_) {
    if (record) {
      sample.full = 1;
      sample.count = 1;
      sample.idx[0] = int16_t(ActionOf(proof_move_));
      sample.prob[0] = 1.0f;
      sample.root_wdl[0] = 1.f;
      sample.root_wdl[1] = sample.root_wdl[2] = 0.f;
      samples_.push_back(sample);
      // The side to move has a forced checking win: adjudicate immediately.
      moves_.push_back(MoveName(proof_move_, black));
      move_q_.push_back(1.f);
      ++stats.moves;
      Finish(black ? -1 : 1, kMateProof);
      return;
    }
    PlayMove(proof_move_, 1.0);
    return;
  }

  const int n = root.nchild;
  int chosen = SolvedChoice(tree);
  if (chosen >= 0) {
    ++stats.solved_roots;
    const Move move = MoveFromRaw(tree.nodes[root.first + chosen].move);
    const int value = root.svalue;
    if (record) {
      // The tree proves the result: exact value target, and a one-hot policy for a proven win.
      sample.root_wdl[0] = float(value == 1);
      sample.root_wdl[1] = float(value == 0);
      sample.root_wdl[2] = float(value == -1);
      sample.full = value == 1;
      sample.count = value == 1 ? 1 : 0;
      sample.idx[0] = tree.nodes[root.first + chosen].action;
      sample.prob[0] = 1.0f;
      samples_.push_back(sample);
      moves_.push_back(MoveName(move, black));
      move_q_.push_back(float(value));
      ++stats.moves;
      Finish(black ? -value : value, kSolved);
      return;
    }
    PlayMove(move, value);
    return;
  }
  if (cfg.algorithm == 1) {
    CompletedQ(tree, 0, scratch_q_);
    if (record) {
      float max_logit = -1e30f;
      for (int c = 0; c < n; ++c) max_logit = std::max(max_logit, tree.nodes[root.first + c].logit + scratch_q_[c]);
      double total = 0;
      for (int c = 0; c < n; ++c) {
        const float p = std::exp(tree.nodes[root.first + c].logit + scratch_q_[c] - max_logit);
        sample.prob[c] = p;
        total += p;
      }
      for (int c = 0; c < n; ++c) sample.prob[c] = float(sample.prob[c] / total);
    }
    int max_visits = -1;
    for (int c : considered_) max_visits = std::max(max_visits, tree.nodes[root.first + c].n - base_[c]);
    double best_score = -1e300;
    for (int c : considered_) {
      const Node& ch = tree.nodes[root.first + c];
      if (ch.n - base_[c] != max_visits) continue;
      const double score = gumbel_[c] + ch.logit + scratch_q_[c];
      if (score > best_score) {
        best_score = score;
        chosen = c;
      }
    }
  } else {
    int total = 0;
    for (int c = 0; c < n; ++c) total += tree.nodes[root.first + c].n;
    if (record)
      for (int c = 0; c < n; ++c)
        sample.prob[c] = total > 0 ? float(tree.nodes[root.first + c].n) / total : 1.0f / n;
    const int ply = int(moves_.size());
    if (ply < cfg.temp_plies && total > 0) {
      std::uniform_int_distribution<int> pick(0, total - 1);
      int r = pick(rng_);
      for (int c = 0; c < n; ++c) {
        r -= tree.nodes[root.first + c].n;
        if (r < 0) {
          chosen = c;
          break;
        }
      }
    }
    if (chosen < 0) {
      int best_n = -1;
      float best_p = -1;
      for (int c = 0; c < n; ++c) {
        const Node& ch = tree.nodes[root.first + c];
        if (ch.n > best_n || (ch.n == best_n && ch.prior > best_p)) {
          best_n = ch.n;
          best_p = ch.prior;
          chosen = c;
        }
      }
    }
  }
  if (chosen < 0) throw std::runtime_error("No move chosen");
  if (Losing(tree.nodes[root.first + chosen])) {
    // Never play a proven loss while an unproven or drawing move exists.
    int alternative = -1;
    for (int c = 0; c < n; ++c) {
      const Node& ch = tree.nodes[root.first + c];
      if (Losing(ch)) continue;
      if (alternative < 0 || ch.n > tree.nodes[root.first + alternative].n ||
          (ch.n == tree.nodes[root.first + alternative].n && ch.prior > tree.nodes[root.first + alternative].prior))
        alternative = c;
    }
    if (alternative >= 0) chosen = alternative;
  }

  if (record) {
    sample.full = full_ && n > 1;
    sample.count = int16_t(sample.full ? n : 0);
    for (int c = 0; c < n; ++c) sample.idx[c] = tree.nodes[root.first + c].action;
    samples_.push_back(sample);
  }

  // Resignation (self-play only; arena games are played out).
  if (pool_->cfg.mode == 0 && pool_->cfg.resign_threshold > -1.0f) {
    const int side = black ? 1 : 0;
    resign_count_[side] = root_q < pool_->cfg.resign_threshold ? resign_count_[side] + 1 : 0;
    if (resign_count_[side] >= std::max(1, pool_->cfg.resign_plies)) {
      if (!resign_disabled_) {
        Finish(black ? 1 : -1, kResign);
        return;
      }
      if (would_resign_ply_ < 0) {
        would_resign_ply_ = int(moves_.size());
        would_resign_value_ = black ? 1 : -1;
      }
    }
  }
  PlayMove(MoveFromRaw(tree.nodes[root.first + chosen].move), root_q);
}

void Game::PlayMove(Move move, double root_q) {
  const bool black = hist_.IsBlackToMove();
  moves_.push_back(MoveName(move, black));
  move_q_.push_back(float(root_q));
  ++stats.moves;
  hist_.Append(move);
  scratch_.Append(move);
  const int trees = pool_->cfg.mode == 0 ? 1 : 2;
  for (int t = 0; t < trees; ++t) {
    Tree& tree = trees_[t];
    const auto& pc = pool_->cfg.players[t];
    Node& root = tree.root();
    int child = -1;
    if (pc.tree_reuse && root.state == kExpanded) {
      const uint16_t raw = RawOf(move);
      for (int c = 0; c < root.nchild; ++c)
        if (tree.nodes[root.first + c].move == raw) child = root.first + c;
    }
    if (child >= 0 && tree.nodes[child].state != kPending) tree.Advance(child);
    else tree.Reset();
  }
  started_ = false;
  prepared_ = false;
  const auto legal = hist_.Last().GetBoard().GenerateLegalMoves();
  const auto outcome = Adjudicate(hist_, legal.empty());
  if (outcome.cause) {
    Finish(hist_.IsBlackToMove() ? -outcome.value : outcome.value, outcome.cause);
    return;
  }
  if (int(moves_.size()) >= pool_->cfg.max_plies) {
    Finish(kNoValue, kPlyCap);
    return;
  }
  StartMove();
}

void Game::Finish(int red_value, int cause) {
  finished_ = true;
  started_ = false;
  const bool known = red_value != kNoValue;
  for (const auto& s : samples_) {
    OutSample o;
    o.s = s;
    o.game = serial_;
    o.z_known = known;
    o.z[0] = o.z[1] = o.z[2] = 0.f;
    if (known) {
      const int v = s.black ? -red_value : red_value;
      o.z[1 - v] = 1.f;
    }
    out_samples.push_back(o);
  }
  samples_.clear();
  std::ostringstream json;
  json << "{\"game\":" << serial_ << ",\"opening\":" << opening_ << ",\"red_player\":" << red_player_
       << ",\"opening_plies\":" << opening_plies_ << ",\"red_value\":";
  if (known) json << red_value;
  else json << "null";
  json << ",\"cause\":\"" << kCauses[cause] << "\",\"plies\":" << moves_.size()
       << ",\"resign_disabled\":" << (resign_disabled_ ? "true" : "false")
       << ",\"would_resign_ply\":" << would_resign_ply_ << ",\"would_resign_red_value\":" << would_resign_value_
       << ",\"moves\":[";
  for (size_t i = 0; i < moves_.size(); ++i) json << (i ? ",\"" : "\"") << moves_[i] << '"';
  json << "],\"q\":[";
  char buf[32];
  for (size_t i = 0; i < move_q_.size(); ++i) {
    std::snprintf(buf, sizeof(buf), "%s%.3f", i ? "," : "", move_q_[i]);
    json << buf;
  }
  json << "]}";
  record = json.str();
  trees_[0].Reset();
  trees_[1].Reset();
  trees_[0].nodes.shrink_to_fit();
  trees_[1].nodes.shrink_to_fit();
}

template <typename F>
auto Guard(F&& f, decltype(f()) failure) -> decltype(f()) {
  try {
    return f();
  } catch (const std::exception& e) {
    SetError(e.what());
    return failure;
  }
}

}  // namespace

// ------------------------------------------------------------------- C API

extern "C" {

XQ_EXPORT const char* xq_error() {
  std::lock_guard<std::mutex> lock(g_error_mutex);
  return g_error.c_str();
}

XQ_EXPORT int xq_init() {
  return Guard([] {
    lczero::InitializeMagicBitboards();
    InitActions();
    return 0;
  }, -1);
}

XQ_EXPORT int xq_max_legal() { return kMaxLegal; }
XQ_EXPORT int xq_config_sizes(int* player, int* pool) {
  *player = int(sizeof(XqPlayerConfig));
  *pool = int(sizeof(XqPoolConfig));
  return 0;
}

XQ_EXPORT void* xq_pool_create(const XqPoolConfig* cfg, const char* openings, const int32_t* schedule,
                               int schedule_len) {
  return Guard([&]() -> void* { return new Pool(*cfg, openings, schedule, schedule_len); }, nullptr);
}

XQ_EXPORT void xq_pool_free(void* pool) { delete static_cast<Pool*>(pool); }

XQ_EXPORT int xq_pool_active(void* pool) {
  return Guard([&] { return static_cast<Pool*>(pool)->Active() ? 1 : 0; }, -1);
}

XQ_EXPORT int xq_pool_collect(void* pool, int net, uint8_t* pieces, uint8_t* rep, float* rules, int64_t* idx,
                              int32_t* count) {
  return Guard([&] { return static_cast<Pool*>(pool)->Collect(net, pieces, rep, rules, idx, count); }, -1);
}

XQ_EXPORT int xq_pool_apply(void* pool, const float* out, int rows) {
  return Guard([&] {
    static_cast<Pool*>(pool)->Apply(out, rows);
    return 0;
  }, -1);
}

XQ_EXPORT int xq_pool_stats(void* pool, int64_t* out) {
  return Guard([&] {
    static_cast<Pool*>(pool)->GetStats(out);
    return 0;
  }, -1);
}

XQ_EXPORT int64_t xq_pool_sample_count(void* pool) { return int64_t(static_cast<Pool*>(pool)->samples_.size()); }

// Copies and removes the first `n` finished samples.
XQ_EXPORT int xq_pool_drain_samples(void* pool, int64_t n, uint8_t* pieces, float* rules, int16_t* policy_idx,
                                    float* policy_prob, int16_t* policy_count, float* z, int32_t* z_known,
                                    float* root_wdl, int32_t* meta) {
  return Guard([&] {
    auto& samples = static_cast<Pool*>(pool)->samples_;
    if (n < 0 || n > int64_t(samples.size())) throw std::invalid_argument("bad sample count");
    for (int64_t i = 0; i < n; ++i) {
      const OutSample& o = samples[i];
      std::memcpy(pieces + i * 90, o.s.pieces, 90);
      std::memcpy(rules + i * 3, o.s.rules, sizeof(o.s.rules));
      std::memcpy(policy_idx + i * kMaxLegal, o.s.idx, sizeof(o.s.idx));
      std::memcpy(policy_prob + i * kMaxLegal, o.s.prob, sizeof(o.s.prob));
      policy_count[i] = o.s.count;
      std::memcpy(z + i * 3, o.z, sizeof(o.z));
      z_known[i] = o.z_known;
      std::memcpy(root_wdl + i * 3, o.s.root_wdl, sizeof(o.s.root_wdl));
      meta[i * 4 + 0] = o.game;
      meta[i * 4 + 1] = o.s.ply;
      meta[i * 4 + 2] = o.s.full;
      meta[i * 4 + 3] = o.s.black;
    }
    samples.erase(samples.begin(), samples.begin() + n);
    return 0;
  }, -1);
}

// Returns the length of the pending JSONL records. When `cap` exceeds it the
// records are copied (NUL terminated) and cleared.
XQ_EXPORT int64_t xq_pool_drain_records(void* pool, char* buffer, int64_t cap) {
  auto& records = static_cast<Pool*>(pool)->records_;
  const int64_t size = int64_t(records.size());
  if (buffer && cap > size) {
    std::memcpy(buffer, records.data(), size_t(size));
    buffer[size] = 0;
    records.clear();
  }
  return size;
}

// Test helpers -------------------------------------------------------------

XQ_EXPORT int xq_debug_sequence(int m, int n, float* out, int32_t* phases) {
  return Guard([&] {
    std::vector<int> ph;
    const auto seq = SequenceOfVisits(m, n, &ph);
    for (int i = 0; i < n; ++i) {
      out[i] = seq[i];
      phases[i] = ph[i];
    }
    return 0;
  }, -1);
}

// Encodes the position after `moves` (absolute, space separated) and lists
// its legal moves as action indices and absolute packed squares. Returns the
// move count, or -2 - cause for terminal positions.
XQ_EXPORT int xq_debug_position(const char* fen, const char* moves, uint8_t* pieces, float* rules,
                                int64_t* actions, int32_t* absolute) {
  return Guard([&] {
    PositionHistory h;
    h.Reset(Position::FromFen(fen));
    std::istringstream words(moves ? moves : "");
    std::string w;
    while (words >> w) h.Append(ParseAbsolute(w, h.IsBlackToMove()));
    uint8_t rep;
    Encode(h.Last(), pieces, rules, &rep);
    const auto legal = h.Last().GetBoard().GenerateLegalMoves();
    const auto outcome = Adjudicate(h, legal.empty());
    if (outcome.cause) return -2 - outcome.cause;
    int i = 0;
    for (const Move m : legal) {
      actions[i] = ActionOf(m);
      absolute[i] = AbsolutePacked(m, h.IsBlackToMove());
      ++i;
    }
    return i;
  }, -1);
}

}  // extern "C"
