#pragma once

#include <cstdint>
#include <optional>
#include <utility>

namespace reversi {

using Bits = std::uint64_t;
// Input planes: own discs, opponent discs, own legal moves, opponent legal moves.
inline constexpr int kPlanes = 4;
inline constexpr int kEncoded = kPlanes * 64;
Bits legal_moves(Bits own, Bits opponent);
enum class Color : std::int8_t { White = -1, Black = 1 };
enum class TurnEvent : std::uint8_t { NextPlayer, ForcedPass, GameOver };

struct MoveResult {
    Bits flipped_bits;
    TurnEvent event;
};

struct Board {
    Bits black = (Bits{1} << 28) | (Bits{1} << 35);
    Bits white = (Bits{1} << 27) | (Bits{1} << 36);
    Bits legal = (Bits{1} << 19) | (Bits{1} << 26) | (Bits{1} << 37) | (Bits{1} << 44);
    Color to_play = Color::Black;

    static Board from_snapshot(Bits black, Bits white, Color to_play);
    bool is_legal(std::int64_t action) const;
    MoveResult play(std::int64_t action);
    std::pair<int, int> counts() const;
    std::optional<int> outcome_for(Color player) const;
    Bits own() const { return to_play == Color::Black ? black : white; }
    Bits other() const { return to_play == Color::Black ? white : black; }
    // Moves the opponent would have if it were to play now.
    Bits opponent_legal() const { return legal_moves(other(), own()); }
    void encode(std::uint8_t* out) const;
};

}  // namespace reversi
