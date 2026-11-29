#include "search.hpp"

#include <algorithm>
#include <atomic>
#include <bit>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <limits>
#include <mutex>
#include <numeric>
#include <random>
#include <stdexcept>
#include <thread>

namespace gomoku {
namespace {

class Workers {
public:
    explicit Workers(std::size_t count) {
        try {
            for (std::size_t i = 1; i < count; ++i) threads_.emplace_back([this] { worker(); });
        } catch (...) {
            stop();
            throw;
        }
    }
    ~Workers() { stop(); }

    void run(std::size_t count, std::function<void(std::size_t)> job) {
        if (threads_.empty() || count <= 1) {
            for (std::size_t i = 0; i < count; ++i) job(i);
            return;
        }
        {
            std::lock_guard lock(mutex_);
            job_ = std::move(job);
            count_ = count;
            next_ = 0;
            active_ = threads_.size();
            error_ = nullptr;
            ++generation_;
        }
        start_.notify_all();
        work();
        std::unique_lock lock(mutex_);
        finished_.wait(lock, [&] { return active_ == 0; });
        job_ = {};
        if (error_) std::rethrow_exception(error_);
    }

private:
    void work() {
        try {
            for (auto i = next_.fetch_add(1, std::memory_order_relaxed); i < count_;
                 i = next_.fetch_add(1, std::memory_order_relaxed))
                job_(i);
        } catch (...) {
            std::lock_guard lock(mutex_);
            if (!error_) error_ = std::current_exception();
        }
    }
    void worker() {
        std::size_t seen = 0;
        std::unique_lock lock(mutex_);
        while (true) {
            start_.wait(lock, [&] { return stopping_ || seen != generation_; });
            if (stopping_) return;
            seen = generation_;
            lock.unlock();
            work();
            lock.lock();
            if (--active_ == 0) finished_.notify_one();
        }
    }
    void stop() {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        start_.notify_all();
        for (auto& thread : threads_) thread.join();
    }

    std::vector<std::thread> threads_;
    std::mutex mutex_;
    std::condition_variable start_, finished_;
    std::atomic<std::size_t> next_{0};
    std::size_t count_ = 0, active_ = 0, generation_ = 0;
    bool stopping_ = false;
    std::exception_ptr error_;
    std::function<void(std::size_t)> job_;
};

// SplitMix64 keeps each game's reproducible RNG state to a single word.
struct Random {
    using result_type = std::uint64_t;
    std::uint64_t state = 0;
    static constexpr result_type min() { return 0; }
    static constexpr result_type max() { return std::numeric_limits<result_type>::max(); }
    result_type operator()() noexcept {
        auto z = (state += 0x9e3779b97f4a7c15ULL);
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    }
};

struct Edge {
    float sum = 0, prior = 0, log_prior = 0;
    int child = -1;
    std::uint32_t visits = 0;
    std::uint16_t action = 0;
};

enum class Status : std::uint8_t { Fresh, Evaluated, Solved };

struct Node {
    Board board;
    int begin = 0, count = 0;
    std::uint32_t visits = 0;
    float value = 0;
    Status status = Status::Fresh;
    bool covers_legal = false;  // Includes moves ruled out by an exact tactical argument.
    std::int16_t proof_action = -1;
};

int vcf_win(const Board& board, int depth, int& remaining) {
    const Color attacker = board.to_play();
    auto wins = board.winning_moves(attacker);
    if (!wins.empty()) return wins.pop_first();
    auto threats = board.winning_moves(opponent(attacker));
    if (threats.size() > 1) return -1;
    auto candidates = threats.empty() ? board.nearby_moves(2) : threats;
    for (int action; remaining > 0 && (action = candidates.pop_first()) >= 0;) {
        --remaining;
        Board next = board;
        next.play(action);
        if (!next.winning_moves(next.to_play()).empty()) continue;
        auto fives = next.winning_moves(attacker);
        const int defend = fives.pop_first();
        if (defend < 0) continue;
        if (!fives.empty()) return action;
        if (depth > 1) {
            next.play(defend);
            if (vcf_win(next, depth - 1, remaining) >= 0) return action;
        }
    }
    return -1;  // Search failure or budget exhaustion provides no loss proof.
}

struct TreeCounts {
    std::size_t proof_backups = 0, forced_skips = 0, vcf_wins = 0, vcf_moves = 0, expanded_edges = 0;
};

class Tree {
public:
    Tree() = default;
    Tree(Board board, std::uint64_t seed) : nodes_{{board}}, random_{seed} {}
    const Board& root() const { return nodes_.front().board; }
    void begin_search();
    const Board* select(int& remaining, const SearchConfig& config, bool self_play);
    void expand(const Evaluation& evaluation, double prior_mass, int& remaining, const SearchConfig& config);
    RootResult result(const SearchConfig& config, bool self_play);
    Tree advanced(int action) const;
    TreeCounts counts;

private:
    struct Step { int node, edge; };
    struct Candidate { int edge; double noise; };
    std::vector<Node> nodes_;
    std::vector<Edge> edges_;
    std::vector<Step> path_;
    std::vector<Candidate> candidates_;
    std::vector<float> root_priors_;
    Random random_;
    int leaf_ = 0, forced_action_ = -1;
    int round_left_ = 0, round_cursor_ = 0;

    void backup(float value, bool solve_tree);
    void propagate_proof(Node& parent, const Edge& selected);
    bool enter_leaf(const SearchConfig& config);
    int puct_edge(int node, const SearchConfig& config, bool noise);
    int gumbel_edge(int node, const SearchConfig& config, bool self_play, int remaining);
    void improved_logits(int node, const SearchConfig& config, double* scores) const;
    int copy_branch(int source, Tree& target) const;
};

void Tree::begin_search() {
    counts = {};
    candidates_.clear();
    root_priors_.clear();
    round_left_ = 0;
    round_cursor_ = 0;
}

void Tree::propagate_proof(Node& parent, const Edge& selected) {
    const auto& child = nodes_[selected.child];
    if (child.status != Status::Solved) return;
    if (child.value == -1) {
        parent.value = 1;
        parent.proof_action = selected.action;
    } else {
        if (!parent.covers_legal) return;
        float best = -1;
        int action = -1;
        for (int i = 0; i < parent.count; ++i) {
            const auto& edge = edges_[parent.begin + i];
            if (edge.child < 0 || nodes_[edge.child].status != Status::Solved) return;
            if (-nodes_[edge.child].value > best) {
                best = -nodes_[edge.child].value;
                action = edge.action;
            }
        }
        parent.value = best;
        parent.proof_action = static_cast<std::int16_t>(action);
    }
    parent.status = Status::Solved;
    ++counts.proof_backups;
}

void Tree::backup(float value, bool solve_tree) {
    if (!candidates_.empty()) {
        ++round_cursor_;
        --round_left_;
    }
    for (auto step = path_.rbegin(); step != path_.rend(); ++step) {
        value = -value;
        auto& edge = edges_[step->edge];
        edge.sum += value;
        ++edge.visits;
        auto& parent = nodes_[step->node];
        ++parent.visits;
        if (solve_tree) propagate_proof(parent, edge);
    }
}

int Tree::puct_edge(int node, const SearchConfig& config, bool noise) {
    const auto& n = nodes_[node];
    if (noise && root_priors_.empty()) {
        std::gamma_distribution<double> gamma(config.dirichlet_alpha);
        root_priors_.resize(n.count);
        double sum = 0;
        for (float& prior : root_priors_) sum += prior = static_cast<float>(gamma(random_));
        for (int i = 0; i < n.count; ++i) {
            const double sample = sum > 0 ? root_priors_[i] / sum : 1.0 / n.count;
            root_priors_[i] = static_cast<float>((1 - config.dirichlet_fraction) * edges_[n.begin + i].prior
                                                 + config.dirichlet_fraction * sample);
        }
    }
    const double exploration = config.c_puct * std::sqrt(1.0 + n.visits);
    int best = n.begin;
    double best_score = -std::numeric_limits<double>::infinity();
    for (int i = 0; i < n.count; ++i) {
        const auto& edge = edges_[n.begin + i];
        const double prior = noise ? root_priors_[i] : edge.prior;
        const double q = edge.visits ? static_cast<double>(edge.sum) / edge.visits : 0.0;
        const double score = q + exploration * prior / (1.0 + edge.visits);
        if (score > best_score) {
            best_score = score;
            best = n.begin + i;
        }
    }
    return best;
}

void Tree::improved_logits(int node, const SearchConfig& config, double* scores) const {
    const auto& n = nodes_[node];
    double known_q = 0, prior_sum = 0;
    std::uint32_t max_visits = 0;
    for (int i = 0; i < n.count; ++i) {
        const auto& edge = edges_[n.begin + i];
        if (!edge.visits) continue;
        const double prior = std::max<double>(edge.prior, 1e-12);
        known_q += prior * edge.sum / edge.visits;
        prior_sum += prior;
        max_visits = std::max(max_visits, edge.visits);
    }
    const double mixed = prior_sum > 0 ? (n.value + n.visits * known_q / prior_sum) / (1.0 + n.visits)
                                      : n.value;
    for (int i = 0; i < n.count; ++i) {
        const auto& edge = edges_[n.begin + i];
        scores[i] = edge.visits ? static_cast<double>(edge.sum) / edge.visits : mixed;
    }
    const auto [lo, hi] = std::minmax_element(scores, scores + n.count);
    const double minimum = *lo;
    const double scale = (config.c_visit + max_visits) * config.c_scale / std::max(*hi - minimum, 1e-8);
    for (int i = 0; i < n.count; ++i)
        scores[i] = edges_[n.begin + i].log_prior + scale * (scores[i] - minimum);
}

int Tree::gumbel_edge(int node, const SearchConfig& config, bool self_play, int remaining) {
    const auto& n = nodes_[node];
    if (n.count == 1) return n.begin;
    std::array<double, kActions> scores;
    if (node != 0) {
        improved_logits(node, config, scores.data());
        const double top = *std::max_element(scores.begin(), scores.begin() + n.count);
        double total = 0;
        for (int i = 0; i < n.count; ++i) total += scores[i] = std::exp(scores[i] - top);
        int best = 0;
        double best_score = -std::numeric_limits<double>::infinity();
        for (int i = 0; i < n.count; ++i) {
            const double score = scores[i] / total - edges_[n.begin + i].visits / (1.0 + n.visits);
            if (score > best_score) {
                best_score = score;
                best = i;
            }
        }
        return n.begin + best;
    }

    if (round_left_ == 0) {
        int keep;
        if (candidates_.empty()) {
            std::extreme_value_distribution<double> gumbel;
            keep = std::min({config.considered, n.count, remaining});
            candidates_.reserve(n.count);
            for (int i = 0; i < n.count; ++i) {
                candidates_.push_back({n.begin + i, self_play ? gumbel(random_) : 0.0});
                scores[i] = edges_[n.begin + i].log_prior;
            }
        } else {
            keep = std::min(remaining, std::max(1, static_cast<int>(candidates_.size() / 2)));
            improved_logits(0, config, scores.data());
        }
        // Top-m at the start, then discard the lower-scoring half at each phase.
        std::partial_sort(candidates_.begin(), candidates_.begin() + keep, candidates_.end(),
                          [&](const Candidate& a, const Candidate& b) {
            const double first = scores[a.edge - n.begin] + a.noise;
            const double second = scores[b.edge - n.begin] + b.noise;
            return first == second ? a.edge < b.edge : first > second;
        });
        candidates_.resize(keep);
        const int phases = std::bit_width(static_cast<unsigned>(keep - 1));
        round_left_ = phases ? keep * std::max(1, remaining / (keep * phases)) : remaining;
        round_cursor_ = 0;
    }
    return candidates_[round_cursor_ % candidates_.size()].edge;
}

bool Tree::enter_leaf(const SearchConfig& config) {
    auto& leaf = nodes_[leaf_];
    forced_action_ = -1;
    const auto terminal = leaf.board.outcome_for(leaf.board.to_play());
    if (terminal) {
        leaf.value = static_cast<float>(*terminal);
    } else if (!leaf.board.winning_moves(leaf.board.to_play()).empty()) {
        leaf.value = 1;
    } else {
        auto threats = leaf.board.winning_moves(opponent(leaf.board.to_play()));
        forced_action_ = threats.pop_first();
        // Without a win of our own, two distinct threat squares are a proven loss.
        if (!threats.empty()) {
            leaf.value = -1;
        } else {
            if (config.vcf_depth > 0 && leaf.board.ply() >= 6) {
                int budget = config.vcf_moves;
                const int action = vcf_win(leaf.board, config.vcf_depth, budget);
                counts.vcf_moves += config.vcf_moves - budget;
                if (action >= 0) {
                    leaf.proof_action = static_cast<std::int16_t>(action);
                    leaf.value = 1;
                    leaf.status = Status::Solved;
                    ++counts.vcf_wins;
                    return false;
                }
            }
            if (!config.skip_forced || forced_action_ < 0) return true;
            // All other moves lose immediately. Follow this edge in the same simulation.
            const int begin = static_cast<int>(edges_.size());
            edges_.push_back({.prior = 1, .action = static_cast<std::uint16_t>(forced_action_)});
            leaf.begin = begin;
            leaf.count = 1;
            leaf.covers_legal = true;
            leaf.status = Status::Evaluated;
            ++counts.forced_skips;
            ++counts.expanded_edges;
            return false;
        }
    }
    leaf.status = Status::Solved;
    return false;
}

const Board* Tree::select(int& remaining, const SearchConfig& config, bool self_play) {
    while (remaining > 0) {
        leaf_ = 0;
        path_.clear();
        while (true) {
            if (nodes_[leaf_].status == Status::Fresh && enter_leaf(config)) return &nodes_[leaf_].board;
            if (nodes_[leaf_].status == Status::Solved) break;
            const int edge = config.gumbel ? gumbel_edge(leaf_, config, self_play, remaining)
                                           : puct_edge(leaf_, config, leaf_ == 0 && self_play);
            path_.push_back({leaf_, edge});
            if (edges_[edge].child < 0) {
                Board next = nodes_[leaf_].board;
                next.play(edges_[edge].action);
                const int child = static_cast<int>(nodes_.size());
                nodes_.push_back({next});
                edges_[edge].child = child;
            }
            leaf_ = edges_[edge].child;
        }

        if (path_.empty()) {
            remaining = 0;
            return nullptr;
        }
        backup(nodes_[leaf_].value, config.solve_tree);
        --remaining;
        if (nodes_.front().status == Status::Solved) remaining = 0;
    }
    return nullptr;
}

void Tree::expand(const Evaluation& evaluation, double prior_mass, int& remaining, const SearchConfig& config) {
    auto& leaf = nodes_[leaf_];
    auto legal = leaf.board.legal_moves();
    const int legal_count = legal.size();
    int count = forced_action_ >= 0 ? 1 : legal_count;
    std::array<bool, kActions> keep{};
    const bool filtering = forced_action_ < 0 && config.candidate_cap > 0 &&
                           legal_count > config.candidate_cap;
    if (filtering) {
        const auto local = leaf.board.nearby_moves(config.local_radius);
        std::array<int, kActions> ordered;
        int size = 0;
        for (auto moves = legal; !moves.empty();) ordered[size++] = moves.pop_first();
        std::sort(ordered.begin(), ordered.begin() + size, [&](int a, int b) {
            if (evaluation.policy[a] == evaluation.policy[b]) return a < b;
            return evaluation.policy[a] > evaluation.policy[b];
        });
        double mass = 0;
        count = 0;
        auto add = [&](int action) {
            keep[action] = true;
            ++count;
            mass += evaluation.policy[action];
        };
        for (int i = 0; i < size && count < config.global_candidates; ++i)
            if (!local.contains(ordered[i])) add(ordered[i]);
        for (int i = 0; i < size && count < config.candidate_cap; ++i)
            if (local.contains(ordered[i])) add(ordered[i]);
        for (int i = 0; i < size && (count < config.candidate_cap ||
                                   mass < prior_mass * config.prior_coverage || mass == 0); ++i)
            if (!keep[ordered[i]]) add(ordered[i]);
        prior_mass = mass;
    }
    const int begin = static_cast<int>(edges_.size());
    edges_.resize(edges_.size() + count);
    for (int i = 0; i < count; ++i) {
        auto& edge = edges_[begin + i];
        int action = forced_action_ >= 0 ? forced_action_ : legal.pop_first();
        while (filtering && !keep[action]) action = legal.pop_first();
        edge.action = static_cast<std::uint16_t>(action);
        edge.prior = forced_action_ >= 0 ? 1.0f : static_cast<float>(evaluation.policy[edge.action] / prior_mass);
        edge.log_prior = std::log(std::max(edge.prior, 1e-12f));
    }
    leaf.begin = begin;
    leaf.count = count;
    leaf.covers_legal = forced_action_ >= 0 || count == legal_count;
    leaf.value = evaluation.value;
    leaf.status = Status::Evaluated;
    counts.expanded_edges += count;
    if (!path_.empty()) {
        backup(leaf.value, config.solve_tree);
        --remaining;
        if (nodes_.front().status == Status::Solved) remaining = 0;
    }
}

RootResult Tree::result(const SearchConfig& config, bool self_play) {
    const auto& n = nodes_.front();
    RootResult result;
    result.value = n.value;
    double sum = 0;
    for (int i = 0; i < n.count; ++i) {
        const auto& e = edges_[n.begin + i];
        result.visits[e.action] = e.visits;
        result.value_sums[e.action] = e.sum;
        sum += e.sum;
    }
    if (n.status == Status::Solved) {
        result.solved = true;
        if (n.board.is_terminal()) return result;
        if (n.proof_action >= 0) {
            result.action = n.proof_action;
            result.policy[result.action] = 1;
            return result;
        }
        auto optimal = n.value > 0 ? n.board.winning_moves(n.board.to_play()) : n.board.legal_moves();
        const int count = optimal.size();
        int pick = self_play ? std::uniform_int_distribution<int>(0, count - 1)(random_) : 0;
        for (int a; (a = optimal.pop_first()) >= 0; --pick) {
            result.policy[a] = 1.0f / count;
            if (pick == 0) result.action = a;
        }
        return result;
    }
    for (int i = 0; i < n.count; ++i) {
        const auto& e = edges_[n.begin + i];
        result.policy[e.action] = n.visits ? static_cast<float>(e.visits) / n.visits : e.prior;
    }
    if (n.visits) result.value = static_cast<float>(sum / n.visits);
    if (config.gumbel && !candidates_.empty()) {
        std::array<double, kActions> scores;
        improved_logits(0, config, scores.data());
        const auto best = std::max_element(candidates_.begin(), candidates_.end(), [&](const auto& a, const auto& b) {
            return scores[a.edge - n.begin] + a.noise < scores[b.edge - n.begin] + b.noise;
        });
        result.action = edges_[best->edge].action;
        const double top = *std::max_element(scores.begin(), scores.begin() + n.count);
        double total = 0;
        for (int i = 0; i < n.count; ++i) total += scores[i] = std::exp(scores[i] - top);
        for (int i = 0; i < n.count; ++i)
            result.policy[edges_[n.begin + i].action] = static_cast<float>(scores[i] / total);
    } else if (self_play && !config.gumbel && n.count > 1) {
        result.action = std::discrete_distribution<int>(result.policy.begin(), result.policy.end())(random_);
    } else {
        result.action = static_cast<int>(std::max_element(result.policy.begin(), result.policy.end()) - result.policy.begin());
    }
    return result;
}

int Tree::copy_branch(int source, Tree& target) const {
    const auto& node = nodes_[source];
    const int index = static_cast<int>(target.nodes_.size());
    const int begin = static_cast<int>(target.edges_.size());
    target.nodes_.push_back(node);
    target.nodes_.back().begin = begin;
    target.edges_.insert(target.edges_.end(), edges_.begin() + node.begin, edges_.begin() + node.begin + node.count);
    for (int i = 0; i < node.count; ++i) {
        const int child = edges_[node.begin + i].child;
        if (child >= 0) {
            const int next = copy_branch(child, target);
            target.edges_[begin + i].child = next;
        }
    }
    return index;
}

Tree Tree::advanced(int action) const {
    const auto& node = nodes_.front();
    for (int i = 0; i < node.count; ++i) {
        const auto& edge = edges_[node.begin + i];
        if (edge.action == action && edge.child >= 0) {
            Tree target;
            target.random_ = random_;
            copy_branch(edge.child, target);
            return target;
        }
    }
    Board board = node.board;
    board.play(action);
    return Tree(board, random_.state);
}

std::size_t worker_count(std::size_t games, std::size_t workers, const SearchConfig& config) {
    if (!games || !workers) throw std::invalid_argument("games and workers must be positive");
    if (config.considered < 1 || config.considered > kActions ||
        !std::isfinite(config.c_puct) || config.c_puct <= 0 ||
        !std::isfinite(config.c_visit) || config.c_visit < 0 ||
        !std::isfinite(config.c_scale) || config.c_scale < 0 ||
        !std::isfinite(config.dirichlet_alpha) || config.dirichlet_alpha <= 0 ||
        !(config.dirichlet_fraction >= 0 && config.dirichlet_fraction <= 1) ||
        config.local_radius < 0 || config.local_radius >= kSize ||
        config.candidate_cap < 0 || config.candidate_cap > kActions ||
        config.global_candidates < 0 || config.global_candidates > config.candidate_cap ||
        !(config.prior_coverage >= 0 && config.prior_coverage <= 1) ||
        config.vcf_depth < 0 || config.vcf_depth > kActions / 2 || config.vcf_moves <= 0)
        throw std::invalid_argument("invalid search configuration");
    return std::min(games, workers);
}

double validate(const Board& board, const Evaluation& evaluation) {
    if (!std::isfinite(evaluation.value) || std::abs(evaluation.value) > 1.0f)
        throw std::invalid_argument("leaf value must be finite and in [-1, 1]");
    double total = 0;
    auto legal = board.legal_moves();
    for (int a; (a = legal.pop_first()) >= 0;) {
        const float probability = evaluation.policy[a];
        if (!std::isfinite(probability) || probability < 0)
            throw std::invalid_argument("legal move prior must be finite and nonnegative");
        total += probability;
    }
    if (total == 0) throw std::invalid_argument("legal move priors must have positive mass");
    return total;
}

class ForestGuard {
public:
    explicit ForestGuard(std::atomic_flag& busy) : busy_(busy) {
        if (busy_.test_and_set(std::memory_order_acquire)) throw std::runtime_error("search forest is already in use");
    }
    ~ForestGuard() { busy_.clear(std::memory_order_release); }
    ForestGuard(const ForestGuard&) = delete;
    ForestGuard& operator=(const ForestGuard&) = delete;

private:
    std::atomic_flag& busy_;
};

}  // namespace

struct SearchForest::Impl {
    Impl(std::size_t games, std::size_t count, const SearchConfig& config)
        : workers(worker_count(games, count, config)), config(config), trees(games) {}

    Workers workers;
    SearchConfig config;
    std::vector<Tree> trees;
    std::atomic_flag busy = ATOMIC_FLAG_INIT;
};

SearchForest::SearchForest(std::size_t games, std::size_t workers, std::uint64_t seed, SearchConfig config)
    : impl_(std::make_unique<Impl>(games, workers, config)) {
    impl_->workers.run(games, [&](std::size_t i) { impl_->trees[i] = Tree(Board{}, seed + i); });
}

SearchForest::SearchForest(std::span<const Board> boards, std::size_t workers, std::uint64_t seed, SearchConfig config)
    : impl_(std::make_unique<Impl>(boards.size(), workers, config)) {
    impl_->workers.run(boards.size(), [&](std::size_t i) { impl_->trees[i] = Tree(boards[i], seed + i); });
}

SearchForest::SearchForest(std::span<const std::uint8_t> planes, std::span<const Color> to_play,
                           std::size_t workers, std::uint64_t seed, SearchConfig config)
    : impl_(std::make_unique<Impl>(to_play.size(), workers, config)) {
    if (planes.size() % kEncoded || planes.size() / kEncoded != to_play.size())
        throw std::invalid_argument("one color per encoded board is required");
    impl_->workers.run(to_play.size(), [&](std::size_t i) {
        const std::span<const std::uint8_t, kEncoded> snapshot(planes.data() + i * kEncoded, kEncoded);
        impl_->trees[i] = Tree(Board::from_planes(snapshot, to_play[i]), seed + i);
    });
}

SearchForest::~SearchForest() = default;
std::size_t SearchForest::size() const noexcept { return impl_->trees.size(); }
Board SearchForest::root(std::size_t slot) const {
    const ForestGuard lock(impl_->busy);
    return impl_->trees.at(slot).root();
}

SearchReport SearchForest::search(const Evaluate& evaluate, int simulations, bool self_play) {
    if (simulations <= 0) throw std::invalid_argument("simulation budget must be positive");
    return search(evaluate, std::vector<int>(size(), simulations), self_play);
}

SearchReport SearchForest::search(const Evaluate& evaluate, std::span<const int> simulations, bool self_play) {
    const ForestGuard lock(impl_->busy);
    const auto count = size();
    if (!evaluate || simulations.size() != count ||
        std::any_of(simulations.begin(), simulations.end(), [](int budget) { return budget < 0; }))
        throw std::invalid_argument("an evaluator and one nonnegative simulation budget per tree are required");
    const auto& config = impl_->config;
    std::vector<int> remaining(simulations.begin(), simulations.end());
    std::vector<std::size_t> row(count, count);
    std::vector<const Board*> leaves(count), batched_leaves;
    batched_leaves.reserve(count);
    std::vector<std::uint8_t> states(count * kEncoded);
    std::vector<Evaluation> predictions(count);
    std::vector<double> prior_mass(count);
    SearchReport report;
    report.roots.resize(count);

    impl_->workers.run(count, [&](std::size_t i) {
        if (simulations[i]) impl_->trees[i].begin_search();
    });
    while (true) {
        impl_->workers.run(count, [&](std::size_t i) {
            if (!simulations[i]) return;
            auto& tree = impl_->trees[i];
            if (row[i] != count) tree.expand(predictions[row[i]], prior_mass[row[i]], remaining[i], config);
            leaves[i] = tree.select(remaining[i], config, self_play);
            if (leaves[i]) leaves[i]->encode(states.data() + i * kEncoded);
        });
        batched_leaves.clear();
        for (std::size_t i = 0; i < count; ++i) {
            row[i] = count;
            if (!leaves[i]) continue;
            row[i] = batched_leaves.size();
            batched_leaves.push_back(leaves[i]);
            if (row[i] != i)
                std::memcpy(states.data() + row[i] * kEncoded, states.data() + i * kEncoded, kEncoded);
        }
        const auto active = batched_leaves.size();
        if (!active) break;
        auto batch = std::span(predictions).first(active);
        std::fill(batch.begin(), batch.end(), Evaluation{});
        evaluate(std::span<const std::uint8_t>(states).first(active * kEncoded), batch);
        for (std::size_t i = 0; i < active; ++i)
            prior_mass[i] = validate(*batched_leaves[i], predictions[i]);
        report.network_rows += active;
        ++report.batches;
    }
    impl_->workers.run(count, [&](std::size_t i) {
        if (simulations[i]) report.roots[i] = impl_->trees[i].result(config, self_play);
    });
    for (std::size_t i = 0; i < count; ++i) {
        if (!simulations[i]) continue;
        const auto& tree = impl_->trees[i];
        report.proof_backups += tree.counts.proof_backups;
        report.forced_skips += tree.counts.forced_skips;
        report.vcf_wins += tree.counts.vcf_wins;
        report.vcf_moves += tree.counts.vcf_moves;
        report.expanded_edges += tree.counts.expanded_edges;
    }
    return report;
}

void SearchForest::advance(std::span<const std::optional<int>> actions) {
    const ForestGuard lock(impl_->busy);
    if (actions.size() != size()) throw std::invalid_argument("one action or nullopt per game is required");
    for (std::size_t i = 0; i < size(); ++i)
        if (actions[i] && !impl_->trees[i].root().is_legal(*actions[i]))
            throw std::invalid_argument("illegal move in advance");
    std::vector<Tree> next(size());
    impl_->workers.run(size(), [&](std::size_t i) {
        if (actions[i]) next[i] = impl_->trees[i].advanced(*actions[i]);
    });
    for (std::size_t i = 0; i < size(); ++i)
        if (actions[i]) impl_->trees[i] = std::move(next[i]);
}

void SearchForest::replace(std::span<const std::size_t> slots, std::span<const Board> boards, std::uint64_t seed) {
    const ForestGuard lock(impl_->busy);
    if (slots.size() != boards.size()) throw std::invalid_argument("one board per replacement slot is required");
    std::vector<bool> seen(size());
    for (const auto slot : slots) {
        if (slot >= size()) throw std::out_of_range("replacement slot outside forest");
        if (seen[slot]) throw std::invalid_argument("duplicate replacement slot");
        seen[slot] = true;
    }
    std::vector<Tree> next(slots.size());
    impl_->workers.run(slots.size(), [&](std::size_t i) { next[i] = Tree(boards[i], seed + slots[i]); });
    for (std::size_t i = 0; i < slots.size(); ++i) impl_->trees[slots[i]] = std::move(next[i]);
}

}  // namespace gomoku
