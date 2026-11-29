#include "search.hpp"

#include <algorithm>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <exception>
#include <limits>
#include <mutex>
#include <numeric>
#include <random>
#include <stdexcept>
#include <thread>

namespace quoridor {

void SearchProfile::add(const SearchProfile& other) {
    selection_cpu_seconds += other.selection_cpu_seconds;
    wall_legality_cpu_seconds += other.wall_legality_cpu_seconds;
    topology_cpu_seconds += other.topology_cpu_seconds;
    all_pairs_bfs_cpu_seconds += other.all_pairs_bfs_cpu_seconds;
    observation_pack_cpu_seconds += other.observation_pack_cpu_seconds;
    backup_cpu_seconds += other.backup_cpu_seconds;
    callback_seconds += other.callback_seconds;
    topology_hits += other.topology_hits;
    topology_misses += other.topology_misses;
    all_pairs_builds += other.all_pairs_builds;
}

namespace {

class ProfileTimer {
public:
    using Clock = std::chrono::steady_clock;
    explicit ProfileTimer(double* total) : total_(total), start_(total ? Clock::now() : Clock::time_point{}) {}
    ~ProfileTimer() {
        if (total_) *total_ += std::chrono::duration<double>(Clock::now() - start_).count();
    }

private:
    double* total_;
    Clock::time_point start_;
};

struct WorkerContext {
    TopologyCache cache;
    SearchProfile counters;
    SearchProfile* profile = nullptr;

    Topology& topology(WallLayout walls) {
        if (!profile) return cache.get(walls);
        const ProfileTimer time(&profile->topology_cpu_seconds);
        bool missed = false;
        auto& topology = cache.get(walls, &missed);
        ++(missed ? profile->topology_misses : profile->topology_hits);
        return topology;
    }

    ActionMask legal(Topology& topology, const Board& board) {
        const ProfileTimer time(profile ? &profile->wall_legality_cpu_seconds : nullptr);
        return topology.legal_actions(board);
    }

    Observation observe(const Board& board) {
        auto& layout = topology(board.walls());
        if (profile && !layout.has_distances()) {
            const ProfileTimer time(&profile->all_pairs_bfs_cpu_seconds);
            layout.build_distances();
            ++profile->all_pairs_builds;
        }
        const ProfileTimer time(profile ? &profile->observation_pack_cpu_seconds : nullptr);
        return layout.observe(board);
    }
};

// Only the owner thread touches its trees and its topology cache during a phase.
// The caller is worker zero and also owns the evaluator.
class WorkerTeam {
public:
    explicit WorkerTeam(std::size_t count) : count_(count) {
        try {
            for (std::size_t id = 1; id < count_; ++id)
                threads_.emplace_back([this, id] { work(id); });
        } catch (...) {
            stop();
            throw;
        }
    }
    ~WorkerTeam() { stop(); }

    void run(const std::function<void(std::size_t)>& phase) {
        if (count_ == 1) {
            phase(0);
            return;
        }
        {
            std::lock_guard lock(mutex_);
            phase_ = &phase;
            remaining_ = threads_.size();
            failure_ = nullptr;
            ++generation_;
        }
        ready_.notify_all();
        execute(phase, 0);
        std::unique_lock lock(mutex_);
        done_.wait(lock, [this] { return remaining_ == 0; });
        if (failure_) std::rethrow_exception(failure_);
    }

private:
    void execute(const std::function<void(std::size_t)>& phase, std::size_t id) {
        try {
            phase(id);
        } catch (...) {
            std::lock_guard lock(mutex_);
            if (!failure_) failure_ = std::current_exception();
        }
    }

    void work(std::size_t id) {
        std::unique_lock lock(mutex_);
        std::size_t seen = 0;
        while (true) {
            ready_.wait(lock, [this, seen] { return stopping_ || generation_ != seen; });
            if (stopping_) return;
            seen = generation_;
            const auto* phase = phase_;
            lock.unlock();
            execute(*phase, id);
            lock.lock();
            if (--remaining_ == 0) done_.notify_one();
        }
    }

    void stop() {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        ready_.notify_all();
        for (auto& thread : threads_) thread.join();
    }

    std::size_t count_;
    std::mutex mutex_;
    std::condition_variable ready_, done_;
    std::vector<std::thread> threads_;
    const std::function<void(std::size_t)>* phase_ = nullptr;
    std::exception_ptr failure_;
    std::size_t generation_ = 0, remaining_ = 0;
    bool stopping_ = false;
};

enum class NodeState { Fresh, Awaiting, Ready, Exact };
struct Node;

struct Edge {
    int action;
    double log_prior = 0;
    double prior = 0;
    std::uint64_t visits = 0;
    double value_sum = 0;
    std::unique_ptr<Node> child;
};

struct Node {
    explicit Node(Board position) : board(position) {}

    Board board;
    std::vector<Edge> edges;
    std::uint64_t visits = 0;
    float value = 0;
    NodeState state = NodeState::Fresh;
};

void prepare(Node& node, WorkerContext& ctx) {
    if (node.state != NodeState::Fresh) return;
    if (const auto winner = node.board.winner()) {
        node.value = *winner == node.board.to_move() ? 1 : -1;
        node.state = NodeState::Exact;
        return;
    }
    auto& topology = ctx.topology(node.board.walls());
    std::vector<Edge> edges;
    const int goal = node.board.to_move() == Player::North ? 8 : 0;
    for (int move : topology.pawn_moves(node.board))
        if (move / kSide == goal) edges.push_back(Edge{.action = move});
    if (!edges.empty()) {
        node.edges = std::move(edges);
        node.value = 1;
        node.state = NodeState::Exact;
        return;
    }
    const auto legal = ctx.legal(topology, node.board);
    edges.reserve(std::count(legal.begin(), legal.end(), true));
    for (int action = 0; action < kActions; ++action)
        if (legal[action]) edges.push_back(Edge{.action = action});
    if (edges.empty()) throw std::logic_error("live board has no legal actions");
    node.edges = std::move(edges);
    node.state = NodeState::Awaiting;
}

void validate(const Node& node, const Evaluation& evaluation) {
    if (!std::isfinite(evaluation.value) || std::abs(evaluation.value) > 1)
        throw std::invalid_argument("evaluation value must be in [-1, 1]");
    for (const auto& edge : node.edges)
        if (!std::isfinite(evaluation.logits[node.board.canonical_action(edge.action)]))
            throw std::invalid_argument("legal policy logits must be finite");
}

void set_evaluation(Node& node, const Evaluation& evaluation) {
    double max_logit = -std::numeric_limits<double>::infinity();
    for (auto& edge : node.edges) {
        edge.log_prior = evaluation.logits[node.board.canonical_action(edge.action)];
        max_logit = std::max(max_logit, edge.log_prior);
    }
    double sum = 0;
    for (auto& edge : node.edges) sum += std::exp(edge.log_prior - max_logit);
    const double log_sum = std::log(sum);
    for (auto& edge : node.edges) {
        edge.log_prior = edge.log_prior - max_logit - log_sum;
        edge.prior = std::exp(edge.log_prior);
    }
    node.value = evaluation.value;
    node.state = NodeState::Ready;
}

using Scores = std::array<double, kActions>;

Scores improved_logits(const Node& node, const SearchConfig& config) {
    double weighted = 0, weight = 0;
    std::uint64_t most_visited = 0;
    for (const auto& edge : node.edges) if (edge.visits) {
        const double p = std::max(edge.prior, 1e-12);
        weighted += p * edge.value_sum / edge.visits;
        weight += p;
        most_visited = std::max(most_visited, edge.visits);
    }
    const double mixed = weight ? (node.value + node.visits * weighted / weight) / (1.0 + node.visits)
                                : node.value;
    const auto count = node.edges.size();
    Scores scores{};
    for (std::size_t i = 0; i < count; ++i) {
        const auto& edge = node.edges[i];
        scores[i] = edge.visits ? edge.value_sum / edge.visits : mixed;
    }
    const auto [lo, hi] = std::minmax_element(scores.begin(), scores.begin() + count);
    const double minimum = *lo;
    const double scale = (config.c_visit + most_visited) * config.c_scale /
                         std::max(*hi - minimum, 1e-8);
    for (std::size_t i = 0; i < count; ++i)
        scores[i] = node.edges[i].log_prior + scale * (scores[i] - minimum);
    return scores;
}

void softmax(Scores& scores, std::size_t count) {
    const double max = *std::max_element(scores.begin(), scores.begin() + count);
    double sum = 0;
    for (std::size_t i = 0; i < count; ++i) sum += scores[i] = std::exp(scores[i] - max);
    for (std::size_t i = 0; i < count; ++i) scores[i] /= sum;
}

std::size_t inner_action(const Node& node, const SearchConfig& config) {
    auto policy = improved_logits(node, config);
    softmax(policy, node.edges.size());
    for (std::size_t i = 0; i < node.edges.size(); ++i)
        policy[i] -= node.edges[i].visits / (1.0 + node.visits);
    return std::max_element(policy.begin(), policy.begin() + node.edges.size()) - policy.begin();
}

class RootRound {
public:
    RootRound() = default;
    RootRound(const Node& root, int simulations, const SearchConfig& config,
              bool self_play, std::mt19937_64& random) {
        if (root.state == NodeState::Exact) return;
        budget_ = root.edges.size() == 1 ? 1 : simulations;
        remaining_ = budget_;
        candidates_.resize(root.edges.size());
        std::iota(candidates_.begin(), candidates_.end(), 0);
        if (self_play) {
            std::extreme_value_distribution<double> gumbel;
            for (auto index : candidates_) noise_[index] = gumbel(random);
        }
        Scores initial{};
        for (auto index : candidates_) initial[index] = root.edges[index].log_prior;
        rank(initial);
        candidates_.resize(std::min({candidates_.size(), static_cast<std::size_t>(config.considered),
                                    static_cast<std::size_t>(budget_)}));
        phases_ = std::max(1, static_cast<int>(std::bit_width(candidates_.size() - 1)));
        begin_phase();
    }

    bool finished() const { return remaining_ == 0; }
    std::size_t next() const { return candidates_[phase_visits_ % candidates_.size()]; }

    void record(const Node& root, const SearchConfig& config) {
        ++visits_[next()];
        ++phase_visits_;
        --remaining_;
        if (remaining_ && phase_visits_ == phase_budget_) {
            rank(improved_logits(root, config));
            candidates_.resize((candidates_.size() + 1) / 2);
            begin_phase();
        }
    }

    std::size_t best(const Scores& logits) const {
        return *std::max_element(candidates_.begin(), candidates_.end(), [&](auto a, auto b) {
            if (visits_[a] != visits_[b]) return visits_[a] < visits_[b];
            return logits[a] + noise_[a] < logits[b] + noise_[b];
        });
    }

private:
    void begin_phase() {
        const int count = static_cast<int>(candidates_.size());
        phase_visits_ = 0;
        phase_budget_ = count == 1 ? remaining_ : count * std::max(1, budget_ / phases_ / count);
    }

    void rank(const Scores& logits) {
        std::stable_sort(candidates_.begin(), candidates_.end(), [&](auto a, auto b) {
            return logits[a] + noise_[a] > logits[b] + noise_[b];
        });
    }

    std::vector<std::size_t> candidates_;
    Scores noise_{};
    std::array<int, kActions> visits_{};
    int budget_ = 0, remaining_ = 0, phases_ = 1, phase_visits_ = 0, phase_budget_ = 0;
};

struct Descent {
    Node* leaf;
    std::vector<std::pair<Node*, Edge*>> path;
    std::optional<float> repeated_value;
};

void backup(const Descent& descent) {
    double value = descent.repeated_value.value_or(descent.leaf->value);
    for (auto pos = descent.path.rbegin(); pos != descent.path.rend(); ++pos) {
        auto [node, edge] = *pos;
        value = -value;
        ++node->visits;
        ++edge->visits;
        edge->value_sum += value;
    }
}

RootResult result(const Node& root, const RootRound& round, const SearchConfig& config,
                  WorkerContext& ctx) {
    RootResult out;
    out.value = root.value;
    if (root.state == NodeState::Exact) {
        out.solved = true;
        if (!root.edges.empty()) {
            out.legal = ctx.legal(ctx.topology(root.board.walls()), root.board);
            out.action = root.edges.front().action;
            const float probability = 1.0f / root.edges.size();
            for (const auto& edge : root.edges) out.policy[edge.action] = probability;
        }
        return out;
    }
    auto logits = improved_logits(root, config);
    out.action = root.edges[round.best(logits)].action;
    softmax(logits, root.edges.size());
    double value_sum = 0;
    for (std::size_t i = 0; i < root.edges.size(); ++i) {
        const auto& edge = root.edges[i];
        out.legal[edge.action] = true;
        out.visits[edge.action] = edge.visits;
        out.policy[edge.action] = static_cast<float>(logits[i]);
        value_sum += edge.value_sum;
    }
    if (root.visits) out.value = static_cast<float>(value_sum / root.visits);
    return out;
}

}  // namespace

class SearchTree {
public:
    SearchTree(Board board, std::uint64_t seed) : root(std::make_unique<Node>(board)), random(seed) {}

    Descent descend(std::size_t first, WorkerContext& ctx, const SearchConfig& config) {
        Descent descent{root.get(), {}, std::nullopt};
        Edge* edge = &root->edges[first];
        while (true) {
            Node* parent = descent.leaf;
            if (!edge->child) edge->child = std::make_unique<Node>(parent->board.play_legal(edge->action));
            descent.path.emplace_back(parent, edge);
            descent.leaf = edge->child.get();
            if (edge->action < kSquares) {
                for (const auto& [ancestor, ignored] : descent.path) {
                    if (ancestor->board == descent.leaf->board) {
                        descent.repeated_value = ancestor->value;
                        return descent;
                    }
                }
            }
            prepare(*descent.leaf, ctx);
            if (descent.leaf->state != NodeState::Ready) return descent;
            const ProfileTimer selection(ctx.profile ? &ctx.profile->selection_cpu_seconds : nullptr);
            edge = &descent.leaf->edges[inner_action(*descent.leaf, config)];
        }
    }

    std::unique_ptr<Node>* existing_child(int action) {
        auto edge = std::find_if(root->edges.begin(), root->edges.end(),
                                 [action](const Edge& item) { return item.action == action; });
        return edge != root->edges.end() && edge->child ? &edge->child : nullptr;
    }

    Board after(int action) const {
        const auto edge = std::find_if(root->edges.begin(), root->edges.end(),
                                       [action](const Edge& item) { return item.action == action; });
        return edge == root->edges.end() ? root->board.play(action) : root->board.play_legal(action);
    }

    std::unique_ptr<Node> root;
    std::mt19937_64 random;
};

struct SearchForest::Impl {
    struct UseGuard {
        explicit UseGuard(std::atomic<bool>& busy) : busy(busy) {
            if (busy.exchange(true, std::memory_order_acquire))
                throw std::logic_error("search forest is already in use");
        }
        ~UseGuard() { busy.store(false, std::memory_order_release); }
        UseGuard(const UseGuard&) = delete;
        UseGuard& operator=(const UseGuard&) = delete;
        std::atomic<bool>& busy;
    };

    SearchConfig config;
    std::vector<SearchTree> trees;
    std::vector<WorkerContext> contexts;
    std::unique_ptr<WorkerTeam> workers;
    mutable std::atomic<bool> busy{false};
    std::vector<Observation> observations;
    std::vector<Evaluation> evaluations;

    UseGuard lock() const { return UseGuard(busy); }

    template<class Phase>
    void run_slots(std::size_t only_slot, const Phase& phase) {
        if (only_slot < trees.size()) {
            phase(only_slot, contexts[only_slot % contexts.size()]);
            return;
        }
        workers->run([&](std::size_t id) {
            auto& ctx = contexts[id];
            for (std::size_t slot = id; slot < trees.size(); slot += contexts.size())
                phase(slot, ctx);
        });
    }

    void evaluate(const std::vector<Node*>& leaves, const Evaluator& callback, SearchReport& report) {
        std::vector<std::size_t> slots;
        slots.reserve(leaves.size());
        for (std::size_t slot = 0; slot < leaves.size(); ++slot)
            if (leaves[slot]) slots.push_back(slot);
        if (slots.empty()) return;

        observations.resize(slots.size());
        if (slots.size() == 1) {
            const auto slot = slots.front();
            observations.front() = contexts[slot % contexts.size()].observe(leaves[slot]->board);
        } else {
            workers->run([&](std::size_t id) {
                for (std::size_t row = 0; row < slots.size(); ++row) {
                    const auto slot = slots[row];
                    if (slot % contexts.size() == id)
                        observations[row] = contexts[id].observe(leaves[slot]->board);
                }
            });
        }
        evaluations.assign(slots.size(), Evaluation{});
        {
            const ProfileTimer time(config.profile ? &report.profile.callback_seconds : nullptr);
            callback(observations, evaluations);
        }
        for (std::size_t row = 0; row < slots.size(); ++row) validate(*leaves[slots[row]], evaluations[row]);
        // Validate the full reply before committing any of its rows.
        for (std::size_t row = 0; row < slots.size(); ++row) set_evaluation(*leaves[slots[row]], evaluations[row]);
        report.network_rows += slots.size();
        ++report.inference_batches;
    }
};

SearchForest::SearchForest(std::span<const Board> roots, std::uint64_t seed, SearchConfig config)
    : impl_(std::make_unique<Impl>()) {
    if (roots.empty()) throw std::invalid_argument("provide at least one root");
    if (config.considered < 1 || config.considered > kActions ||
        !std::isfinite(config.c_visit) || config.c_visit < 0 ||
        !std::isfinite(config.c_scale) || config.c_scale < 0 || config.workers < 1)
        throw std::invalid_argument("invalid Gumbel search configuration");
    impl_->config = config;
    const auto workers = std::min(roots.size(), static_cast<std::size_t>(config.workers));
    impl_->contexts.resize(workers);
    impl_->workers = std::make_unique<WorkerTeam>(workers);
    for (auto& ctx : impl_->contexts)
        if (config.profile) ctx.profile = &ctx.counters;
    impl_->trees.reserve(roots.size());
    for (const auto& board : roots) impl_->trees.emplace_back(board, seed++);
    impl_->observations.reserve(roots.size());
    impl_->evaluations.reserve(roots.size());
}

SearchForest::~SearchForest() = default;

std::size_t SearchForest::size() const noexcept { return impl_->trees.size(); }

Board SearchForest::root(std::size_t slot) const {
    const auto lock = impl_->lock();
    return impl_->trees.at(slot).root->board;
}

SearchReport SearchForest::search(const Evaluator& evaluate, int simulations, bool self_play) {
    if (simulations < 1) throw std::invalid_argument("search requires a positive budget");
    return search(evaluate, std::vector<int>(size(), simulations), self_play);
}

SearchReport SearchForest::search(const Evaluator& evaluate, std::span<const int> budgets, bool self_play) {
    const auto lock = impl_->lock();
    if (!evaluate || budgets.size() != size() ||
        std::any_of(budgets.begin(), budgets.end(), [](int budget) { return budget < 0; }))
        throw std::invalid_argument("search requires an evaluator and a nonnegative budget per slot");
    SearchReport report;
    for (auto& ctx : impl_->contexts) ctx.counters = {};
    std::size_t only_slot = size();
    for (std::size_t slot = 0; slot < size(); ++slot) {
        if (!budgets[slot]) continue;
        if (only_slot != size()) {
            only_slot = size();
            break;
        }
        only_slot = slot;
    }
    std::vector<Node*> pending(size());
    impl_->run_slots(only_slot, [&](std::size_t slot, WorkerContext& ctx) {
        if (!budgets[slot]) return;
        auto& root = *impl_->trees[slot].root;
        prepare(root, ctx);
        if (root.state == NodeState::Awaiting) pending[slot] = &root;
    });
    impl_->evaluate(pending, evaluate, report);

    std::vector<RootRound> rounds(size());
    impl_->run_slots(only_slot, [&](std::size_t slot, WorkerContext& ctx) {
        if (!budgets[slot]) return;
        auto& tree = impl_->trees[slot];
        const ProfileTimer time(ctx.profile ? &ctx.profile->selection_cpu_seconds : nullptr);
        rounds[slot] = RootRound(*tree.root, budgets[slot], impl_->config, self_play, tree.random);
    });
    std::vector<std::optional<Descent>> descents(size());
    while (true) {
        impl_->run_slots(only_slot, [&](std::size_t slot, WorkerContext& ctx) {
            auto& tree = impl_->trees[slot];
            auto& round = rounds[slot];
            auto& descent = descents[slot];
            if (descent) {
                const ProfileTimer time(ctx.profile ? &ctx.profile->backup_cpu_seconds : nullptr);
                backup(*descent);
                round.record(*tree.root, impl_->config);
            }
            pending[slot] = nullptr;
            if (round.finished()) {
                descent.reset();
                return;
            }
            descent = tree.descend(round.next(), ctx, impl_->config);
            if (!descent->repeated_value && descent->leaf->state == NodeState::Awaiting)
                pending[slot] = descent->leaf;
        });
        std::size_t count = 0;
        for (std::size_t slot = 0; slot < size(); ++slot) {
            if (!descents[slot]) continue;
            ++count;
            if (descents[slot]->repeated_value) ++report.cycle_backups;
        }
        if (!count) break;
        impl_->evaluate(pending, evaluate, report);
        report.completed_simulations += count;
    }
    report.roots.resize(size());
    impl_->run_slots(only_slot, [&](std::size_t slot, WorkerContext& ctx) {
        if (budgets[slot])
            report.roots[slot] = result(*impl_->trees[slot].root, rounds[slot], impl_->config, ctx);
    });
    if (impl_->config.profile)
        for (const auto& ctx : impl_->contexts) report.profile.add(ctx.counters);
    return report;
}

void SearchForest::advance(std::span<const std::optional<int>> actions) {
    const auto lock = impl_->lock();
    if (actions.size() != size()) throw std::invalid_argument("provide one action per root");
    struct Advance {
        std::unique_ptr<Node>* child = nullptr;
        std::unique_ptr<Node> new_root;
    };
    std::vector<Advance> next(size());
    for (std::size_t i = 0; i < actions.size(); ++i) if (actions[i]) {
        auto& tree = impl_->trees[i];
        next[i].child = tree.existing_child(*actions[i]);
        if (!next[i].child) next[i].new_root = std::make_unique<Node>(tree.after(*actions[i]));
    }
    for (std::size_t i = 0; i < next.size(); ++i) {
        auto& [child, replacement] = next[i];
        if (child) replacement = std::move(*child);
        if (replacement) impl_->trees[i].root = std::move(replacement);
    }
}

void SearchForest::replace(std::size_t slot, Board board) {
    const auto lock = impl_->lock();
    impl_->trees.at(slot).root = std::make_unique<Node>(board);
}

}  // namespace quoridor
