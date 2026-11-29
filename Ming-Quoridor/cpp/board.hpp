#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <vector>

namespace quoridor {

inline constexpr int kSide = 9;
inline constexpr int kSquares = 81;
inline constexpr int kAnchors = 64;
inline constexpr int kHorizontal = kSquares;
inline constexpr int kVertical = kHorizontal + kAnchors;
inline constexpr int kActions = kVertical + kAnchors;
inline constexpr int kPlanes = 8;
inline constexpr int kScalars = 2;
inline constexpr int kDistanceCap = 24;
inline constexpr int kUnreachable = 25;

enum class Player : std::uint8_t { North, South };

constexpr Player opponent(Player player) noexcept {
    return player == Player::North ? Player::South : Player::North;
}

struct WallLayout {
    std::uint64_t horizontal = 0;
    std::uint64_t vertical = 0;
    bool operator==(const WallLayout&) const = default;
};

using ActionMask = std::array<bool, kActions>;
using Distances = std::array<std::int8_t, kSquares>;
using DistanceBuckets = std::array<std::uint8_t, kSquares * kSquares>;

struct Observation {
    std::array<float, kPlanes * kSquares> planes{};
    std::array<float, kScalars> scalars{};
    DistanceBuckets distances{};
};

class Topology;
class SearchTree;

class Board {
public:
    Board() = default;
    static Board from_position(int north, int south, WallLayout walls, int north_walls,
                               int south_walls, Player to_move);

    int pawn(Player player) const noexcept;
    int walls_left(Player player) const noexcept;
    Player to_move() const noexcept { return to_move_; }
    WallLayout walls() const noexcept { return walls_; }
    std::optional<Player> winner() const noexcept;
    std::vector<int> pawn_moves() const;
    ActionMask legal_actions() const;
    bool is_legal(int action) const;
    Board play(int action) const;
    Observation observe() const;

    // Both functions are involutions. Canonical actions use the mover's northbound view.
    int canonical_action(int action) const;
    static int mirror_action(int action);
    Board mirrored() const;
    bool operator==(const Board&) const = default;

private:
    friend class SearchTree;
    friend class Topology;
    Board play_legal(int action) const;

    WallLayout walls_{};
    std::array<std::uint8_t, 2> pawns_{4, 76};
    std::array<std::uint8_t, 2> stock_{10, 10};
    Player to_move_ = Player::North;
};

// All data in a topology depends only on the two wall bitboards.
class Topology {
public:
    explicit Topology(WallLayout walls);
    WallLayout walls() const noexcept { return walls_; }
    const Distances& distances_to_goal(Player player) const noexcept;
    std::vector<int> pawn_moves(const Board& board) const;
    ActionMask legal_actions(const Board& board) const;
    bool has_distances() const noexcept { return distances_.has_value(); }
    void build_distances();
    Observation observe(const Board& board);

private:
    WallLayout walls_;
    std::array<std::uint8_t, kSquares> adjacency_{};
    std::array<Distances, 2> to_goal_{};
    std::optional<DistanceBuckets> distances_;
};

// Cache instances are local to a search forest or observation encoder.
class TopologyCache {
public:
    Topology& get(WallLayout walls, bool* missed = nullptr);

private:
    std::array<std::optional<Topology>, 256> slots_{};
};

}  // namespace quoridor
