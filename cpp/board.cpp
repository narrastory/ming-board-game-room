#include "board.hpp"

#include <algorithm>
#include <bit>
#include <span>
#include <stdexcept>

namespace quoridor {
namespace {

enum Direction { Up, Right, Down, Left };
using Adjacency = std::array<std::uint8_t, kSquares>;
using Path = std::array<std::uint8_t, kSquares>;

// Squares 0–63 are in low, while squares 64–80 are in high.
struct SquareSet {
    std::uint64_t low = 0, high = 0;

    void insert(int square) {
        if (square < 64) low |= std::uint64_t{1} << square;
        else high |= std::uint64_t{1} << (square - 64);
    }

    bool empty() const { return !(low | high); }
};

SquareSet expand(SquareSet frontier, const std::array<SquareSet, 4>& sources) {
    const auto up_low = frontier.low & sources[Up].low;
    const auto up_high = frontier.high & sources[Up].high;
    const auto right_low = frontier.low & sources[Right].low;
    const auto right_high = frontier.high & sources[Right].high;
    const auto down_low = frontier.low & sources[Down].low;
    const auto down_high = frontier.high & sources[Down].high;
    const auto left_low = frontier.low & sources[Left].low;
    const auto left_high = frontier.high & sources[Left].high;
    return {
        (up_low >> 9) | (up_high << 55) | (right_low << 1) |
        (down_low << 9) | (left_low >> 1) | (left_high << 63),
        (up_high >> 9) | (right_high << 1) | (right_low >> 63) |
        (down_high << 9) | (down_low >> 55) | (left_high >> 1)
    };
}

constexpr int player_index(Player player) { return player == Player::North ? 0 : 1; }
constexpr int goal_row(Player player) { return player == Player::North ? 8 : 0; }
constexpr int reverse(int direction) { return (direction + 2) % 4; }
constexpr std::uint8_t direction_bit(int direction) { return std::uint8_t(1 << direction); }

constexpr auto neighbours = [] {
    std::array<std::array<int, 4>, kSquares> result{};
    for (int square = 0; square < kSquares; ++square) {
        const int row = square / kSide, col = square % kSide;
        result[square] = {row > 0 ? square - kSide : -1,
                          col < 8 ? square + 1 : -1,
                          row < 8 ? square + kSide : -1,
                          col > 0 ? square - 1 : -1};
    }
    return result;
}();

constexpr Adjacency empty_grid = [] {
    Adjacency result{};
    for (int square = 0; square < kSquares; ++square)
        for (int direction = 0; direction < 4; ++direction)
            if (neighbours[square][direction] >= 0)
                result[square] |= direction_bit(direction);
    return result;
}();

constexpr int vertical_flip(int square) { return (8 - square / 9) * 9 + square % 9; }
constexpr int horizontal_flip(int square) { return (square / 9) * 9 + 8 - square % 9; }

int flip_action(int action, bool vertical) {
    if (action < 0 || action >= kActions) throw std::out_of_range("invalid action index");
    if (action < kSquares) return vertical ? vertical_flip(action) : horizontal_flip(action);
    const int base = action < kVertical ? kHorizontal : kVertical;
    const int anchor = action - base, row = anchor / 8, col = anchor % 8;
    return base + (vertical ? (7 - row) * 8 + col : row * 8 + (7 - col));
}

struct Wall {
    int anchor;
    bool horizontal;
    int square() const { return (anchor / 8) * 9 + anchor % 8; }
    int direction() const { return horizontal ? Down : Right; }
    int second_square() const { return square() + (horizontal ? 1 : kSide); }
};

bool fits(WallLayout layout, Wall wall) {
    const int index = wall.anchor;
    const auto bit = std::uint64_t{1} << index;
    if ((layout.horizontal | layout.vertical) & bit) return false;
    if (wall.horizontal) {
        return (index % 8 == 0 || !(layout.horizontal & (bit >> 1))) &&
               (index % 8 == 7 || !(layout.horizontal & (bit << 1)));
    }
    return (index < 8 || !(layout.vertical & (bit >> 8))) &&
           (index >= 56 || !(layout.vertical & (bit << 8)));
}

void block(Adjacency& graph, Wall wall) {
    const int direction = wall.direction();
    for (int square : {wall.square(), wall.second_square()}) {
        const int other = neighbours[square][direction];
        graph[square] &= ~direction_bit(direction);
        graph[other] &= ~direction_bit(reverse(direction));
    }
}

Distances bfs(const Adjacency& graph, std::span<const int> sources, int stop = -1) {
    Distances distance;
    distance.fill(-1);
    std::array<int, kSquares> queue{};
    int tail = 0;
    for (int source : sources) {
        queue[tail++] = source;
        distance[source] = 0;
    }
    for (int head = 0; head < tail; ++head) {
        const int square = queue[head];
        if (square == stop) break;
        for (int bits = graph[square]; bits; bits &= bits - 1) {
            const int next = neighbours[square][std::countr_zero(static_cast<unsigned>(bits))];
            if (distance[next] < 0) {
                distance[next] = static_cast<std::int8_t>(distance[square] + 1);
                queue[tail++] = next;
            }
        }
    }
    return distance;
}

Distances goal_bfs(const Adjacency& graph, Player player, int stop = -1) {
    std::array<int, kSide> sources{};
    for (int col = 0; col < kSide; ++col) sources[col] = goal_row(player) * kSide + col;
    return bfs(graph, sources, stop);
}

Path path_to_goal(const Adjacency& graph, int square, const Distances& distance) {
    Path path{};
    while (distance[square] > 0) {
        for (int bits = graph[square]; bits; bits &= bits - 1) {
            const int direction = std::countr_zero(static_cast<unsigned>(bits));
            const int next = neighbours[square][direction];
            if (distance[next] != distance[square] - 1) continue;
            path[square] |= direction_bit(direction);
            path[next] |= direction_bit(reverse(direction));
            square = next;
            break;
        }
    }
    return path;
}

bool cuts(const Path& path, Wall wall) {
    return (path[wall.square()] | path[wall.second_square()]) & direction_bit(wall.direction());
}

std::uint64_t mirror_walls(std::uint64_t bits) {
    std::uint64_t result = 0;
    for (; bits; bits &= bits - 1) {
        const int index = std::countr_zero(bits);
        result |= std::uint64_t{1} << ((index / 8) * 8 + 7 - index % 8);
    }
    return result;
}

void require_layout(const Topology& topology, const Board& board) {
    if (topology.walls() != board.walls()) throw std::invalid_argument("wall topology does not match board");
}

}  // namespace

Board Board::from_position(int north, int south, WallLayout layout, int north_walls,
                           int south_walls, Player to_move) {
    if (north < 0 || north >= kSquares || south < 0 || south >= kSquares || north == south)
        throw std::invalid_argument("invalid pawn squares");
    if (to_move != Player::North && to_move != Player::South)
        throw std::invalid_argument("invalid player");
    if (north_walls < 0 || north_walls > 10 || south_walls < 0 || south_walls > 10 ||
        std::popcount(layout.horizontal | layout.vertical) != 20 - north_walls - south_walls)
        throw std::invalid_argument("wall counts do not match layout");
    constexpr std::uint64_t last_column = 0x8080808080808080ULL;
    if ((layout.horizontal & layout.vertical) ||
        ((layout.horizontal & ~last_column) << 1 & layout.horizontal) ||
        ((layout.vertical << 8) & layout.vertical))
        throw std::invalid_argument("crossing or overlapping walls");
    if ((north / 9 == 8 && to_move == Player::North) ||
        (south / 9 == 0 && to_move == Player::South))
        throw std::invalid_argument("a terminal board must have switched sides");

    Board board;
    board.walls_ = layout;
    board.pawns_ = {static_cast<std::uint8_t>(north), static_cast<std::uint8_t>(south)};
    board.stock_ = {static_cast<std::uint8_t>(north_walls), static_cast<std::uint8_t>(south_walls)};
    board.to_move_ = to_move;
    const Topology graph(layout);
    if (graph.distances_to_goal(Player::North)[north] < 0 ||
        graph.distances_to_goal(Player::South)[south] < 0)
        throw std::invalid_argument("both players must have a route to their goal");
    return board;
}

int Board::pawn(Player player) const noexcept { return pawns_[player_index(player)]; }
int Board::walls_left(Player player) const noexcept { return stock_[player_index(player)]; }

std::optional<Player> Board::winner() const noexcept {
    if (pawns_[0] / 9 == 8) return Player::North;
    if (pawns_[1] / 9 == 0) return Player::South;
    return std::nullopt;
}

std::vector<int> Board::pawn_moves() const { return Topology(walls_).pawn_moves(*this); }
ActionMask Board::legal_actions() const { return Topology(walls_).legal_actions(*this); }

bool Board::is_legal(int action) const {
    return action >= 0 && action < kActions && legal_actions()[action];
}

Board Board::play(int action) const {
    if (!is_legal(action)) throw std::invalid_argument("illegal Quoridor action");
    return play_legal(action);
}

Board Board::play_legal(int action) const {
    Board next = *this;
    if (action < kSquares) {
        next.pawns_[player_index(to_move_)] = static_cast<std::uint8_t>(action);
    } else {
        const bool horizontal = action < kVertical;
        auto& walls = horizontal ? next.walls_.horizontal : next.walls_.vertical;
        walls |= std::uint64_t{1} << (action - (horizontal ? kHorizontal : kVertical));
        --next.stock_[player_index(to_move_)];
    }
    next.to_move_ = opponent(to_move_);
    return next;
}

Observation Board::observe() const { return Topology(walls_).observe(*this); }

int Board::canonical_action(int action) const {
    if (action < 0 || action >= kActions) throw std::out_of_range("invalid action index");
    return to_move_ == Player::North ? flip_action(action, true) : action;
}

int Board::mirror_action(int action) { return flip_action(action, false); }

Board Board::mirrored() const {
    Board next = *this;
    for (auto& square : next.pawns_) square = static_cast<std::uint8_t>(horizontal_flip(square));
    next.walls_ = {mirror_walls(walls_.horizontal), mirror_walls(walls_.vertical)};
    return next;
}

Topology::Topology(WallLayout walls) : walls_(walls), adjacency_(empty_grid) {
    for (bool horizontal : {true, false}) {
        auto bits = horizontal ? walls.horizontal : walls.vertical;
        for (; bits; bits &= bits - 1) block(adjacency_, {std::countr_zero(bits), horizontal});
    }
    to_goal_ = {goal_bfs(adjacency_, Player::North), goal_bfs(adjacency_, Player::South)};
}

const Distances& Topology::distances_to_goal(Player player) const noexcept {
    return to_goal_[player_index(player)];
}

std::vector<int> Topology::pawn_moves(const Board& board) const {
    require_layout(*this, board);
    std::vector<int> moves;
    if (board.winner()) return moves;
    moves.reserve(5);
    const int from = board.pawn(board.to_move());
    const int other = board.pawn(opponent(board.to_move()));
    for (int direction = 0; direction < 4; ++direction) {
        if (!(adjacency_[from] & direction_bit(direction))) continue;
        const int next = neighbours[from][direction];
        if (next != other) {
            moves.push_back(next);
        } else if (adjacency_[other] & direction_bit(direction)) {
            moves.push_back(neighbours[other][direction]);
        } else {
            for (int side : {(direction + 1) % 4, (direction + 3) % 4})
                if (adjacency_[other] & direction_bit(side))
                    moves.push_back(neighbours[other][side]);
        }
    }
    return moves;
}

ActionMask Topology::legal_actions(const Board& board) const {
    require_layout(*this, board);
    ActionMask legal{};
    if (board.winner()) return legal;
    for (int move : pawn_moves(board)) legal[move] = true;
    if (!board.walls_left(board.to_move())) return legal;
    const int north = board.pawn(Player::North), south = board.pawn(Player::South);
    const Path north_path = path_to_goal(adjacency_, north, to_goal_[0]);
    const Path south_path = path_to_goal(adjacency_, south, to_goal_[1]);
    for (bool horizontal : {true, false}) {
        const int base = horizontal ? kHorizontal : kVertical;
        for (int i = 0; i < kAnchors; ++i) {
            const Wall wall{i, horizontal};
            if (!fits(walls_, wall)) continue;
            const bool check_north = cuts(north_path, wall), check_south = cuts(south_path, wall);
            if (check_north || check_south) {
                Adjacency next = adjacency_;
                block(next, wall);
                if (check_north && goal_bfs(next, Player::North, north)[north] < 0) continue;
                if (check_south && goal_bfs(next, Player::South, south)[south] < 0) continue;
            }
            legal[base + i] = true;
        }
    }
    return legal;
}

void Topology::build_distances() {
    if (distances_) return;
    std::array<SquareSet, 4> sources{};
    for (int square = 0; square < kSquares; ++square)
        for (int bits = adjacency_[square]; bits; bits &= bits - 1)
            sources[std::countr_zero(static_cast<unsigned>(bits))].insert(square);
    auto& buckets = distances_.emplace();
    buckets.fill(kUnreachable);
    for (int from = 0; from < kSquares; ++from) {
        auto row = std::span(buckets).subspan(from * kSquares, kSquares);
        SquareSet frontier;
        frontier.insert(from);
        SquareSet visited = frontier;
        for (int depth = 0; !frontier.empty(); ++depth) {
            const auto bucket = static_cast<std::uint8_t>(std::min(depth, kDistanceCap));
            for (auto bits = frontier.low; bits; bits &= bits - 1)
                row[std::countr_zero(bits)] = bucket;
            for (auto bits = frontier.high; bits; bits &= bits - 1)
                row[64 + std::countr_zero(bits)] = bucket;
            frontier = expand(frontier, sources);
            frontier.low &= ~visited.low;
            frontier.high &= ~visited.high;
            visited.low |= frontier.low;
            visited.high |= frontier.high;
        }
    }
}

Observation Topology::observe(const Board& board) {
    require_layout(*this, board);
    build_distances();
    Observation out;
    const auto mover = board.to_move();
    const auto enemy = opponent(mover);
    const bool flip = mover == Player::North;
    const auto square_in_view = [flip](int square) { return flip ? vertical_flip(square) : square; };
    out.planes[square_in_view(board.pawn(mover))] = 1;
    out.planes[kSquares + square_in_view(board.pawn(enemy))] = 1;
    out.scalars = {board.walls_left(mover) / 10.0f, board.walls_left(enemy) / 10.0f};
    for (int r = 0; r < 8; ++r) for (int c = 0; c < 8; ++c) {
        const int source = (flip ? 7 - r : r) * 8 + c;
        const auto bit = std::uint64_t{1} << source;
        out.planes[2 * kSquares + 9*r + c] = (walls_.horizontal & bit) != 0;
        out.planes[3 * kSquares + 9*r + c] = (walls_.vertical & bit) != 0;
    }
    for (int square = 0; square < kSquares; ++square) {
        const int source = square_in_view(square);
        out.planes[4 * kSquares + square] =
            (adjacency_[source] & direction_bit(flip ? Up : Down)) != 0;
        out.planes[5 * kSquares + square] = (adjacency_[source] & direction_bit(Right)) != 0;
        const int own = distances_to_goal(mover)[source], opp = distances_to_goal(enemy)[source];
        out.planes[6 * kSquares + square] = own < 0 ? -1.0f : own / 80.0f;
        out.planes[7 * kSquares + square] = opp < 0 ? -1.0f : opp / 80.0f;
    }
    if (!flip) {
        out.distances = *distances_;
    } else {
        for (int square = 0; square < kSquares; ++square) {
            const auto* source = distances_->data() + vertical_flip(square) * kSquares;
            auto* target = out.distances.data() + square * kSquares;
            for (int row = 0; row < kSide; ++row)
                std::copy_n(source + vertical_flip(row * kSide), kSide, target + row * kSide);
        }
    }
    return out;
}

Topology& TopologyCache::get(WallLayout walls, bool* missed) {
    const auto mix = [](std::uint64_t bits) {
        bits = (bits ^ (bits >> 30)) * 0xbf58476d1ce4e5b9ULL;
        bits = (bits ^ (bits >> 27)) * 0x94d049bb133111ebULL;
        return bits ^ (bits >> 31);
    };
    const auto key = mix(walls.horizontal) ^ std::rotl(mix(walls.vertical), 1);
    auto& entry = slots_[key % slots_.size()];
    const bool miss = !entry || entry->walls() != walls;
    if (missed) *missed = miss;
    if (miss) entry.emplace(walls);
    return *entry;
}

}  // namespace quoridor
