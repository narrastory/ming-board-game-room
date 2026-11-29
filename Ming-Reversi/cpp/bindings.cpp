#include "board.hpp"

#include <pybind11/native_enum.h>
#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cstring>

namespace py = pybind11;
using namespace reversi;

namespace {

Color checked_color(int value) {
    if (value == 1) return Color::Black;
    if (value == -1) return Color::White;
    throw py::value_error("color must be BLACK (+1) or WHITE (-1)");
}

}  // namespace

void bind_search(py::module_& m);

PYBIND11_MODULE(_native, m) {
    py::native_enum<Color>(m, "Color", "enum.IntEnum")
        .value("BLACK", Color::Black).value("WHITE", Color::White).finalize();
    py::native_enum<TurnEvent>(m, "TurnEvent", "enum.IntEnum")
        .value("NEXT_PLAYER", TurnEvent::NextPlayer)
        .value("FORCED_PASS", TurnEvent::ForcedPass)
        .value("GAME_OVER", TurnEvent::GameOver).finalize();
    py::class_<MoveResult>(m, "MoveResult")
        .def_readonly("flipped_bits", &MoveResult::flipped_bits)
        .def_readonly("event", &MoveResult::event);

    py::class_<Board>(m, "Board")
        .def(py::init<>())
        .def_readonly("black_bits", &Board::black)
        .def_readonly("white_bits", &Board::white)
        .def_readonly("to_play", &Board::to_play)
        .def("reset", [](Board& b) { b = Board{}; })
        .def("snapshot", [](const Board& b) { return py::make_tuple(b.black, b.white, b.to_play); })
        .def_static("from_snapshot", [](Bits black, Bits white, int turn) {
            return Board::from_snapshot(black, white, checked_color(turn));
        }, py::arg("black_bits"), py::arg("white_bits"), py::arg("to_play"))
        .def("legal_moves", [](const Board& b) { return b.legal; })
        .def("opponent_legal_moves", &Board::opponent_legal)
        .def("is_legal", &Board::is_legal, py::arg("action"))
        .def("is_terminal", [](const Board& b) { return !b.legal; })
        .def("play", &Board::play, py::arg("action"))
        .def("after", [](Board b, std::int64_t action) { b.play(action); return b; }, py::arg("action"))
        .def("counts", &Board::counts)
        .def("outcome_for", [](const Board& b, int color) {
            return b.outcome_for(checked_color(color));
        }, py::arg("color"))
        .def("to_grid", [](const Board& b) {
            py::array_t<std::int8_t> out({8, 8});
            auto* cells = out.mutable_data();
            for (int i = 0; i < 64; ++i) {
                cells[i] = static_cast<int>((b.black >> i) & 1) - static_cast<int>((b.white >> i) & 1);
            }
            return out;
        })
        .def("encode", [](const Board& b) {
            py::array_t<std::uint8_t> out({kPlanes, 8, 8});
            b.encode(out.mutable_data());
            return out;
        });

    bind_search(m);
}
