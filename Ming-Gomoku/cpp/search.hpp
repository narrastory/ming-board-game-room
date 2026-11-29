#pragma once

#include "board.hpp"

#include <cstddef>
#include <functional>
#include <memory>
#include <vector>

namespace gomoku {

struct Evaluation {
    std::array<float, kActions> policy{};
    float value = 0;  // P(win) - P(loss), from the leaf's side to move
};

// One contiguous [batch,2,15,15] array. Fill one output per input position.
using Evaluate = std::function<void(std::span<const std::uint8_t>, std::span<Evaluation>)>;

struct SearchConfig {
    bool gumbel = true;
    int considered = 16;
    double c_puct = 1.5;
    double c_visit = 50.0;
    double c_scale = 0.1;
    double dirichlet_alpha = 0.15;
    double dirichlet_fraction = 0.25;

    // Optional tactical proofs and selective expansion. All defaults preserve the original search.
    bool solve_tree = false;
    bool skip_forced = false;
    int local_radius = 0;
    int candidate_cap = 0;
    int global_candidates = 0;
    double prior_coverage = 0.0;
    int vcf_depth = 0;
    int vcf_moves = 96;
};

struct RootResult {
    std::array<std::uint32_t, kActions> visits{};
    std::array<float, kActions> value_sums{};
    std::array<float, kActions> policy{};  // Improved policy (Gumbel) or visit shares (PUCT)
    float value = 0;
    int action = -1;   // -1 at a terminal root
    bool solved = false;
};

struct SearchReport {
    std::vector<RootResult> roots;
    std::size_t network_rows = 0;
    std::size_t batches = 0;
    std::size_t proof_backups = 0;
    std::size_t forced_skips = 0;
    std::size_t vcf_wins = 0;
    std::size_t vcf_moves = 0;
    std::size_t expanded_edges = 0;
};

class SearchForest {
public:
    // Construct one independent tree per game. The worker team persists between searches.
    explicit SearchForest(std::size_t games, std::size_t workers = 1, std::uint64_t seed = 0,
                          SearchConfig config = {});
    explicit SearchForest(std::span<const Board> boards, std::size_t workers = 1, std::uint64_t seed = 0,
                          SearchConfig config = {});
    // Decode model-format snapshots in parallel while creating the trees.
    SearchForest(std::span<const std::uint8_t> planes, std::span<const Color> to_play,
                 std::size_t workers = 1, std::uint64_t seed = 0, SearchConfig config = {});
    ~SearchForest();

    std::size_t size() const noexcept;
    Board root(std::size_t slot) const;
    // Budget counts descents from each root. Root evaluation is batched and has no simulation charge.
    SearchReport search(const Evaluate& evaluate, int simulations, bool self_play = false);
    // A zero budget leaves that tree untouched and returns an empty root result for it.
    SearchReport search(const Evaluate& evaluate, std::span<const int> simulations, bool self_play = false);
    // Keep the subtree below each selected move. nullopt leaves that slot alone.
    void advance(std::span<const std::optional<int>> actions);
    void replace(std::span<const std::size_t> slots, std::span<const Board> boards, std::uint64_t seed = 0);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace gomoku
