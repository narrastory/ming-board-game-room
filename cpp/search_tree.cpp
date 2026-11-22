#include "search.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <limits>

namespace reversi {
namespace {

int empties(const Board& b) { return std::popcount(~(b.black | b.white)); }

}  // namespace

// Sequential halving as in mctx: each phase visits every surviving action equally, then
// keeps the better half (never fewer than two). Entry k is the per-search visit count an
// action must have to be eligible at simulation k.
std::vector<int> considered_visit_sequence(int considered, int simulations) {
    std::vector<int> sequence;
    sequence.reserve(simulations);
    if (considered <= 1) {
        for (int k = 0; k < simulations; ++k) sequence.push_back(k);
        return sequence;
    }
    const int log2max = static_cast<int>(std::ceil(std::log2(considered)));
    std::vector<int> visits(considered, 0);
    int alive = considered;
    while (static_cast<int>(sequence.size()) < simulations) {
        const int extra = std::max(1, simulations / (log2max * alive));
        for (int e = 0; e < extra; ++e) {
            sequence.insert(sequence.end(), visits.begin(), visits.begin() + alive);
            for (int i = 0; i < alive; ++i) ++visits[i];
        }
        alive = std::max(2, alive / 2);
    }
    sequence.resize(simulations);
    return sequence;
}

void SearchTree::make_root_noise() {
    const Node& n = nodes_.front();
    std::gamma_distribution<double> gamma(0.3);
    double total = 0;
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        auto& p = root_priors_[edges_[i].action];
        p = gamma(rng_);
        total += p;
    }
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        const Edge& e = edges_[i];
        auto& p = root_priors_[e.action];
        p = 0.75 * e.prior + 0.25 * (total > 0 ? p / total : 1.0 / n.count);
    }
    noise_ready_ = true;
}

void SearchTree::begin_search(int& budget, const SearchParams& params) {
    // A single legal move needs no comparison; one simulation keeps the subtree warm.
    if (params.gumbel && std::popcount(root().legal) == 1) budget = std::min(budget, 1);
    budget_ = budget;
    gumbel_ready_ = false;
    search_visits_.fill(0);
    schedule_.clear();
}

void SearchTree::init_gumbel(const SearchParams& params, bool self_play) {
    const Node& n = nodes_.front();
    gumbel_.fill(0);
    if (self_play) {
        std::extreme_value_distribution<double> gumbel(0., 1.);
        for (int i = n.begin; i < n.begin + n.count; ++i) gumbel_[edges_[i].action] = gumbel(rng_);
    }
    schedule_ = considered_visit_sequence(std::min(params.considered, n.count), budget_);
    gumbel_ready_ = true;
}

void SearchTree::backup(double value) {
    const Color perspective = nodes_[leaf_].board.to_play;
    if (!path_.empty()) ++search_visits_[edges_[path_.front().edge].action];
    for (auto [parent, index] : path_) {
        Node& node = nodes_[parent];
        Edge& edge = edges_[index];
        ++node.visits;
        ++edge.visits;
        edge.sum += node.board.to_play == perspective ? value : -value;
    }
}

// log prior + sigma(completed q). Unvisited actions take the mixed value v_mix, all
// completed values are min-max rescaled to [0,1] (Danihelka et al. 2022, appendix D).
void SearchTree::improved_logits(int index, const SearchParams& params, double* out) const {
    const Node& n = nodes_[index];
    int total = 0, most = 0;
    double visited_prior = 0, weighted_q = 0;
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        const Edge& e = edges_[i];
        if (!e.visits) continue;
        const double p = std::max<double>(e.prior, 1e-12);
        total += e.visits;
        most = std::max(most, e.visits);
        visited_prior += p;
        weighted_q += p * e.sum / e.visits;
    }
    const double mixed = total ? (n.value + total * weighted_q / visited_prior) / (1 + total) : n.value;
    double lo = std::numeric_limits<double>::infinity(), hi = -lo;
    for (int j = 0; j < n.count; ++j) {
        const Edge& e = edges_[n.begin + j];
        out[j] = e.visits ? e.sum / e.visits : mixed;
        lo = std::min(lo, out[j]);
        hi = std::max(hi, out[j]);
    }
    const double scale = (params.c_visit + most) * params.c_scale / std::max(hi - lo, 1e-8);
    for (int j = 0; j < n.count; ++j)
        out[j] = std::log(std::max<double>(edges_[n.begin + j].prior, 1e-12)) + scale * (out[j] - lo);
}

int SearchTree::gumbel_root_edge(int remaining, const SearchParams& params) const {
    const Node& n = nodes_.front();
    std::array<double, 64> logits;
    improved_logits(0, params, logits.data());
    const int k = std::clamp(budget_ - remaining, 0, static_cast<int>(schedule_.size()) - 1);
    const int target = schedule_[k];
    int chosen = -1, fallback = n.begin;
    double best = -std::numeric_limits<double>::infinity(), any = best;
    for (int j = 0; j < n.count; ++j) {
        const int a = edges_[n.begin + j].action;
        const double score = gumbel_[a] + logits[j];
        if (score > any) { any = score; fallback = n.begin + j; }
        if (search_visits_[a] == target && score > best) { best = score; chosen = n.begin + j; }
    }
    return chosen >= 0 ? chosen : fallback;
}

// Deterministic non-root selection: match visit shares to the improved policy.
int SearchTree::gumbel_inner_edge(int index, const SearchParams& params) const {
    const Node& n = nodes_[index];
    std::array<double, 64> logits;
    improved_logits(index, params, logits.data());
    const double top = *std::max_element(logits.begin(), logits.begin() + n.count);
    double total = 0;
    for (int j = 0; j < n.count; ++j) total += logits[j] = std::exp(logits[j] - top);
    int chosen = n.begin;
    double best = -std::numeric_limits<double>::infinity();
    for (int j = 0; j < n.count; ++j) {
        const double score = logits[j] / total - edges_[n.begin + j].visits / (1. + n.visits);
        if (score > best) { best = score; chosen = n.begin + j; }
    }
    return chosen;
}

int SearchTree::puct_edge(int index, double c_puct, bool noise) const {
    const Node& n = nodes_[index];
    const double scale = c_puct * std::sqrt(1.0 + n.visits);
    double best = -std::numeric_limits<double>::infinity();
    int chosen = n.begin;
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        const Edge& e = edges_[i];
        const double prior = noise ? root_priors_[e.action] : e.prior;
        const double q = e.visits ? e.sum / e.visits : 0.0;
        const double score = q + scale * prior / (1.0 + e.visits);
        if (score > best) { best = score; chosen = i; }
    }
    return chosen;
}

const Board* SearchTree::select(int& remaining, const SearchParams& params, bool self_play) {
    if (!remaining) return nullptr;
    if (!root().legal || empties(root()) <= params.exact_root) {
        if (!exact_root_) {
            exact_root_ = solve_endgame(root());
            ++solves;
        }
        remaining = 0;
        return nullptr;
    }
    const bool noise = !params.gumbel && self_play && std::popcount(root().black | root().white) < 14;
    while (remaining > 0) {
        path_.clear();
        leaf_ = 0;
        while (nodes_[leaf_].count) {
            int chosen;
            if (params.gumbel) {
                if (leaf_) {
                    chosen = gumbel_inner_edge(leaf_, params);
                } else {
                    if (!gumbel_ready_) init_gumbel(params, self_play);
                    chosen = gumbel_root_edge(remaining, params);
                }
            } else {
                if (noise && !leaf_ && !noise_ready_) make_root_noise();
                chosen = puct_edge(leaf_, params.c_puct, noise && !leaf_);
            }
            path_.push_back({leaf_, chosen});
            if (edges_[chosen].child < 0) {
                Board child = nodes_[leaf_].board;
                child.play(edges_[chosen].action);
                edges_[chosen].child = static_cast<int>(nodes_.size());
                nodes_.push_back({child});
            }
            leaf_ = edges_[chosen].child;
        }
        Node& leaf = nodes_[leaf_];
        if (!leaf.exact) {
            if (leaf.board.legal && empties(leaf.board) > params.exact_leaf) return &leaf.board;
            leaf.exact = endgame_value(leaf.board);
            ++solves;
        }
        backup(*leaf.exact);
        --remaining;
    }
    return nullptr;
}

void SearchTree::expand(const Evaluation& eval, int& remaining) {
    Node& leaf = nodes_[leaf_];
    leaf.begin = static_cast<int>(edges_.size());
    leaf.value = eval.value;
    double total = 0;
    for (Bits moves = leaf.board.legal; moves; moves &= moves - 1) {
        int a = std::countr_zero(moves);
        total += eval.policy[a];
    }
    for (Bits moves = leaf.board.legal; moves; moves &= moves - 1) {
        int a = std::countr_zero(moves);
        edges_.push_back({a, -1, 0, static_cast<float>(eval.policy[a] / total)});
        ++leaf.count;
    }
    if (!path_.empty()) {
        backup(eval.value);
        --remaining;
    }
}

RootResult SearchTree::result(const SearchParams& params, bool self_play) {
    RootResult r;
    const Node& n = nodes_.front();
    if (exact_root_) {
        r.solved = true;
        r.value = exact_root_->value;
        const Bits optimal = exact_root_->optimal;
        for (Bits moves = optimal; moves; moves &= moves - 1)
            r.policy[std::countr_zero(moves)] = 1.f / std::popcount(optimal);
        if (optimal) {
            int pick = 0;
            if (self_play) pick = std::uniform_int_distribution<int>(0, std::popcount(optimal) - 1)(rng_);
            Bits moves = optimal;
            for (; pick; --pick) moves &= moves - 1;
            r.action = std::countr_zero(moves);
        }
        return r;
    }
    double sum = 0;
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        const Edge& e = edges_[i];
        r.visits[e.action] = e.visits;
        r.value_sums[e.action] = e.sum;
        sum += e.sum;
    }
    r.value = n.visits ? sum / n.visits : n.value;
    if (!n.count) return r;
    if (params.gumbel) {
        std::array<double, 64> logits;
        improved_logits(0, params, logits.data());
        const double top = *std::max_element(logits.begin(), logits.begin() + n.count);
        double total = 0;
        for (int j = 0; j < n.count; ++j) total += std::exp(logits[j] - top);
        int most = 0;
        for (int j = 0; j < n.count; ++j) {
            const int a = edges_[n.begin + j].action;
            r.policy[a] = static_cast<float>(std::exp(logits[j] - top) / total);
            most = std::max(most, search_visits_[a]);
        }
        // The survivor of sequential halving: most visited this search, best Gumbel score.
        double best = -std::numeric_limits<double>::infinity();
        for (int j = 0; j < n.count; ++j) {
            const int a = edges_[n.begin + j].action;
            const double score = gumbel_[a] + logits[j];
            if (search_visits_[a] == most && score > best) { best = score; r.action = a; }
        }
        return r;
    }
    for (int i = n.begin; i < n.begin + n.count; ++i) {
        const Edge& e = edges_[i];
        r.policy[e.action] = static_cast<float>(double(e.visits) / n.visits);
    }
    const int occupied = std::popcount(n.board.black | n.board.white);
    if (self_play && occupied < 24) {
        std::array<double, 64> weights{};
        for (int i = 0; i < 64; ++i) {
            double p = r.policy[i];
            weights[i] = occupied < 14 ? p : p * p;
        }
        r.action = std::discrete_distribution<int>(weights.begin(), weights.end())(rng_);
    } else {
        r.action = std::max_element(r.policy.begin(), r.policy.end()) - r.policy.begin();
    }
    return r;
}

int SearchTree::copy_branch(int index, std::vector<Node>& nodes, std::vector<Edge>& edges) const {
    const Node& original = nodes_[index];
    const int id = static_cast<int>(nodes.size());
    const int begin = static_cast<int>(edges.size());
    nodes.push_back(original);
    nodes[id].begin = begin;
    edges.insert(edges.end(), edges_.begin() + original.begin,
                 edges_.begin() + original.begin + original.count);
    for (int j = 0; j < original.count; ++j) {
        int child = edges[begin + j].child;
        if (child >= 0) {
            int next = copy_branch(child, nodes, edges);
            edges[begin + j].child = next;
        }
    }
    return id;
}

void SearchTree::advance(int action) {
    const Node& r = nodes_.front();
    int child = -1;
    for (int i = r.begin; i < r.begin + r.count; ++i)
        if (edges_[i].action == action) child = edges_[i].child;
    std::vector<Node> nodes;
    std::vector<Edge> edges;
    if (child >= 0) {
        copy_branch(child, nodes, edges);
    } else {
        Board next = r.board;
        next.play(action);
        nodes.push_back({next});
    }
    nodes_.swap(nodes);
    edges_.swap(edges);
    path_.clear();
    noise_ready_ = false;
    gumbel_ready_ = false;
    exact_root_.reset();
}

}  // namespace reversi
