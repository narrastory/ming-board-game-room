#include "search.hpp"

#include <algorithm>
#include <atomic>
#include <bit>
#include <cmath>
#include <condition_variable>
#include <exception>
#include <stdexcept>
#include <thread>

namespace reversi {
namespace {

// Workers live for an entire search, including all inference waves. Only the
// calling thread interacts with Python. A tree has one owner within each wave.
class WorkerTeam {
public:
    explicit WorkerTeam(int count) {
        try {
            for (int i = 1; i < count; ++i) workers_.emplace_back([this] { worker(); });
        } catch (...) { stop(); throw; }
    }
    ~WorkerTeam() { stop(); }

    void run(int size, std::function<void(int)> job) {
        if (workers_.empty()) {
            for (int i = 0; i < size; ++i) job(i);
            return;
        }
        {
            std::lock_guard lock(mutex_);
            job_ = std::move(job);
            next_ = 0;
            size_ = size;
            unfinished_ = workers_.size();
            error_ = nullptr;
            ++generation_;
        }
        start_.notify_all();
        work();
        std::unique_lock lock(mutex_);
        done_.wait(lock, [&] { return !unfinished_; });
        if (error_) std::rethrow_exception(error_);
    }

private:
    void work() {
        try {
            for (int i = next_++; i < size_; i = next_++) job_(i);
        } catch (...) {
            std::lock_guard lock(mutex_);
            if (!error_) error_ = std::current_exception();
        }
    }
    void worker() {
        unsigned seen = 0;
        std::unique_lock lock(mutex_);
        while (true) {
            start_.wait(lock, [&] { return stopped_ || generation_ != seen; });
            if (stopped_) return;
            seen = generation_;
            lock.unlock();
            work();
            lock.lock();
            if (--unfinished_ == 0) done_.notify_one();
        }
    }
    void stop() {
        {
            std::lock_guard lock(mutex_);
            stopped_ = true;
        }
        start_.notify_all();
        for (auto& thread : workers_) thread.join();
    }
    std::vector<std::thread> workers_;
    std::mutex mutex_;
    std::condition_variable start_, done_;
    std::atomic<int> next_{0};
    int size_ = 0, unfinished_ = 0;
    unsigned generation_ = 0;
    bool stopped_ = false;
    std::exception_ptr error_;
    std::function<void(int)> job_;
};

void validate(const Board& board, const Evaluation& eval) {
    if (!std::isfinite(eval.value) || std::abs(eval.value) > 1.)
        throw std::invalid_argument("leaf value must be finite and in [-1,1]");
    double total = 0;
    for (Bits moves = board.legal; moves; moves &= moves - 1) {
        float prior = eval.policy[std::countr_zero(moves)];
        if (!std::isfinite(prior) || prior < 0) throw std::invalid_argument("invalid legal prior");
        total += prior;
    }
    if (total == 0) throw std::invalid_argument("legal priors must have positive mass");
}

}  // namespace

SearchForest::SearchForest(const std::vector<Board>& boards, const std::vector<std::uint64_t>& seeds,
                           int workers, const SearchParams& params) : workers_(workers), params_(params) {
    if (boards.size() != seeds.size()) throw std::invalid_argument("one seed required per tree");
    if (workers < 1 || !std::isfinite(params.c_puct) || params.c_puct <= 0)
        throw std::invalid_argument("workers and c_puct must be positive");
    if (params.exact_leaf < 0 || params.exact_leaf > params.exact_root || params.exact_root > kMaxExactEmpties)
        throw std::invalid_argument("exact horizons require 0 <= exact_leaf <= exact_root <= 20");
    if (params.considered < 1 || !(params.c_visit >= 0) || !(params.c_scale >= 0) ||
        !std::isfinite(params.c_visit) || !std::isfinite(params.c_scale))
        throw std::invalid_argument("invalid Gumbel parameters");
    trees_.reserve(boards.size());
    for (std::size_t i = 0; i < boards.size(); ++i) trees_.emplace_back(boards[i], seeds[i]);
}

SearchReport SearchForest::search(const Evaluate& evaluate, int simulations, bool self_play, int opening, int middle) {
    std::unique_lock guard(busy_, std::try_to_lock);
    if (!guard) throw std::runtime_error("forest is already in use");
    if (simulations == 0 || simulations < -1 || opening < 1 || middle < 1) throw std::invalid_argument("invalid simulation budget");
    const int size = static_cast<int>(trees_.size());
    WorkerTeam team(std::min(size, workers_));
    std::vector<int> remaining(size), row(size, -1);
    std::vector<const Board*> pending(size), batch;
    std::vector<Evaluation> predictions;
    SearchReport report;
    for (int i = 0; i < size; ++i) {
        const Board& b = trees_[i].root();
        remaining[i] = simulations == -1 ? (std::popcount(b.black | b.white) < 14 ? opening : middle)
                                         : simulations;
        trees_[i].solves = 0;
        trees_[i].begin_search(remaining[i], params_);
    }
    while (true) {
        team.run(size, [&](int i) {
            if (row[i] >= 0) trees_[i].expand(predictions[row[i]], remaining[i]);
            pending[i] = trees_[i].select(remaining[i], params_, self_play);
        });
        batch.clear();
        for (int i = 0; i < size; ++i) {
            row[i] = -1;
            if (pending[i]) {
                row[i] = static_cast<int>(batch.size());
                batch.push_back(pending[i]);
            }
        }
        if (batch.empty()) break;
        predictions.resize(batch.size());
        evaluate(batch, predictions);
        for (std::size_t i = 0; i < batch.size(); ++i) validate(*batch[i], predictions[i]);
        ++report.batches;
        report.network_rows += batch.size();
    }
    for (auto& tree : trees_) {
        report.roots.push_back(tree.result(params_, self_play));
        report.exact_calls += tree.solves;
    }
    return report;
}

void SearchForest::advance(const std::vector<std::optional<int>>& actions) {
    std::unique_lock guard(busy_, std::try_to_lock);
    if (!guard) throw std::runtime_error("forest is already in use");
    if (actions.size() != trees_.size()) throw std::invalid_argument("one action or None per tree");
    for (std::size_t i = 0; i < trees_.size(); ++i)
        if (actions[i] && !trees_[i].root().is_legal(*actions[i]))
            throw std::invalid_argument("illegal action for tree " + std::to_string(i));
    for (std::size_t i = 0; i < trees_.size(); ++i)
        if (actions[i]) trees_[i].advance(*actions[i]);
}

void SearchForest::replace(const std::vector<int>& slots, const std::vector<Board>& boards,
                           const std::vector<std::uint64_t>& seeds) {
    std::unique_lock guard(busy_, std::try_to_lock);
    if (!guard) throw std::runtime_error("forest is already in use");
    if (boards.size() != slots.size() || seeds.size() != slots.size())
        throw std::invalid_argument("one board and seed per replacement slot required");
    std::vector<bool> seen(trees_.size());
    std::vector<SearchTree> replacements;
    replacements.reserve(slots.size());
    for (std::size_t i = 0; i < slots.size(); ++i) {
        int slot = slots[i];
        if (slot < 0 || static_cast<std::size_t>(slot) >= trees_.size())
            throw std::out_of_range("replacement slot outside forest");
        if (seen[slot]) throw std::invalid_argument("duplicate replacement slot");
        seen[slot] = true;
        replacements.emplace_back(boards[i], seeds[i]);
    }
    for (std::size_t i = 0; i < slots.size(); ++i)
        trees_[slots[i]] = std::move(replacements[i]);
}

}  // namespace reversi
