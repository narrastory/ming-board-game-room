#include "board.hpp"

#include <array>
#include <bit>
#include <cstring>
#include <stdexcept>

namespace reversi {
namespace {

template<int delta>
inline Bits shift(Bits value) {
    if constexpr (delta > 0) {
        return value << delta;
    } else {
        return value >> -delta;
    }
}

// At most six opponent discs can lie between a move and its anchor.
// Two single steps followed by two double steps cover the entire ray.
template<int delta>
inline Bits ray(Bits start, Bits opponent) {
    if constexpr (delta != 8 && delta != -8) {
        // A disc in file A or H cannot be inside a horizontal or diagonal bracket.
        opponent &= 0x7e7e7e7e7e7e7e7eULL;
    }
    Bits run = opponent & shift<delta>(start);
    run |= opponent & shift<delta>(run);
    const Bits pairs = opponent & shift<delta>(opponent);
    run |= pairs & shift<2 * delta>(run);
    run |= pairs & shift<2 * delta>(run);
    return run;
}

template<int delta>
inline Bits endpoints(Bits own, Bits opponent) {
    return shift<delta>(ray<delta>(own, opponent));
}

}  // namespace

Bits legal_moves(Bits own, Bits opponent) {
    const Bits targets = endpoints<1>(own, opponent) | endpoints<-1>(own, opponent)
                       | endpoints<8>(own, opponent) | endpoints<-8>(own, opponent)
                       | endpoints<7>(own, opponent) | endpoints<-7>(own, opponent)
                       | endpoints<9>(own, opponent) | endpoints<-9>(own, opponent);
    return targets & ~(own | opponent);
}

namespace {

template<int delta>
inline Bits bracket(Bits move, Bits own, Bits opponent) {
    const Bits run = ray<delta>(move, opponent);
    return (shift<delta>(run) & own) ? run : 0;
}

constexpr auto expanded_bytes() {
    std::array<std::array<std::uint8_t, 8>, 256> rows{};
    for (unsigned byte = 0; byte < rows.size(); ++byte) {
        for (unsigned col = 0; col < 8; ++col) {
            rows[byte][col] = (byte >> col) & 1;
        }
    }
    return rows;
}

void write_plane(Bits bits, std::uint8_t* out) {
    static constexpr auto rows = expanded_bytes();
    for (int i = 0; i < 8; ++i, bits >>= 8) {
        std::memcpy(out + 8 * i, rows[bits & 255].data(), 8);
    }
}

}  // namespace

Board Board::from_snapshot(Bits black, Bits white, Color turn) {
    if (black & white) {
        throw std::invalid_argument("black and white discs overlap");
    }
    const Bits own = turn == Color::Black ? black : white;
    const Bits other = turn == Color::Black ? white : black;
    Board board{black, white, legal_moves(own, other), turn};
    if (!board.legal && legal_moves(other, own)) {
        throw std::invalid_argument("to_play must be the player to move after a forced pass");
    }
    return board;
}

bool Board::is_legal(std::int64_t action) const {
    return action >= 0 && action < 64 && (legal & (Bits{1} << action));
}

MoveResult Board::play(std::int64_t action) {
    if (!is_legal(action)) {
        throw std::invalid_argument("illegal action for this position");
    }
    const Bits move = Bits{1} << action;
    Bits& own = to_play == Color::Black ? black : white;
    Bits& other = to_play == Color::Black ? white : black;
    const Bits flips = bracket<1>(move, own, other) | bracket<-1>(move, own, other)
                     | bracket<8>(move, own, other) | bracket<-8>(move, own, other)
                     | bracket<7>(move, own, other) | bracket<-7>(move, own, other)
                     | bracket<9>(move, own, other) | bracket<-9>(move, own, other);
    own |= move | flips;
    other ^= flips;
    legal = legal_moves(other, own);
    if (!legal) {
        legal = legal_moves(own, other);
        if (legal) {
            return {flips, TurnEvent::ForcedPass};
        }
    }
    to_play = to_play == Color::Black ? Color::White : Color::Black;
    return {flips, legal ? TurnEvent::NextPlayer : TurnEvent::GameOver};
}

std::pair<int, int> Board::counts() const {
    return {std::popcount(black), std::popcount(white)};
}

std::optional<int> Board::outcome_for(Color player) const {
    if (legal) {
        return std::nullopt;
    }
    const auto [b, w] = counts();
    const int black_result = (b > w) - (b < w);
    return player == Color::Black ? black_result : -black_result;
}

void Board::encode(std::uint8_t* out) const {
    const bool black_turn = to_play == Color::Black;
    write_plane(black_turn ? black : white, out);
    write_plane(black_turn ? white : black, out + 64);
    write_plane(legal, out + 128);
    write_plane(opponent_legal(), out + 192);
}

}  // namespace reversi
