#include "board.hpp"

#include <array>
#include <cstdlib>
#include <iostream>
#include <random>

using namespace gomoku;

void check(bool condition, const char* message) {
    if (!condition) {
        std::cerr << message << '\n';
        std::exit(1);
    }
}

bool reference_win(const Board& board, int action, Color player) {
    for (const auto& [dr, dc] : std::array<std::array<int, 2>, 4>{{{0, 1}, {1, 0}, {1, 1}, {1, -1}}}) {
        int count = 1;
        for (int sign : {-1, 1}) {
            int r = action / kSize + sign * dr;
            int c = action % kSize + sign * dc;
            while (r >= 0 && r < kSize && c >= 0 && c < kSize &&
                   board.at(r * kSize + c) == player) {
                ++count;
                r += sign * dr;
                c += sign * dc;
            }
        }
        if (count >= 5) return true;
    }
    return false;
}

int main() {
    Board board;
    check(board.legal_moves().size() == 225 && sizeof(Board) <= 72, "compact empty board");
    check(board.nearby_moves(3).size() == 225, "empty board allows all squares");
    check(!board.play(-1) && !board.play(225) && board.ply() == 0, "invalid action rejected");
    check(board.play(224) && !board.play(224) && board.to_play() == Color::White, "turn and occupation");
    const auto neighborhood = board.nearby_moves(3);
    check(neighborhood.size() == 15 && neighborhood.contains(176) && !neighborhood.contains(210),
          "Chebyshev neighborhood clipped to the corner without row wrapping");
    std::array<std::uint8_t, kEncoded> encoded{};
    board.encode(encoded.data());
    check(encoded[224] == 0 && encoded[225 + 224] == 1, "side-to-move tensor order");
    check(Board::from_planes(encoded, Color::White).at(224) == Color::Black, "encoded round trip");

    encoded.fill(0);
    for (int action : {106, 107, 108, 110, 111}) encoded[action] = 1;
    board = Board::from_planes(encoded, Color::Black);
    check(board.winning_moves(Color::Black).contains(109), "long line candidate");
    check(board.play(109) && board.outcome_for(Color::White) == -1, "six in a row wins");
    check(board.legal_moves().empty() && !board.play(0), "terminal position disallows moves");
    board.encode(encoded.data());
    check(Board::from_planes(encoded, Color::White).outcome_for(Color::Black) == 1, "snapshot detects a win");

    encoded.fill(0);
    for (int a = 0; a < kActions; ++a) {
        if (a != 224) encoded[((a / 15 + 2 * (a % 15)) % 4 < 2 ? 1 : 0) * kActions + a] = 1;
    }
    board = Board::from_planes(encoded, Color::White);
    check(board.play(224) && board.outcome_for(Color::Black) == 0, "full board without five is a draw");

    std::mt19937 random(42);
    for (int game = 0; game < 65; ++game) {
        board = Board{};
        while (!board.is_terminal()) {
            auto legal = board.legal_moves();
            const auto black_wins = board.winning_moves(Color::Black);
            const auto white_wins = board.winning_moves(Color::White);
            const int selected = static_cast<int>(random() % legal.size());
            int action = -1;
            for (int index = 0, a; (a = legal.pop_first()) >= 0; ++index) {
                check(black_wins.contains(a) == reference_win(board, a, Color::Black), "black winning mask");
                check(white_wins.contains(a) == reference_win(board, a, Color::White), "white winning mask");
                if (index == selected) action = a;
            }
            const Color player = board.to_play();
            const bool wins = reference_win(board, action, player);
            check(board.play(action), "playing a legal action");
            check((board.outcome_for(player) == 1) == wins, "incremental win result");
        }
    }
    std::cout << "board tests passed\n";
}
