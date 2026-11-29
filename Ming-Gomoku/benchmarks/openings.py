"""The 12 Gomocup 2026 freestyle 15x15 openings (openings_freestyle15_piskvork.txt), in file order.

Each opening is a tuple of Piskvork (x, y) offsets from the board centre, black first. They are
converted to row-major action indices with action = (7 - y) * 15 + (7 + x); H8 (the centre) is 112.
Source: https://gomocup.org/static/tournaments/2026/results/gomocup2026results.zip
"""

GOMOCUP_2026_FREESTYLE15 = (
    ((4, 6), (1, 5), (0, 3)),
    ((-1, 6), (-1, 3), (-3, 1), (-6, 1), (-4, 5)),
    ((0, 0), (1, -1), (3, 2), (-1, -1), (3, -1)),
    ((0, 0), (0, -1), (1, -3), (2, -1), (2, 1)),
    ((0, 0), (0, -1), (0, -3), (1, -3), (2, -1)),
    ((0, 0), (0, -1), (3, -3), (2, -2), (0, -2)),
    ((6, 6), (4, 4), (6, 2), (2, 4), (3, 2), (5, 4), (3, 4)),
    ((0, 0), (0, -1), (3, -1), (1, 1), (-2, -1)),
    ((5, 5), (6, 4), (7, 3), (7, 2), (6, 1), (5, 0), (4, 1), (3, 3), (3, 4), (3, 1), (1, 2)),
    ((0, 0), (1, -1), (3, -2), (3, -1), (4, 2)),
    ((0, 0), (1, -1), (3, 1), (1, 1), (-2, 0)),
    ((0, 0), (1, -1), (3, 0), (2, 1), (-1, 2)),
)


def to_actions(opening):
    return tuple((7 - y) * 15 + (7 + x) for x, y in opening)


OPENINGS = tuple(to_actions(opening) for opening in GOMOCUP_2026_FREESTYLE15)
# (row, col) form used by the opening-book screener.
OPENING_COORDS = tuple(tuple((7 - y, 7 + x) for x, y in opening) for opening in GOMOCUP_2026_FREESTYLE15)
