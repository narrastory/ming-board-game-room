#include "search.hpp"

#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cstring>
#include <mutex>
#include <stdexcept>

namespace py = pybind11;
using namespace quoridor;

namespace {

template<class T>
py::array writable_array(const py::handle& value, std::initializer_list<py::ssize_t> shape) {
    if (!py::isinstance<py::array>(value))
        throw std::invalid_argument("observation buffers must be NumPy arrays");
    auto array = py::reinterpret_borrow<py::array>(value);
    if (!array.dtype().is(py::dtype::of<T>()) || !array.writeable() ||
        !(array.flags() & py::array::c_style) ||
        array.ndim() != static_cast<py::ssize_t>(shape.size()) ||
        !std::equal(shape.begin(), shape.end(), array.shape()))
        throw std::invalid_argument("observation buffers must have matching shapes and dtypes and be writable and C-contiguous");
    return array;
}

py::tuple arrays(std::span<const Observation> observations, const py::object& buffers = py::none()) {
    const auto batch = static_cast<py::ssize_t>(observations.size());
    auto inputs = buffers.is_none() ? py::make_tuple(
        py::array_t<float>(std::vector<py::ssize_t>{batch, kPlanes, kSide, kSide}),
        py::array_t<float>(std::vector<py::ssize_t>{batch, kScalars}),
        py::array_t<std::uint8_t>(std::vector<py::ssize_t>{batch, kSquares, kSquares}))
        : py::cast<py::tuple>(buffers(batch));
    if (inputs.size() != 3) throw std::invalid_argument("provide three observation buffers");
    auto planes = writable_array<float>(inputs[0], {batch, kPlanes, kSide, kSide});
    auto scalars = writable_array<float>(inputs[1], {batch, kScalars});
    auto distances = writable_array<std::uint8_t>(inputs[2], {batch, kSquares, kSquares});
    auto* plane_data = static_cast<char*>(planes.mutable_data());
    auto* scalar_data = static_cast<char*>(scalars.mutable_data());
    auto* distance_data = static_cast<char*>(distances.mutable_data());
    for (py::ssize_t i = 0; i < batch; ++i) {
        const auto& observation = observations[i];
        std::memcpy(plane_data, observation.planes.data(), sizeof(observation.planes));
        std::memcpy(scalar_data, observation.scalars.data(), sizeof(observation.scalars));
        std::memcpy(distance_data, observation.distances.data(), sizeof(observation.distances));
        plane_data += sizeof(observation.planes);
        scalar_data += sizeof(observation.scalars);
        distance_data += sizeof(observation.distances);
    }
    return inputs;
}

void evaluate_python(const py::function& evaluator, std::span<const Observation> observations,
                     std::span<Evaluation> outputs, const py::object* buffers = nullptr) {
    py::gil_scoped_acquire acquire;
    auto inputs = buffers ? arrays(observations, *buffers) : arrays(observations);
    auto result = evaluator(inputs[0], inputs[1], inputs[2]);
    if (!py::isinstance<py::tuple>(result) || py::len(result) != 2)
        throw std::invalid_argument("evaluator must return (canonical logits, values)");
    const auto result_tuple = py::cast<py::tuple>(result);
    using FloatArray = py::array_t<float, py::array::c_style | py::array::forcecast>;
    auto logits = FloatArray::ensure(result_tuple[0]);
    auto values = FloatArray::ensure(result_tuple[1]);
    const auto batch = static_cast<py::ssize_t>(outputs.size());
    if (!logits || logits.ndim() != 2 || logits.shape(0) != batch || logits.shape(1) != kActions ||
        !values || values.ndim() != 1 || values.shape(0) != batch)
        throw std::invalid_argument("evaluator must return shapes [B, 209] and [B]");
    for (py::ssize_t i = 0; i < batch; ++i) {
        std::memcpy(outputs[i].logits.data(), logits.data(i), sizeof(outputs[i].logits));
        outputs[i].value = *values.data(i);
    }
}

template<class T>
using PackedArray = py::array_t<T, py::array::c_style | py::array::forcecast>;

class ObservationEncoder {
public:
    py::tuple encode(const PackedArray<std::uint64_t>& snapshots,
                     const PackedArray<std::uint8_t>& mirrored) {
        if (snapshots.ndim() != 2 || snapshots.shape(1) != 7 ||
            mirrored.ndim() != 1 || mirrored.shape(0) != snapshots.shape(0))
            throw std::invalid_argument("expected snapshots [B,7] and mirror flags [B]");
        const auto count = snapshots.shape(0);
        const auto* data = snapshots.data();
        const auto* flags = mirrored.data();
        std::vector<Observation> batch;
        batch.reserve(count);
        {
            py::gil_scoped_release release;
            std::lock_guard lock(mutex_);
            for (py::ssize_t i = 0; i < count; ++i) {
                const auto* row = data + 7 * i;
                if (row[0] >= kSquares || row[1] >= kSquares || row[4] > 10 ||
                    row[5] > 10 || row[6] > 1 || flags[i] > 1)
                    throw std::invalid_argument("invalid replay snapshot");
                auto board = Board::from_position(static_cast<int>(row[0]), static_cast<int>(row[1]),
                    {row[2], row[3]}, static_cast<int>(row[4]), static_cast<int>(row[5]),
                    static_cast<Player>(row[6]));
                if (flags[i]) board = board.mirrored();
                batch.push_back(cache_.get(board.walls()).observe(board));
            }
        }
        return arrays(batch);
    }

private:
    TopologyCache cache_;
    std::mutex mutex_;
};

}  // namespace

PYBIND11_MODULE(_native, module) {
    module.attr("NUM_ACTIONS") = kActions;
    py::enum_<Player>(module, "Player")
        .value("NORTH", Player::North)
        .value("SOUTH", Player::South);

    py::class_<Board>(module, "Board")
        .def(py::init<>())
        .def_static("from_position", [](int north, int south, std::uint64_t horizontal,
                                       std::uint64_t vertical, int north_walls,
                                       int south_walls, Player to_move) {
            return Board::from_position(north, south, {horizontal, vertical}, north_walls, south_walls, to_move);
        }, py::arg("north"), py::arg("south"), py::arg("horizontal"), py::arg("vertical"),
           py::arg("north_walls"), py::arg("south_walls"), py::arg("to_move"))
        .def("pawn", &Board::pawn)
        .def("walls_left", &Board::walls_left)
        .def("snapshot", [](const Board& board) {
            const auto walls = board.walls();
            return std::array<std::uint64_t, 7>{
                static_cast<std::uint64_t>(board.pawn(Player::North)),
                static_cast<std::uint64_t>(board.pawn(Player::South)),
                walls.horizontal, walls.vertical,
                static_cast<std::uint64_t>(board.walls_left(Player::North)),
                static_cast<std::uint64_t>(board.walls_left(Player::South)),
                static_cast<std::uint64_t>(board.to_move())};
        })
        .def_property_readonly("horizontal_walls", [](const Board& board) { return board.walls().horizontal; })
        .def_property_readonly("vertical_walls", [](const Board& board) { return board.walls().vertical; })
        .def_property_readonly("to_move", &Board::to_move)
        .def_property_readonly("winner", &Board::winner)
        .def("pawn_moves", &Board::pawn_moves)
        .def("legal_actions", &Board::legal_actions)
        .def("is_legal", &Board::is_legal)
        .def("play", &Board::play)
        .def("observe", [](const Board& board) {
            const auto observation = board.observe();
            return arrays(std::span(&observation, 1));
        })
        .def("mirrored", &Board::mirrored)
        .def("canonical_action", &Board::canonical_action)
        .def_static("mirror_action", &Board::mirror_action);

    py::class_<SearchConfig>(module, "SearchConfig")
        .def(py::init<>())
        .def_readwrite("considered", &SearchConfig::considered)
        .def_readwrite("c_visit", &SearchConfig::c_visit)
        .def_readwrite("c_scale", &SearchConfig::c_scale)
        .def_readwrite("workers", &SearchConfig::workers)
        .def_readwrite("profile", &SearchConfig::profile);

    py::class_<RootResult>(module, "RootResult")
        .def_readonly("visits", &RootResult::visits)
        .def_readonly("policy", &RootResult::policy)
        .def_readonly("legal", &RootResult::legal)
        .def_readonly("value", &RootResult::value)
        .def_readonly("action", &RootResult::action)
        .def_readonly("solved", &RootResult::solved);

    py::class_<SearchReport>(module, "SearchReport")
        .def_readonly("roots", &SearchReport::roots)
        .def_readonly("network_rows", &SearchReport::network_rows)
        .def_readonly("inference_batches", &SearchReport::inference_batches)
        .def_readonly("completed_simulations", &SearchReport::completed_simulations)
        .def_readonly("cycle_backups", &SearchReport::cycle_backups)
        .def_property_readonly("profile", [](const SearchReport& report) {
            const auto& p = report.profile;
            using namespace py::literals;
            return py::dict("selection_cpu_seconds"_a = p.selection_cpu_seconds,
                            "wall_legality_cpu_seconds"_a = p.wall_legality_cpu_seconds,
                            "topology_cpu_seconds"_a = p.topology_cpu_seconds,
                            "all_pairs_bfs_cpu_seconds"_a = p.all_pairs_bfs_cpu_seconds,
                            "observation_pack_cpu_seconds"_a = p.observation_pack_cpu_seconds,
                            "backup_cpu_seconds"_a = p.backup_cpu_seconds,
                            "callback_seconds"_a = p.callback_seconds,
                            "topology_hits"_a = p.topology_hits,
                            "topology_misses"_a = p.topology_misses,
                            "all_pairs_builds"_a = p.all_pairs_builds);
        });

    py::class_<ObservationEncoder>(module, "ObservationEncoder")
        .def(py::init<>())
        .def("encode", &ObservationEncoder::encode, py::arg("snapshots"), py::arg("mirrored"));

    py::class_<SearchForest>(module, "SearchForest")
        .def(py::init([](const std::vector<Board>& boards, std::uint64_t seed, SearchConfig config) {
            return std::make_unique<SearchForest>(boards, seed, config);
        }), py::arg("boards"), py::arg("seed") = 0, py::arg("config") = SearchConfig{})
        .def("__len__", &SearchForest::size)
        .def("root", &SearchForest::root)
        .def("advance", [](SearchForest& forest, const std::vector<std::optional<int>>& actions) {
            forest.advance(actions);
        })
        .def("replace", &SearchForest::replace)
        .def("search_with_budgets", [](SearchForest& forest, const py::function& evaluator,
                                      const std::vector<int>& budgets, bool self_play, const py::object& buffers) {
            const Evaluator callback = [&](auto observations, auto outputs) {
                evaluate_python(evaluator, observations, outputs, &buffers);
            };
            py::gil_scoped_release release;
            return forest.search(callback, budgets, self_play);
        }, py::arg("evaluator"), py::arg("budgets"), py::arg("self_play") = false, py::arg("buffers") = py::none())
        .def("search", [](SearchForest& forest, const py::function& evaluator, int simulations, bool self_play) {
            const Evaluator callback = [&evaluator](auto observations, auto outputs) {
                evaluate_python(evaluator, observations, outputs);
            };
            py::gil_scoped_release release;
            return forest.search(callback, simulations, self_play);
        }, py::arg("evaluator"), py::arg("simulations") = 64, py::arg("self_play") = false);
}
