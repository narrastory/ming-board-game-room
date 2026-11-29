"""Replay 490 archived arena games and check every move and final adjudication against the rules."""

import gzip
import json
from pathlib import Path
import unittest

from ming_xiangqi.rules import Position

GAMES = Path(__file__).resolve().parent / "data" / "arena-games.jsonl.gz"


def archived_games():
    with gzip.open(GAMES, "rt", encoding="utf-8") as source:
        return [json.loads(line) for line in source]


class ArchivedGameTests(unittest.TestCase):
    def test_replay_matches_recorded_results(self):
        games = archived_games()
        self.assertEqual(len(games), 490)
        for game in games:
            position = Position.start()
            for move in game["opening_moves"] + game["moves"]:
                legal, outcome = position.rules()
                self.assertIsNone(outcome, game["id"])
                self.assertIn(move, legal, game["id"])
                position = position.play(move)
            self.assertEqual(position.fen, game["final_fen"], game["id"])
            value = game["outcome"]["red_value"]
            if value is not None:
                expected = (value * (-1 if position.black else 1), game["outcome"]["cause"])
                self.assertEqual(position.rules()[1], expected, game["id"])


if __name__ == "__main__":
    unittest.main()
