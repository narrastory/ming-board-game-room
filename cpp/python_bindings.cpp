#include "search.hpp"

#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cstring>

namespace py = pybind11;
using namespace gomoku;
using namespace py::literals;

namespace {

template <typename T>
using Contiguous = py::array_t<T, py::array::c_style | py::array::forcecast>;

std::vector<int> actions(MoveSet moves) {
    std::vector<int> result;
    result.reserve(moves.size());
    for (int action; (action = moves.pop_first()) >= 0;) result.push_back(action);
    return result;
}

py::dict search(SearchForest& forest, const py::object& evaluator, const py::object& simulations, bool self_play) {
    py::object callback = evaluator;
    if (py::hasattr(evaluator, "predict_live")) callback = evaluator.attr("predict_live");
    if (!PyCallable_Check(callback.ptr())) throw py::type_error("expected a callable evaluator or a model with predict_live");
    auto evaluate = [&](std::span<const std::uint8_t> states, std::span<Evaluation> output) {
        py::gil_scoped_acquire gil;
        const auto batch = static_cast<py::ssize_t>(output.size());
        py::array_t<std::uint8_t> input(std::vector<py::ssize_t>{batch, 2, kSize, kSize});
        // Python callers may retain this array after the callback returns.
        std::memcpy(input.mutable_data(), states.data(), states.size());
        const auto returned = callback(input).cast<py::tuple>();
        if (returned.size() != 2) throw py::value_error("evaluator must return (priors, values)");
        const auto priors = Contiguous<float>::ensure(returned[0]);
        const auto values = Contiguous<float>::ensure(returned[1]);
        if (!priors || !values || priors.ndim() != 2 || priors.shape(0) != batch || priors.shape(1) != kActions ||
            values.ndim() != 1 || values.shape(0) != batch)
            throw py::value_error("expected priors [B, 225] and values [B]");
        for (py::ssize_t i = 0; i < batch; ++i) {
            std::copy_n(priors.data(i), kActions, output[i].policy.begin());
            output[i].value = *values.data(i);
        }
    };

    SearchReport report;
    {
        if (py::isinstance<py::int_>(simulations)) {
            const int budget = simulations.cast<int>();
            py::gil_scoped_release release;
            report = forest.search(evaluate, budget, self_play);
        } else {
            const auto budgets = simulations.cast<std::vector<int>>();
            py::gil_scoped_release release;
            report = forest.search(evaluate, budgets, self_play);
        }
    }
    const auto batch = static_cast<py::ssize_t>(report.roots.size());
    const std::vector<py::ssize_t> shape{batch, kActions};
    py::array_t<std::uint32_t> visits(shape);
    py::array_t<float> sums(shape), policy(shape), values(batch);
    py::array_t<int> selected(batch);
    py::array_t<bool> solved(batch);
    for (py::ssize_t i = 0; i < batch; ++i) {
        const auto& root = report.roots[i];
        std::copy(root.visits.begin(), root.visits.end(), visits.mutable_data(i));
        std::copy(root.value_sums.begin(), root.value_sums.end(), sums.mutable_data(i));
        std::copy(root.policy.begin(), root.policy.end(), policy.mutable_data(i));
        *values.mutable_data(i) = root.value;
        *selected.mutable_data(i) = root.action;
        *solved.mutable_data(i) = root.solved;
    }
    return py::dict("visits"_a = visits, "value_sums"_a = sums, "policy"_a = policy, "values"_a = values,
                    "actions"_a = selected, "solved"_a = solved, "network_rows"_a = report.network_rows,
                    "batches"_a = report.batches, "proof_backups"_a = report.proof_backups,
                    "forced_skips"_a = report.forced_skips, "vcf_wins"_a = report.vcf_wins,
                    "vcf_moves"_a = report.vcf_moves, "expanded_edges"_a = report.expanded_edges);
}

}  // namespace

PYBIND11_MODULE(_native, module) {
    module.doc() = "15x15 freestyle Gomoku and batched policy-value MCTS";
    py::enum_<Color>(module, "Color").value("BLACK", Color::Black).value("WHITE", Color::White);
    py::enum_<Outcome>(module, "Outcome")
        .value("ONGOING", Outcome::Ongoing).value("DRAW", Outcome::Draw)
        .value("BLACK_WIN", Outcome::BlackWin).value("WHITE_WIN", Outcome::WhiteWin);

    py::class_<Board>(module, "Board")
        .def(py::init<>())
        .def_static("from_planes", [](const py::array_t<std::uint8_t, py::array::c_style>& planes, Color to_play) {
            if (planes.ndim() != 3 || planes.shape(0) != 2 || planes.shape(1) != kSize || planes.shape(2) != kSize)
                throw py::value_error("expected uint8 planes [2, 15, 15]");
            return Board::from_planes(std::span<const std::uint8_t, kEncoded>(planes.data(), kEncoded), to_play);
        }, "planes"_a.noconvert(), "to_play"_a)
        .def_property_readonly("to_play", &Board::to_play)
        .def_property_readonly("ply", &Board::ply)
        .def_property_readonly("outcome", &Board::outcome)
        .def("is_terminal", &Board::is_terminal)
        .def("outcome_for", &Board::outcome_for, "color"_a)
        .def("at", &Board::at, "action"_a)
        .def("is_legal", &Board::is_legal, "action"_a)
        .def("play", &Board::play, "action"_a)
        .def("legal_moves", [](const Board& board) { return actions(board.legal_moves()); })
        .def("winning_moves", [](const Board& board, Color color) { return actions(board.winning_moves(color)); }, "color"_a)
        .def("encode", [](const Board& board) {
            py::array_t<std::uint8_t> planes(std::vector<py::ssize_t>{2, kSize, kSize});
            board.encode(planes.mutable_data());
            return planes;
        });

    py::class_<SearchConfig>(module, "SearchConfig")
        .def(py::init<>())
        .def_readwrite("gumbel", &SearchConfig::gumbel)
        .def_readwrite("considered", &SearchConfig::considered)
        .def_readwrite("c_puct", &SearchConfig::c_puct)
        .def_readwrite("c_visit", &SearchConfig::c_visit)
        .def_readwrite("c_scale", &SearchConfig::c_scale)
        .def_readwrite("dirichlet_alpha", &SearchConfig::dirichlet_alpha)
        .def_readwrite("dirichlet_fraction", &SearchConfig::dirichlet_fraction)
        .def_readwrite("solve_tree", &SearchConfig::solve_tree)
        .def_readwrite("skip_forced", &SearchConfig::skip_forced)
        .def_readwrite("local_radius", &SearchConfig::local_radius)
        .def_readwrite("candidate_cap", &SearchConfig::candidate_cap)
        .def_readwrite("global_candidates", &SearchConfig::global_candidates)
        .def_readwrite("prior_coverage", &SearchConfig::prior_coverage)
        .def_readwrite("vcf_depth", &SearchConfig::vcf_depth)
        .def_readwrite("vcf_moves", &SearchConfig::vcf_moves);

    py::class_<SearchForest>(module, "SearchForest")
        .def(py::init<std::size_t, std::size_t, std::uint64_t, SearchConfig>(),
             "games"_a, "workers"_a = 1, "seed"_a = 0, "config"_a = SearchConfig{},
             py::call_guard<py::gil_scoped_release>())
        .def_static("from_boards", [](const std::vector<Board>& boards, std::size_t workers, std::uint64_t seed,
                                      SearchConfig config) {
            py::gil_scoped_release release;
            return std::make_unique<SearchForest>(boards, workers, seed, config);
        }, "boards"_a, "workers"_a = 1, "seed"_a = 0, "config"_a = SearchConfig{})
        .def_static("from_planes", [](const py::array_t<std::uint8_t, py::array::c_style>& planes,
                                      const std::vector<Color>& to_play, std::size_t workers,
                                      std::uint64_t seed, SearchConfig config) {
            if (planes.ndim() != 4 || planes.shape(1) != 2 || planes.shape(2) != kSize || planes.shape(3) != kSize)
                throw py::value_error("expected uint8 planes [B, 2, 15, 15]");
            const std::span<const std::uint8_t> states(planes.data(), static_cast<std::size_t>(planes.size()));
            py::gil_scoped_release release;
            return std::make_unique<SearchForest>(states, to_play, workers, seed, config);
        }, "planes"_a.noconvert(), "to_play"_a, "workers"_a = 1, "seed"_a = 0, "config"_a = SearchConfig{})
        .def("__len__", &SearchForest::size)
        .def("root", &SearchForest::root, "slot"_a)
        .def("search", &search, "evaluator"_a, "simulations"_a, "self_play"_a = false)
        .def("advance", [](SearchForest& forest, const std::vector<std::optional<int>>& moves) { forest.advance(moves); },
             "actions"_a, py::call_guard<py::gil_scoped_release>())
        .def("replace", [](SearchForest& forest, const std::vector<std::size_t>& slots, const std::vector<Board>& boards,
                           std::uint64_t seed) { forest.replace(slots, boards, seed); },
             "slots"_a, "boards"_a, "seed"_a = 0, py::call_guard<py::gil_scoped_release>());
}
