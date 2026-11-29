#include "search.hpp"

#include <array>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <numeric>
#include <stdexcept>

using namespace gomoku;

void check(bool condition, const char* message) {
    if (!condition) {
        std::cerr << message << '\n';
        std::exit(1);
    }
}

void uniform(std::span<const std::uint8_t> states, std::span<Evaluation> out) {
    check(states.size() == out.size() * kEncoded, "batch layout");
    for (auto& result : out) {
        result.policy.fill(1.0f);
        result.value = 0.0f;
    }
}

Board position(std::initializer_list<int> own, std::initializer_list<int> other) {
    std::array<std::uint8_t, kEncoded> planes{};
    for (int action : own) planes[action] = 1;
    for (int action : other) planes[kActions + action] = 1;
    return Board::from_planes(planes, Color::Black);
}

int main() {
    const std::array boards{position({106, 107, 108, 109}, {105}), position({105}, {106, 107, 108, 109}),
                            position({}, {106, 107, 108, 109}), Board{}};
    SearchForest tactics(boards, 4);
    auto report = tactics.search(uniform, 4);
    check(report.roots[0].solved && report.roots[0].action == 110 &&
              report.roots[0].value == 1, "immediate winning move solved");
    check(report.roots[1].action == 110 && report.roots[1].policy[110] == 1, "unique block before candidate cutoff");
    check(report.roots[2].solved && report.roots[2].value == -1 &&
              boards[2].is_legal(report.roots[2].action), "two distinct threats are a forced loss");
    check(report.network_rows > report.batches, "live leaves evaluated in batches");

    SearchConfig puct;
    puct.gumbel = false;
    SearchForest tree(1, 1, 0, puct);
    auto opponent_score = [](auto states, auto predictions) {
        uniform(states, predictions);
        for (auto& row : predictions) {
            row.policy.fill(0);
            row.policy[112] = 1;
            row.policy[113] = 0.01f;
            row.value = 0.75f;
        }
    };
    report = tree.search(opponent_score, 1);
    check(report.roots[0].action == 112 && report.roots[0].visits[112] == 1, "one PUCT simulation");
    check(std::abs(report.roots[0].value_sums[112] + 0.75) < 1e-6, "value changes sign across a move");
    const std::array<std::optional<int>, 1> move{112};
    tree.advance(move);
    report = tree.search(uniform, 2);
    check(report.network_rows == 2 && report.roots[0].policy[112] == 0, "advance preserves expanded child");
    check(tree.root(0).at(112) == Color::Black, "root board advanced");

    SearchForest serial(8, 1, 123);
    SearchForest parallel(8, 4, 123);
    const auto lhs = serial.search(uniform, 18, true);
    const auto rhs = parallel.search(uniform, 18, true);
    for (int i = 0; i < 8; ++i) {
        const auto& result = rhs.roots[i];
        check(lhs.roots[i].visits == result.visits && lhs.roots[i].action == result.action,
              "fixed seed independent of worker count");
        check(std::accumulate(result.visits.begin(), result.visits.end(), 0) == 18,
              "Gumbel visits consume budget");
        check(std::abs(std::accumulate(result.policy.begin(), result.policy.end(), 0.0) - 1.0) < 1e-6,
              "improved-policy target normalizes");
    }

    SearchForest retry(1, 1);
    bool rejected = false;
    try {
        retry.search([](auto, auto) {}, 2);
    } catch (const std::invalid_argument&) {
        rejected = true;
    }
    check(rejected && retry.search(uniform, 2).roots[0].action >= 0, "invalid evaluator result permits retry");

    const Board open_three = position({111, 112, 113}, {0, 32, 85});
    auto prefer = [](int action) {
        return [action](auto states, auto predictions) {
            uniform(states, predictions);
            for (auto& row : predictions) {
                row.policy.fill(1e-6f);
                row.policy[action] = 1.0f;
            }
        };
    };
    SearchConfig experiment;
    experiment.considered = 1;
    SearchForest original(std::span(&open_three, 1), 1, 0, experiment);
    const auto repeated = original.search(prefer(114), 128);
    check(!repeated.roots[0].solved && repeated.roots[0].visits[114] == 128, "baseline tactical probe");
    experiment.solve_tree = true;
    SearchForest proof(std::span(&open_three, 1), 1, 0, experiment);
    const auto cutoff = proof.search(prefer(114), 128);
    check(cutoff.roots[0].solved && cutoff.roots[0].action == 114 &&
              cutoff.roots[0].value == 1 && cutoff.roots[0].visits[114] == 1 &&
              cutoff.roots[0].policy[114] == 1, "proof propagates and retains the winning move");
    check(cutoff.proof_backups == 1, "proof propagation counted");

    experiment.skip_forced = true;
    SearchForest forced(std::span(&boards[1], 1), 1, 0, experiment);
    const auto chain = forced.search(uniform, 1);
    check(chain.roots[0].action == 110 && chain.roots[0].policy[110] == 1 &&
              chain.network_rows == 1 && chain.forced_skips == 1, "mandatory response skips network");

    experiment.vcf_depth = 1;
    experiment.vcf_moves = 225;
    SearchForest vcf(std::span(&open_three, 1), 1, 0, experiment);
    const auto win = vcf.search(uniform, 10);
    check(win.roots[0].solved && win.roots[0].value == 1 &&
          (win.roots[0].action == 110 || win.roots[0].action == 114) &&
          win.network_rows == 0 && win.vcf_wins == 1, "VCF proves an open four");

    experiment.local_radius = 3;
    experiment.candidate_cap = 1;
    const Board danger = position({0, 32, 85}, {111, 112, 113});
    SearchForest partial(std::span(&danger, 1), 1, 0, experiment);
    const auto filtered = partial.search(prefer(1), 8);
    check(filtered.roots[0].action == 1 && filtered.roots[0].value == -1 &&
             !filtered.roots[0].solved && filtered.vcf_wins == 1, "partial tree cannot establish a loss");
    experiment.candidate_cap = 2;
    experiment.global_candidates = 1;
    experiment.vcf_depth = 0;
    SearchForest reserve(std::span(&open_three, 1), 1, 0, experiment);
    const auto rescues = reserve.search(prefer(224), 1);
    check(rescues.roots[0].action == 224 && rescues.roots[0].policy[224] > 0,
          "reserve admits a high-prior move outside the neighborhood");

    const std::array<int, 2> budgets{2, 5};
    SearchForest individually_budgeted(2, 2);
    const auto budgeted = individually_budgeted.search(uniform, budgets);
    for (int i = 0; i < 2; ++i)
        check(std::accumulate(budgeted.roots[i].visits.begin(), budgeted.roots[i].visits.end(), 0) == budgets[i],
              "each tree honors its own simulation budget");

    SearchForest masked(2, 2);
    const std::array<int, 2> active_second{0, 2};
    const auto selected = masked.search(uniform, active_second);
    check(selected.roots[0].action == -1 && selected.network_rows == 3,
          "masked slot must not run inference or return a move");
    const std::array<int, 2> active_first{1, 0};
    const auto swapped = masked.search(uniform, active_first);
    check(swapped.network_rows == 2 && swapped.roots[1].action == -1 &&
          std::accumulate(swapped.roots[0].visits.begin(), swapped.roots[0].visits.end(), 0) == 1,
          "previously masked slots remain searchable");
    std::cout << "search tests passed\n";
}
