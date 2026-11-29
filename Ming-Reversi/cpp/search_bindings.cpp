#include "search.hpp"

#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>
#include <algorithm>
#include <cstring>

namespace py = pybind11;
using namespace reversi;

namespace {

py::dict run_search(SearchForest& forest, py::function evaluator, int simulations, bool self_play, int opening, int middle) {
    auto evaluate = [&](const std::vector<const Board*>& rows, std::vector<Evaluation>& out) {
        py::gil_scoped_acquire gil;
        const auto size = static_cast<py::ssize_t>(rows.size());
        py::array_t<std::uint8_t> encoded(std::vector<py::ssize_t>{size, kPlanes, 8, 8});
        auto* buffer = encoded.mutable_data();
        for (py::ssize_t i = 0; i < size; ++i) rows[i]->encode(buffer + i * kEncoded);
        py::tuple outputs = evaluator(encoded).cast<py::tuple>();
        if (outputs.size() != 2) throw py::value_error("evaluator must return (priors, values)");
        using Floats = py::array_t<float, py::array::c_style | py::array::forcecast>;
        auto p = Floats::ensure(outputs[0]);
        auto v = Floats::ensure(outputs[1]);
        if (!p || !v || p.ndim() != 2 || p.shape(0) != size || p.shape(1) != 64 ||
            v.ndim() != 1 || v.shape(0) != size)
            throw py::value_error("expected priors [B,64] and values [B]");
        for (py::ssize_t i = 0; i < size; ++i) {
            std::memcpy(out[i].policy.data(), p.data(i), 64 * sizeof(float));
            std::memcpy(&out[i].value, v.data(i), sizeof(float));
        }
    };
    SearchReport report;
    {
        py::gil_scoped_release release;
        report = forest.search(evaluate, simulations, self_play, opening, middle);
    }
    const auto size = static_cast<py::ssize_t>(report.roots.size());
    std::vector<py::ssize_t> shape{size, 64};
    py::array_t<int> visits(shape), actions(size);
    py::array_t<double> sums(shape), values(size);
    py::array_t<float> policy(shape);
    py::array_t<bool> solved(size);
    for (py::ssize_t i = 0; i < size; ++i) {
        const auto& r = report.roots[i];
        std::copy(r.visits.begin(), r.visits.end(), visits.mutable_data(i));
        std::copy(r.value_sums.begin(), r.value_sums.end(), sums.mutable_data(i));
        std::copy(r.policy.begin(), r.policy.end(), policy.mutable_data(i));
        actions.mutable_data()[i] = r.action;
        values.mutable_data()[i] = r.value;
        solved.mutable_data()[i] = r.solved;
    }
    using namespace py::literals;
    return py::dict("visits"_a=visits, "value_sums"_a=sums, "policy"_a=policy, "values"_a=values,
                    "actions"_a=actions, "solved"_a=solved, "network_rows"_a=report.network_rows,
                    "inference_batches"_a=report.batches, "exact_calls"_a=report.exact_calls);
}

}  // namespace

void bind_search(py::module_& m) {
    m.def("solve_endgame", [](Board board) {
        ExactResult r;
        { py::gil_scoped_release release; r = solve_endgame(board); }
        return py::make_tuple(r.value, r.optimal);
    }, py::arg("board"));
    py::class_<SearchParams>(m, "SearchParams")
        .def(py::init<>())
        .def_readwrite("gumbel", &SearchParams::gumbel)
        .def_readwrite("c_puct", &SearchParams::c_puct)
        .def_readwrite("exact_root", &SearchParams::exact_root)
        .def_readwrite("exact_leaf", &SearchParams::exact_leaf)
        .def_readwrite("considered", &SearchParams::considered)
        .def_readwrite("c_visit", &SearchParams::c_visit)
        .def_readwrite("c_scale", &SearchParams::c_scale);
    m.def("considered_visit_sequence", &considered_visit_sequence, py::arg("considered"), py::arg("simulations"));
    m.attr("MAX_EXACT_EMPTIES") = kMaxExactEmpties;
    py::class_<SearchForest>(m, "_SearchForest")
        .def(py::init<const std::vector<Board>&, const std::vector<std::uint64_t>&, int, const SearchParams&>())
        .def("search", &run_search)
        .def("advance", &SearchForest::advance, py::call_guard<py::gil_scoped_release>())
        .def("replace", &SearchForest::replace, py::call_guard<py::gil_scoped_release>());
}
