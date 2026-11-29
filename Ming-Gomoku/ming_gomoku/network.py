"""GomokuNet: policy-value network for 15x15 freestyle Gomoku.

Input: [B, 2, 15, 15] binary planes for the side to move and its opponent.
Action indices are row * 15 + col. The outcome order matches fs15x: win, loss, draw.
"""

import math
from typing import NamedTuple

import numpy as np
import torch
from torch import Tensor, nn
from torch.nn import functional as F


BOARD_SIZE = 15
NUM_ACTIONS = BOARD_SIZE * BOARD_SIZE
WINDOW_SIZE = 5


class GomokuOutput(NamedTuple):
    logits: Tensor    # [B, 225], occupied cells masked
    outcomes: Tensor  # [B, 3], win/loss/draw logits for the side to move

    def value(self) -> Tensor:
        """Return P(win) - P(loss) for each position."""
        probabilities = self.outcomes.float().softmax(dim=-1)
        return probabilities[:, 0] - probabilities[:, 1]


def _occupied(states: Tensor) -> Tensor:
    return states.ne(0).any(dim=1).flatten(1)


def _relative_position_indices(size: int) -> Tensor:
    squares = torch.arange(size * size)
    coords = torch.stack((squares // size, squares % size), dim=-1)
    dr, dc = (coords[:, None] - coords[None, :]).abs().unbind(dim=-1)
    hi, lo = torch.maximum(dr, dc), torch.minimum(dr, dc)
    return hi * (hi + 1) // 2 + lo


def _window_layout(shift: int) -> tuple[Tensor, Tensor, Tensor]:
    windows_per_axis = BOARD_SIZE // WINDOW_SIZE
    grid = torch.arange(NUM_ACTIONS).reshape(BOARD_SIZE, BOARD_SIZE)
    rolled = grid.roll(shifts=(-shift, -shift), dims=(0, 1))
    windows = (
        rolled.reshape(windows_per_axis, WINDOW_SIZE, windows_per_axis, WINDOW_SIZE)
        .permute(0, 2, 1, 3)
        .reshape(-1, WINDOW_SIZE * WINDOW_SIZE)
    )
    order = windows.flatten()
    # Rolled neighbours can be on opposite sides of the original board.
    rows, cols = windows // BOARD_SIZE, windows % BOARD_SIZE
    row_gap = (rows[:, :, None] - rows[:, None, :]).abs()
    col_gap = (cols[:, :, None] - cols[:, None, :]).abs()
    wrap_mask = (row_gap >= WINDOW_SIZE) | (col_gap >= WINDOW_SIZE)
    return order, order.argsort(), wrap_mask


def _feed_forward(width: int) -> nn.Sequential:
    return nn.Sequential(nn.Linear(width, 2 * width), nn.GELU(), nn.Linear(2 * width, width))


class _LineBlock(nn.Module):
    """Mix along four board directions, then combine channels at each square."""

    def __init__(self, width: int):
        super().__init__()
        self.width = width
        self.norm = nn.LayerNorm(width)
        self.kernel = nn.Parameter(torch.empty(width, 1, 9))
        nn.init.kaiming_uniform_(self.kernel, a=math.sqrt(5))
        taps = torch.arange(9)
        positions = torch.stack((36 + taps, 9 * taps + 4, 10 * taps, 8 * taps + 8))
        positions = positions.repeat_interleave(width // 4, dim=0).unsqueeze(1)
        self.register_buffer("kernel_positions", positions, persistent=False)
        self.projection = nn.Linear(width, width)
        self.mlp_norm = nn.LayerNorm(width)
        self.mlp = _feed_forward(width)

    def forward(self, tokens: Tensor) -> Tensor:
        batch = tokens.shape[0]
        board = self.norm(tokens).transpose(1, 2).reshape(batch, self.width, BOARD_SIZE, BOARD_SIZE)
        # Only the nine taps in each channel's assigned direction are trainable.
        kernel = self.kernel.new_zeros(self.width, 1, 81)
        kernel = kernel.scatter(2, self.kernel_positions, self.kernel).reshape(self.width, 1, 9, 9)
        lines = F.conv2d(board, kernel, padding=4, groups=self.width)
        tokens = tokens + self.projection(F.gelu(lines.flatten(2).transpose(1, 2)))
        return tokens + self.mlp(self.mlp_norm(tokens))


class _AttentionBlock(nn.Module):
    """Pre-norm attention on windows or the whole board, with D4-shared position bias."""

    def __init__(self, width: int, heads: int, size: int, shift: int = 0):
        super().__init__()
        self.heads = heads
        self.head_width = width // heads
        self.tokens_per_window = size * size
        self.window_count = NUM_ACTIONS // self.tokens_per_window
        self.norm = nn.LayerNorm(width)
        self.qkv = nn.Linear(width, 3 * width)
        self.projection = nn.Linear(width, width)
        self.relative_bias = nn.Parameter(torch.zeros(heads, size * (size + 1) // 2))
        self.register_buffer("relative_indices", _relative_position_indices(size), persistent=False)
        order, restore, wrap_mask = _window_layout(shift) if size == WINDOW_SIZE else (None, None, None)
        self.register_buffer("window_order", order, persistent=False)
        self.register_buffer("restore_order", restore, persistent=False)
        self.register_buffer("wrap_mask", wrap_mask if shift else None, persistent=False)
        self.mlp_norm = nn.LayerNorm(width)
        self.mlp = _feed_forward(width)

    def forward(self, tokens: Tensor) -> Tensor:
        batch, _, width = tokens.shape
        window_batch = batch * self.window_count
        n = self.tokens_per_window
        normalized = self.norm(tokens)
        if self.window_order is not None:
            normalized = normalized.index_select(1, self.window_order)
        windows = normalized.reshape(window_batch, n, width)
        qkv = self.qkv(windows).reshape(window_batch, n, 3, self.heads, self.head_width)
        q, k, v = qkv.permute(2, 0, 3, 1, 4).unbind(dim=0)

        bias = self.relative_bias[:, self.relative_indices].to(q.dtype)
        if self.wrap_mask is not None:
            bias = bias.unsqueeze(0).masked_fill(self.wrap_mask.unsqueeze(1), -torch.inf)
            bias = bias.unsqueeze(0).expand(batch, -1, -1, -1, -1)
            bias = bias.reshape(window_batch, self.heads, n, n)
        attended = F.scaled_dot_product_attention(q, k, v, attn_mask=bias)
        attended = attended.transpose(1, 2).reshape(batch, NUM_ACTIONS, width)
        if self.restore_order is not None:
            attended = attended.index_select(1, self.restore_order)
        tokens = tokens + self.projection(attended)
        return tokens + self.mlp(self.mlp_norm(tokens))


class GomokuNet(nn.Module):
    """Three stages of line mixing, window attention, and full-board attention."""

    def __init__(self, width: int = 128, heads: int = 4):
        super().__init__()
        if width <= 0 or heads <= 0 or width % 4 or width % heads:
            raise ValueError("width must be positive and divisible by 4 and by the number of heads")

        self.stem = nn.Conv2d(2, width, kernel_size=3, padding=1)
        blocks = []
        for _ in range(3):
            blocks.extend((
                _LineBlock(width),
                _AttentionBlock(width, heads, WINDOW_SIZE),
                _AttentionBlock(width, heads, WINDOW_SIZE, shift=WINDOW_SIZE // 2),
                _AttentionBlock(width, heads, BOARD_SIZE),
            ))
        self.trunk = nn.Sequential(*blocks)
        self.norm = nn.LayerNorm(width)
        self.policy = nn.Sequential(nn.Linear(width, width // 2), nn.GELU(), nn.Linear(width // 2, 1))
        self.outcome = nn.Sequential(nn.Linear(2 * width, width), nn.GELU(), nn.Linear(width, 3))

    def forward(self, states: Tensor) -> GomokuOutput:
        """Return masked policy and outcome logits for a batch of encoded positions."""
        if states.ndim != 4 or states.shape[1:] != (2, BOARD_SIZE, BOARD_SIZE):
            raise ValueError("states must have shape [B, 2, 15, 15]")

        features = self.stem(states.to(dtype=self.stem.weight.dtype))
        tokens = self.norm(self.trunk(features.flatten(2).transpose(1, 2)))
        logits = self.policy(tokens).squeeze(-1)
        # A finite sentinel also permits soft-label cross entropy on sparse targets.
        logits = logits.masked_fill(_occupied(states), torch.finfo(logits.dtype).min)
        pooled = torch.cat((tokens.mean(dim=1), tokens.amax(dim=1)), dim=-1)
        return GomokuOutput(logits, self.outcome(pooled))

    @torch.inference_mode()
    def predict_live(self, encoded: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """MCTS callback returning float32 priors [B, 225] and values [B]."""
        states = torch.from_numpy(np.ascontiguousarray(encoded)).to(self.stem.weight.device)
        output = self(states)
        priors = output.logits.float().softmax(dim=-1).masked_fill(_occupied(states), 0.0)
        return priors.cpu().numpy(), output.value().cpu().numpy()
