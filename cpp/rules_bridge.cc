// C bridge over the Px0 board and position-history code: legal moves, adjudication
// (mate, stalemate, perpetual check/chase, material, no-capture limit) and a checking-win prover.
// Build: python build_native.py (links Px0 chess/board.cc, chess/position.cc, utils/logging.cc).
#include <chrono>
#include <cstdint>
#include <exception>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>

#include "chess/position.h"

#if defined(_WIN32)
#define PX0_EXPORT __declspec(dllexport)
#else
#define PX0_EXPORT __attribute__((visibility("default")))
#endif

using lczero::GameResult;
using lczero::Move;
using lczero::Position;
using lczero::PositionHistory;
using lczero::Square;

namespace {
thread_local std::string error;
constexpr int kPerpetual = 3;
constexpr int kMaterial = 4;
constexpr int kNoCapture = 5;
constexpr uint16_t kNoMove = std::numeric_limits<uint16_t>::max();

struct Outcome {
  int value = 0;
  int cause = 0;
};

Outcome Adjudicate(const PositionHistory& state, bool no_moves) {
  const auto& pos = state.Last();
  const auto& board = pos.GetBoard();
  if (no_moves) return {-1, board.IsUnderCheck() ? 1 : 2};
  if (pos.GetRepetitions() >= 2) {
    const auto result = state.ComputeGameResult();
    if (result == GameResult::DRAW) return {0, kPerpetual};
    if (result != GameResult::UNDECIDED) {
      const int value = ((result == GameResult::BLACK_WON) == state.IsBlackToMove()) ? 1 : -1;
      return {value, kPerpetual};
    }
  } else if (!board.HasMatingMaterial()) {
    return {0, kMaterial};
  } else if (pos.GetRule50Ply() >= 120) {
    return {0, kNoCapture};
  }
  return {};
}

uint16_t PackMove(Move move, bool black) {
  if (black) move.Flip();
  return 90 * move.from().as_idx() + move.to().as_idx();
}

using Clock = std::chrono::steady_clock;

struct MateBudget {
  const Clock::time_point deadline;
  const int limit;
  int used = 0;

  bool Available() const {
    return used < limit && Clock::now() < deadline;
  }
};

// True is a proof. A horizon, budget limit or unsuccessful restricted
// search leaves the outcome unknown. Defender replies are never restricted.
bool ProveCheckingWin(PositionHistory& history, bool attacker_black, int depth,
                      bool require_check, MateBudget& budget, uint16_t* root_move) {
  if (!budget.Available()) return false;
  ++budget.used;
  const auto& board = history.Last().GetBoard();
  if (require_check && !board.IsUnderCheck()) return false;

  const auto moves = board.GenerateLegalMoves();
  const auto outcome = Adjudicate(history, moves.empty());
  if (Clock::now() >= budget.deadline) return false;
  const bool attacking = history.IsBlackToMove() == attacker_black;
  if (outcome.cause) return (attacking ? outcome.value : -outcome.value) == 1;
  if (depth == 0) return false;

  for (const Move move : moves) {
    if (!budget.Available()) return false;
    history.Append(move);
    const bool proved = ProveCheckingWin(history, attacker_black, depth - 1,
                                         attacking, budget, nullptr);
    history.Pop();
    if (attacking && proved) {
      if (root_move) *root_move = PackMove(move, attacker_black);
      return true;
    }
    if (!attacking && !proved) return false;
  }
  return !attacking;
}

int record_error(const std::exception& e) {
  error = e.what();
  return -1;
}
}  // namespace

extern "C" {

PX0_EXPORT const char* px0_arena_error() { return error.c_str(); }

PX0_EXPORT int px0_arena_init() {
  try {
    lczero::InitializeMagicBitboards();
    return 0;
  } catch (const std::exception& e) {
    return record_error(e);
  }
}

PX0_EXPORT PositionHistory* px0_arena_create(const char* fen) {
  try {
    auto state = std::make_unique<PositionHistory>();
    state->Reset(Position::FromFen(fen));
    return state.release();
  } catch (const std::exception& e) {
    record_error(e);
    return nullptr;
  }
}

PX0_EXPORT void px0_arena_free(PositionHistory* state) { delete state; }

PX0_EXPORT PositionHistory* px0_arena_play(
    const PositionHistory* state, uint8_t source, uint8_t target,
    int* clock, int* repetitions) {
  try {
    auto result = std::make_unique<PositionHistory>();
    result->Reserve(state->GetLength() + 1);
    *result = *state;
    Move move = Move::White(Square::FromIdx(source), Square::FromIdx(target));
    if (state->IsBlackToMove()) move.Flip();
    result->Append(move);
    *clock = result->Last().GetRule50Ply();
    *repetitions = result->Last().GetRepetitions();
    return result.release();
  } catch (const std::exception& e) {
    record_error(e);
    return nullptr;
  }
}

// Cause codes distinguish normal play, mate, stalemate, repetition,
// material draw, and the official no-capture threshold.
PX0_EXPORT int px0_arena_rules(
    const PositionHistory* state, uint16_t* packed_moves, int* value, int* cause) {
  try {
    const auto moves = state->Last().GetBoard().GenerateLegalMoves();
    const auto outcome = Adjudicate(*state, moves.empty());
    *value = outcome.value;
    *cause = outcome.cause;
    if (*cause) return 0;
    int count = 0;
    for (Move move : moves) {
      packed_moves[count++] = PackMove(move, state->IsBlackToMove());
    }
    return count;
  } catch (const std::exception& e) {
    return record_error(e);
  }
}

PX0_EXPORT int px0_arena_in_check(const PositionHistory* state) {
  return state->Last().GetBoard().IsUnderCheck();
}

// 1 proves an attacker win, 0 leaves it unresolved, -1 reports an API error.
PX0_EXPORT int px0_arena_mate(const PositionHistory* state, int attacker_black, int depth,
                             int max_nodes, int max_microseconds, uint16_t* move, int* nodes) {
  *move = kNoMove;
  *nodes = 0;
  try {
    if (depth < 0 || depth > 31 || max_nodes < 0 || max_microseconds < 0)
      throw std::invalid_argument("Invalid checking-win budget");
    MateBudget budget{Clock::now() + std::chrono::microseconds(max_microseconds), max_nodes};
    if (!budget.Available()) return 0;
    PositionHistory history = *state;
    history.Reserve(history.GetLength() + depth);
    const bool proved = ProveCheckingWin(history, attacker_black != 0, depth, false, budget, move);
    *nodes = budget.used;
    return proved;
  } catch (const std::exception& e) {
    return record_error(e);
  }
}

}  // extern "C"
