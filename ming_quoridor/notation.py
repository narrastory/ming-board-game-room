"""Text notation for the 209 engine actions.

Pawn moves use the destination square, ``a9``..``i1`` (row 0 is rank 9, the north edge).
Walls use their 8x8 anchor plus ``h`` or ``v``, e.g. ``e6h``.

    0..80    pawn destination, 9 * row + col
    81..144  horizontal wall, 81 + 8 * row + col
    145..208 vertical wall, 145 + 8 * row + col
"""

import re


def action_index(move: str) -> int:
    """'e8' -> pawn action, 'e6h' / 'e6v' -> wall action."""
    if not isinstance(move, str):
        raise ValueError(f"invalid move notation: {move!r}")
    if re.fullmatch(r"[a-i][1-9]", move):
        return (9 - int(move[1])) * 9 + ord(move[0]) - ord("a")
    if re.fullmatch(r"[a-h][1-8][hv]", move):
        base = 81 if move[2] == "h" else 145
        return base + (8 - int(move[1])) * 8 + ord(move[0]) - ord("a")
    raise ValueError(f"invalid move notation: {move!r}")


def action_name(action: int) -> str:
    """Inverse of :func:`action_index`."""
    if not 0 <= action < 209:
        raise ValueError(f"invalid action: {action!r}")
    if action < 81:
        row, col = divmod(action, 9)
        return f"{chr(97 + col)}{9 - row}"
    base, suffix = (81, "h") if action < 145 else (145, "v")
    row, col = divmod(action - base, 8)
    return f"{chr(97 + col)}{8 - row}{suffix}"


__all__ = ["action_index", "action_name"]
