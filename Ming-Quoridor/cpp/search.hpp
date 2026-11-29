#pragma once

#include "board.hpp"

#include <functional>
#include <memory>
#include <span>

namespace quoridor {

struct Evaluation {
    std::array<float, kActions> logits{};  // Always in canonical coordinates.
    float value = 0;  // Expected outcome for the side to move.
};

using Evaluator = std::function<void(std::span<const Observation>, std::span<Evaluation>)>;

struct SearchConfig {
    int considered = 16;
    double c_visit = 50;
    double c_scale = 0.1;
    int workers = 1;
    bool profile = false;
};

struct SearchProfile {
    double selection_cpu_seconds = 0;
    double wall_legality_cpu_seconds = 0;
    double topology_cpu_seconds = 0;
    double all_pairs_bfs_cpu_seconds = 0;
    double observation_pack_cpu_seconds = 0;
    double backup_cpu_seconds = 0;
    double callback_seconds = 0;
    std::size_t topology_hits = 0;
    std::size_t topology_misses = 0;
    std::size_t all_pairs_builds = 0;

    void add(const SearchProfile& other);
};

struct RootResult {
    std::array<std::uint64_t, kActions> visits{};
    std::array<float, kActions> policy{};
    ActionMask legal{};
    float value = 0;
    int action = -1;  // Terminal positions have no move.
    bool solved = false;
};

struct SearchReport {
    std::vector<RootResult> roots;
    std::size_t network_rows = 0;
    std::size_t inference_batches = 0;
    std::size_t completed_simulations = 0;
    std::size_t cycle_backups = 0;
    SearchProfile profile;
};

class SearchForest {
public:
    explicit SearchForest(std::span<const Board> roots, std::uint64_t seed = 0,
                          SearchConfig config = {});
    ~SearchForest();

    std::size_t size() const noexcept;
    Board root(std::size_t slot) const;
    // Result actions, visits and policy are all in absolute engine coordinates.
    SearchReport search(const Evaluator& evaluate, int simulations = 64, bool self_play = false);
    // A zero budget skips the slot, including root inference, and returns an empty result.
    SearchReport search(const Evaluator& evaluate, std::span<const int> budgets, bool self_play = false);
    // Keep previously explored children. A missing action leaves that slot alone.
    void advance(std::span<const std::optional<int>> actions);
    void replace(std::size_t slot, Board board);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace quoridor
