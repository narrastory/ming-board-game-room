#include "search.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <utility>
#include <bit>
#include <stdexcept>
#include <vector>

namespace reversi {
namespace {

// Win/draw/loss alpha-beta. Values are -1, 0 or +1 from the side to move. Windows are
// exclusive (alpha, beta) and results fail soft: r <= alpha proves value <= r, r >= beta
// proves value >= r. Because -1 and +1 are the global extremes, (-1, 1) is a full window.

constexpr Bits kCorners = 0x8100000000000081ULL;
// Squares diagonally adjacent to a corner; usually poor while the corner is empty.
constexpr Bits kXSquares = 0x0042000000004200ULL;
constexpr int kTableBits = 22;
constexpr int kTableMinEmpties = 7;
constexpr int kOrderMinEmpties = 6;

// One process-wide table of self-validating 64-bit words: a 56-bit check hash in the high
// bits and the (lower, upper) bounds in the low byte. Each probe is a single relaxed atomic
// load or store, so threads never see a torn entry. Stored bounds are facts about the game,
// so every hit is valid for any search; only a 2^-56 check collision could mislead it.
class Table {
public:
    std::uint64_t probe(Bits own, Bits other, int& lower, int& upper) const {
        const auto [slot, check] = locate(own, other);
        const std::uint64_t word = entries_[slot].load(std::memory_order_relaxed);
        if ((word >> 8) != check) return slot;
        lower = static_cast<int>(word & 3) - 1;
        upper = static_cast<int>((word >> 2) & 3) - 1;
        return slot;
    }
    void store(std::uint64_t slot, Bits own, Bits other, int lower, int upper) {
        const std::uint64_t check = locate(own, other).second;
        entries_[slot].store(check << 8 | static_cast<std::uint64_t>(upper + 1) << 2 |
                             static_cast<std::uint64_t>(lower + 1), std::memory_order_relaxed);
    }

private:
    static std::pair<std::uint64_t, std::uint64_t> locate(Bits own, Bits other) {
        std::uint64_t h = own * 0x9E3779B97F4A7C15ULL ^ std::rotl(other * 0xC2B2AE3D27D4EB4FULL, 31);
        h ^= h >> 29;
        h *= 0xBF58476D1CE4E5B9ULL;
        h ^= h >> 32;
        std::uint64_t g = other * 0x94D049BB133111EBULL ^ std::rotl(own * 0xD6E8FEB86659FD93ULL, 17);
        g ^= g >> 31;
        g *= 0x9E3779B97F4A7C15ULL;
        g ^= g >> 29;
        // Zero words are empty slots; a check of zero would read as a hit on them.
        return {h & ((std::uint64_t{1} << kTableBits) - 1), (g >> 8) | 1};
    }
    std::vector<std::atomic<std::uint64_t>> entries_ =
        std::vector<std::atomic<std::uint64_t>>(std::size_t{1} << kTableBits);
};

Table& table() {
    static Table t;
    return t;
}

struct Child {
    Board board;
    int key;
};

// Fastest-first: few opponent replies, corners early, X-squares late.
int order_children(const Board& board, std::array<Child, 32>& children) {
    int n = 0;
    for (Bits moves = board.legal; moves; moves &= moves - 1) {
        const Bits move = moves & -moves;
        Board child = board;
        child.play(std::countr_zero(moves));
        int key = child.to_play == board.to_play ? -8 : 2 * std::popcount(child.legal);
        if (move & kCorners) key -= 3;
        if (move & kXSquares) key += 3;
        children[n++] = {child, key};
    }
    std::stable_sort(children.begin(), children.begin() + n,
                     [](const Child& a, const Child& b) { return a.key < b.key; });
    return n;
}

int minimax(const Board& board, int alpha, int beta);

int child_value(const Board& parent, const Board& child, int alpha, int beta) {
    if (child.to_play == parent.to_play) return minimax(child, alpha, beta);
    return -minimax(child, -beta, -alpha);
}

int search_children(const Board& board, int alpha, int beta, int empties) {
    int best = -1;
    if (empties >= kOrderMinEmpties) {
        std::array<Child, 32> children;
        const int n = order_children(board, children);
        for (int i = 0; i < n; ++i) {
            best = std::max(best, child_value(board, children[i].board, alpha, beta));
            alpha = std::max(alpha, best);
            if (alpha >= beta) break;
        }
        return best;
    }
    for (Bits moves : {board.legal & kCorners, board.legal & ~kCorners}) {
        for (; moves; moves &= moves - 1) {
            Board child = board;
            child.play(std::countr_zero(moves));
            best = std::max(best, child_value(board, child, alpha, beta));
            alpha = std::max(alpha, best);
            if (alpha >= beta) return best;
        }
    }
    return best;
}

int minimax(const Board& board, int alpha, int beta) {
    if (!board.legal) return *board.outcome_for(board.to_play);
    const int empties = std::popcount(~(board.black | board.white));
    if (empties < kTableMinEmpties) return search_children(board, alpha, beta, empties);

    const Bits own = board.own(), other = board.other();
    int lower = -1, upper = 1;
    const std::uint64_t slot = table().probe(own, other, lower, upper);
    if (lower >= beta || lower == upper) return lower;
    if (upper <= alpha) return upper;
    alpha = std::max(alpha, lower);
    beta = std::min(beta, upper);
    const int best = search_children(board, alpha, beta, empties);
    if (best <= alpha) upper = std::min(upper, best);
    else if (best >= beta) lower = std::max(lower, best);
    else lower = upper = best;
    table().store(slot, own, other, lower, upper);
    return best;
}

}  // namespace

int endgame_value(const Board& board) { return minimax(board, -1, 1); }

// Exact value and every optimal root move. After the first move fixes the best value,
// a null window decides whether each later move ties, beats or falls short of it.
ExactResult solve_endgame(const Board& board) {
    if (!board.legal) return {*board.outcome_for(board.to_play), 0};
    if (std::popcount(~(board.black | board.white)) > kMaxExactEmpties)
        throw std::invalid_argument("exact solver supports at most 20 empty squares");
    std::array<Child, 32> children;
    const int n = order_children(board, children);
    ExactResult result{-2, 0};
    for (int i = 0; i < n; ++i) {
        const Board& child = children[i].board;
        const Bits move = (board.black | board.white) ^ (child.black | child.white);
        int value;
        if (result.value == -2) {
            value = child_value(board, child, -1, 1);
        } else {
            value = child_value(board, child, result.value - 1, result.value);
            if (value < result.value) continue;
            if (result.value < 1) value = child_value(board, child, result.value, 1);
            value = std::max(value, result.value);
        }
        if (value > result.value) result = {value, 0};
        result.optimal |= move;
    }
    return result;
}

}  // namespace reversi
