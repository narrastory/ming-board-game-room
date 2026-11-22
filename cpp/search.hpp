#pragma once

#include "board.hpp"

#include <array>
#include <functional>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <iosfwd>
#include <vector>

namespace reversi {

inline constexpr int kMaxExactEmpties = 20;

struct ExactResult {
    int value;
    Bits optimal;
};
// Value-only search for an internal leaf already inside the exact-solve horizon.
int endgame_value(const Board& board);
ExactResult solve_endgame(const Board& board);

struct Evaluation {
    std::array<float, 64> policy;
    float value;
};

struct SearchParams {
    bool gumbel = true;          // false: v0.1 PUCT with Dirichlet root noise
    double c_puct = 1.5;         // PUCT only
    int exact_root = 14;         // roots with at most this many empties are solved exactly
    int exact_leaf = 10;         // tree leaves with at most this many empties are solved exactly
    int considered = 16;         // Gumbel: actions sampled at the root (m)
    double c_visit = 50.;        // Gumbel: sigma(q) = (c_visit + max N) * c_scale * q
    double c_scale = 0.1;
};

struct RootResult {
    std::array<int, 64> visits{};
    std::array<double, 64> value_sums{};
    std::array<float, 64> policy{};   // training target: improved policy (Gumbel) or visit shares (PUCT)
    double value = 0;
    int action = -1;
    bool solved = false;
};

class SearchTree {
public:
    SearchTree(Board board, std::uint64_t seed) : nodes_{{board}}, rng_(seed) {}
    const Board& root() const { return nodes_.front().board; }
    void begin_search(int& budget, const SearchParams& params);
    const Board* select(int& remaining, const SearchParams& params, bool self_play);
    void expand(const Evaluation& eval, int& remaining);
    RootResult result(const SearchParams& params, bool self_play);
    void advance(int action);
    int solves = 0;

private:
    struct Edge {
        int action, child = -1, visits = 0;
        float prior = 0;
        double sum = 0;
    };
    struct Node {
        Board board;
        int begin = 0, count = 0, visits = 0;
        std::optional<int> exact;
        float value = 0;  // network value from this node's side to move
    };
    struct Step { int node, edge; };
    std::vector<Node> nodes_;
    std::vector<Edge> edges_;
    std::vector<Step> path_;
    int leaf_ = 0;
    std::mt19937_64 rng_;
    std::array<float, 64> root_priors_{};
    bool noise_ready_ = false;
    std::optional<ExactResult> exact_root_;
    // Per-search Gumbel state; rebuilt by begin_search, never persisted between searches.
    int budget_ = 0;
    bool gumbel_ready_ = false;
    std::array<double, 64> gumbel_{};
    std::array<int, 64> search_visits_{};
    std::vector<int> schedule_;

    void backup(double value);
    void make_root_noise();
    void init_gumbel(const SearchParams& params, bool self_play);
    void improved_logits(int index, const SearchParams& params, double* out) const;
    int gumbel_root_edge(int remaining, const SearchParams& params) const;
    int gumbel_inner_edge(int index, const SearchParams& params) const;
    int puct_edge(int index, double c_puct, bool noise) const;
    int copy_branch(int index, std::vector<Node>& nodes, std::vector<Edge>& edges) const;
};

// Target visit count of the action chosen at each simulation of sequential halving.
std::vector<int> considered_visit_sequence(int considered, int simulations);

struct SearchReport {
    std::vector<RootResult> roots;
    std::size_t network_rows = 0, batches = 0, exact_calls = 0;
};

using Evaluate = std::function<void(const std::vector<const Board*>&, std::vector<Evaluation>&)>;

class SearchForest {
public:
    SearchForest(const std::vector<Board>& boards, const std::vector<std::uint64_t>& seeds,
                 int workers, const SearchParams& params);
    SearchReport search(const Evaluate& evaluate, int simulations, bool self_play, int opening, int middle);
    void advance(const std::vector<std::optional<int>>& actions);
    void replace(const std::vector<int>& slots, const std::vector<Board>& boards,
                 const std::vector<std::uint64_t>& seeds);

private:
    std::vector<SearchTree> trees_;
    int workers_;
    SearchParams params_;
    std::mutex busy_;
};

}  // namespace reversi
