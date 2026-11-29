#include "board.hpp"

#include <bit>
#include <cstring>
#include <stdexcept>

namespace gomoku {
namespace {

using Words = std::array<std::uint64_t, 4>;
constexpr int kStride = 16;
constexpr Words kBoardMask{0x7fff7fff7fff7fff, 0x7fff7fff7fff7fff, 0x7fff7fff7fff7fff, 0x00007fff7fff7fff};
constexpr std::array<int, 4> kDirections{1, kStride, kStride + 1, kStride - 1};

constexpr int bit_index(int action) noexcept { return action + action / kSize; }
constexpr bool valid_action(int action) noexcept { return static_cast<unsigned>(action) < kActions; }
bool test(const Words& words, int bit) noexcept {
    return (words[bit / 64] >> (bit % 64)) & 1;
}
void set(Words& words, int bit) noexcept { words[bit / 64] |= std::uint64_t{1} << (bit % 64); }

Words operator&(const Words& a, const Words& b) noexcept {
    return {a[0] & b[0], a[1] & b[1], a[2] & b[2], a[3] & b[3]};
}
Words operator|(const Words& a, const Words& b) noexcept {
    return {a[0] | b[0], a[1] | b[1], a[2] | b[2], a[3] | b[3]};
}
bool nonzero(const Words& a) noexcept { return (a[0] | a[1] | a[2] | a[3]) != 0; }

// Every caller shifts by 1 to 51 bits. Carry bits between the four words.
Words left(const Words& a, int shift) noexcept {
    const int carry = 64 - shift;
    return {a[0] << shift, (a[1] << shift) | (a[0] >> carry),
            (a[2] << shift) | (a[1] >> carry), (a[3] << shift) | (a[2] >> carry)};
}
Words right(const Words& a, int shift) noexcept {
    const int carry = 64 - shift;
    return {(a[0] >> shift) | (a[1] << carry), (a[1] >> shift) | (a[2] << carry),
            (a[2] >> shift) | (a[3] << carry), a[3] >> shift};
}
bool has_five(const Words& a) noexcept {
    for (int direction : kDirections) {
        const auto pair = a & right(a, direction);
        if (nonzero(pair & right(pair, 2 * direction) & right(pair, 3 * direction))) return true;
    }
    return false;
}
bool wins_at(const Words& a, int bit) noexcept {
    for (int direction : kDirections) {
        int length = 1;
        for (int p = bit - direction; p >= 0 && test(a, p); p -= direction)
            if (++length == 5) return true;
        for (int p = bit + direction; p < kSize * kStride && test(a, p); p += direction)
            if (++length == 5) return true;
    }
    return false;
}

constexpr auto kBytePlanes = [] {
    std::array<std::array<std::uint8_t, 8>, 256> table{};
    for (int value = 0; value < 256; ++value)
        for (int bit = 0; bit < 8; ++bit)
            table[value][bit] = (value >> bit) & 1;
    return table;
}();

void write_plane(const Words& stones, std::uint8_t* destination) noexcept {
    for (int row = 0; row < kSize; ++row) {
        const auto cells = stones[row / 4] >> ((row % 4) * kStride);
        std::memcpy(destination, kBytePlanes[cells & 255].data(), 8);
        std::memcpy(destination + 8, kBytePlanes[(cells >> 8) & 127].data(), 7);
        destination += kSize;
    }
}

}  // namespace

bool MoveSet::empty() const noexcept { return !nonzero(words_); }
bool MoveSet::contains(int action) const noexcept {
    return valid_action(action) && test(words_, bit_index(action));
}
int MoveSet::size() const noexcept {
    return std::popcount(words_[0]) + std::popcount(words_[1])
         + std::popcount(words_[2]) + std::popcount(words_[3]);
}
int MoveSet::pop_first() noexcept {
    for (int i = 0; i < 4; ++i) {
        auto& word = words_[i];
        if (!word) continue;
        const int bit = i * 64 + std::countr_zero(word);
        word &= word - 1;
        return bit - bit / kStride;
    }
    return -1;
}

Board Board::from_planes(std::span<const std::uint8_t, kEncoded> planes, Color to_play) {
    if (to_play != Color::Black && to_play != Color::White) throw std::invalid_argument("invalid color");
    Board board;
    board.to_play_ = to_play;
    auto& own = to_play == Color::Black ? board.black_ : board.white_;
    auto& other = to_play == Color::Black ? board.white_ : board.black_;
    for (int action = 0; action < kActions; ++action) {
        const auto us = planes[action];
        const auto them = planes[kActions + action];
        if (us > 1 || them > 1 || (us && them)) throw std::invalid_argument("invalid occupancy planes");
        if (us) set(own, bit_index(action));
        if (them) set(other, bit_index(action));
        board.ply_ += us + them;
    }
    const bool black_wins = has_five(board.black_);
    const bool white_wins = has_five(board.white_);
    if (black_wins && white_wins) throw std::invalid_argument("both sides have a winning line");
    if (black_wins) board.outcome_ = Outcome::BlackWin;
    else if (white_wins) board.outcome_ = Outcome::WhiteWin;
    else if (board.ply_ == kActions) board.outcome_ = Outcome::Draw;
    return board;
}

std::optional<int> Board::outcome_for(Color color) const noexcept {
    if (outcome_ == Outcome::Ongoing) return std::nullopt;
    if (outcome_ == Outcome::Draw) return 0;
    return (outcome_ == Outcome::BlackWin) == (color == Color::Black) ? 1 : -1;
}
std::optional<Color> Board::at(int action) const noexcept {
    if (!valid_action(action)) return std::nullopt;
    const int bit = bit_index(action);
    if (test(black_, bit)) return Color::Black;
    if (test(white_, bit)) return Color::White;
    return std::nullopt;
}
bool Board::is_legal(int action) const noexcept {
    return valid_action(action) && !is_terminal() && !at(action);
}
MoveSet Board::legal_moves() const noexcept {
    MoveSet moves;
    if (!is_terminal()) {
        for (int i = 0; i < 4; ++i) moves.words_[i] = kBoardMask[i] & ~(black_[i] | white_[i]);
    }
    return moves;
}
MoveSet Board::nearby_moves(int radius) const noexcept {
    auto moves = legal_moves();
    if (radius <= 0 || radius >= kSize - 1 || ply_ == 0 || moves.empty()) return moves;
    auto area = black_ | white_;
    for (int i = 0; i < radius; ++i) {
        // Mask the sentinel columns before the vertical pass.
        area = (area | left(area, 1) | right(area, 1)) & kBoardMask;
        area = (area | left(area, kStride) | right(area, kStride)) & kBoardMask;
    }
    moves.words_ = moves.words_ & area;
    return moves;
}
MoveSet Board::winning_moves(Color color) const noexcept {
    if (is_terminal() || ply_ < 4) return {};
    const auto& a = stones(color);
    if (std::popcount(a[0]) + std::popcount(a[1]) + std::popcount(a[2]) + std::popcount(a[3]) < 4)
        return {};

    Words wins{};
    for (int direction : kDirections) {
        const auto l1 = left(a, direction), r1 = right(a, direction);
        const auto l2 = left(a, 2 * direction), r2 = right(a, 2 * direction);
        const auto lp = l1 & l2, rp = r1 & r2;
        // Place the missing stone at each of the five offsets of a length-five segment.
        wins = wins | (lp & left(lp, 2 * direction)) | (lp & left(l2, direction) & r1)
                    | (lp & rp) | (l1 & rp & right(r2, direction)) | (rp & right(rp, 2 * direction));
    }
    MoveSet result = legal_moves();
    result.words_ = result.words_ & wins;
    return result;
}
bool Board::play(int action) noexcept {
    if (!is_legal(action)) return false;
    auto& current = to_play_ == Color::Black ? black_ : white_;
    const int bit = bit_index(action);
    set(current, bit);
    ++ply_;
    if (wins_at(current, bit)) outcome_ = to_play_ == Color::Black ? Outcome::BlackWin : Outcome::WhiteWin;
    else if (ply_ == kActions) outcome_ = Outcome::Draw;
    to_play_ = opponent(to_play_);
    return true;
}
void Board::encode(std::uint8_t* destination) const noexcept {
    write_plane(stones(to_play_), destination);
    write_plane(stones(opponent(to_play_)), destination + kActions);
}

}  // namespace gomoku
