#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <type_traits>

namespace gomoku {

inline constexpr int kSize = 15;
inline constexpr int kActions = kSize * kSize;
inline constexpr int kEncoded = 2 * kActions;

enum class Color : std::uint8_t { Black, White };
enum class Outcome : std::uint8_t { Ongoing, Draw, BlackWin, WhiteWin };

constexpr Color opponent(Color color) noexcept {
    return color == Color::Black ? Color::White : Color::Black;
}

class MoveSet {
public:
    bool empty() const noexcept;
    bool contains(int action) const noexcept;
    int size() const noexcept;
    // Return the smallest row-major action and remove it. Return -1 when empty.
    int pop_first() noexcept;

private:
    friend class Board;
    std::array<std::uint64_t, 4> words_{};
};

class Board {
public:
    Board() noexcept = default;

    // Planes are relative to to_play. Accepts composed positions as well as game histories.
    static Board from_planes(std::span<const std::uint8_t, kEncoded> planes, Color to_play);

    Color to_play() const noexcept { return to_play_; }
    int ply() const noexcept { return ply_; }
    Outcome outcome() const noexcept { return outcome_; }
    bool is_terminal() const noexcept { return outcome_ != Outcome::Ongoing; }
    std::optional<int> outcome_for(Color color) const noexcept;
    std::optional<Color> at(int action) const noexcept;
    bool is_legal(int action) const noexcept;
    MoveSet legal_moves() const noexcept;
    MoveSet nearby_moves(int radius) const noexcept;
    MoveSet winning_moves(Color color) const noexcept;
    bool play(int action) noexcept;

    // Write [2,15,15] uint8 in row-major order, current player first.
    void encode(std::uint8_t* destination) const noexcept;

private:
    using Words = std::array<std::uint64_t, 4>;
    Words black_{};
    Words white_{};
    std::uint8_t ply_ = 0;
    Color to_play_ = Color::Black;
    Outcome outcome_ = Outcome::Ongoing;

    const Words& stones(Color color) const noexcept { return color == Color::Black ? black_ : white_; }
};

static_assert(std::is_trivially_copyable_v<Board>);

}  // namespace gomoku
