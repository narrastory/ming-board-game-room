"""MingNet: the Ming-Reversi policy-value network (838,998 parameters, 1.7 MB in FP16).

Input  uint8 [B,4,8,8], from the side to move: own discs, opponent discs, own legal moves,
       opponent legal moves. Six global scalars (empties, parity, both mobilities, both disc
       counts) are computed inside the network.
Trunk  layout "clcalclca" at width 80:
         c  ConvBlock       two 3x3 convolutions with GroupNorm and global-pooling bias
         l  LineMixBlock    mixing along the 4 x 15 Othello lines (rows, columns, diagonals)
         a  AttentionBlock  full-board self-attention with D4-shared relative position bias
Heads  policy logits [B,64] (illegal moves masked), win/draw/loss logits [B,3],
       final disc difference / 64 [B], final ownership [B,64].
"""

from typing import NamedTuple

import numpy as np
import torch
from torch import Tensor, nn
from torch.nn import functional as F

PLANES = 4

# The eight board symmetries (D4): destination square j of symmetry s reads source square GATHER[s, j].
_grid = np.arange(64, dtype=np.int64).reshape(8, 8)
GATHER = np.stack([view.ravel() for k in range(4) for view in
                   (np.rot90(_grid, k), np.fliplr(np.rot90(_grid, k)))])
# Random odd multipliers hash a position to one symmetry, deterministically.
_HASH = np.random.default_rng(0x5EED).integers(1, 2**31, size=(2, 64)) | 1


class Output(NamedTuple):
    logits: Tensor      # [B,64], illegal moves masked
    wdl: Tensor         # [B,3] logits for loss, draw, win of the side to move
    score: Tensor       # [B] predicted final disc difference / 64
    ownership: Tensor   # [B,64] predicted final owner, +1 own, -1 opponent

    def value(self) -> Tensor:
        """Expected result for the side to move, P(win) - P(loss), in [-1, 1]."""
        p = self.wdl.float().softmax(-1)
        return p[:, 2] - p[:, 0]


def relative_position_classes() -> Tensor:
    """[64,64] class of each square pair: (|dr|, |dc|) up to symmetry, 36 classes."""
    square = torch.arange(64)
    coords = torch.stack((square // 8, square % 8), dim=-1)
    dr, dc = (coords[:, None] - coords[None, :]).abs().unbind(-1)
    hi, lo = torch.maximum(dr, dc), torch.minimum(dr, dc)
    return hi * (hi + 1) // 2 + lo


def global_features(states: Tensor) -> Tensor:
    """[B,6]: empties, parity, own/opponent mobility, own/opponent discs (scaled)."""
    counts = states.flatten(2).sum(-1, dtype=torch.float32)
    empties = 64 - counts[:, 0] - counts[:, 1]
    return torch.stack((empties / 60, empties.remainder(2), counts[:, 2] / 16, counts[:, 3] / 16,
                        counts[:, 0] / 64, counts[:, 1] / 64), dim=-1)


def norm_groups(width: int) -> int:
    """Largest divisor of width with at least 16 channels per group."""
    return max(g for g in range(1, max(1, width // 16) + 1) if width % g == 0)


class PoolBias(nn.Module):
    """Global pooling: the board-wide mean and max of every channel bias all squares."""
    def __init__(self, width):
        super().__init__()
        self.linear = nn.Linear(2 * width, width)

    def forward(self, x: Tensor) -> Tensor:
        pooled = torch.cat((x.mean((2, 3)), x.amax((2, 3))), dim=1)
        return x + self.linear(pooled)[:, :, None, None]


class ConvBlock(nn.Module):
    """Residual block: conv3x3 - GroupNorm - ReLU - global pooling bias - conv3x3 - GroupNorm."""
    def __init__(self, width):
        super().__init__()
        groups = norm_groups(width)
        self.conv1 = nn.Conv2d(width, width, 3, padding=1, bias=False)
        self.norm1 = nn.GroupNorm(groups, width)
        self.pool = PoolBias(width)
        self.conv2 = nn.Conv2d(width, width, 3, padding=1, bias=False)
        self.norm2 = nn.GroupNorm(groups, width)

    def forward(self, x: Tensor) -> Tensor:
        y = self.pool(F.relu(self.norm1(self.conv1(x))))
        return F.relu(x + self.norm2(self.conv2(y)))


class AttentionBlock(nn.Module):
    """Pre-norm transformer block over the 64 squares.

    Each head adds a learned bias per relative-position class (36 classes of (|dr|, |dc|)), so
    the bias is identical under all eight board symmetries; it also separates same-row/column
    pairs (k, 0) and same-diagonal pairs (k, k) from all others."""
    def __init__(self, width, heads, mlp_ratio=2):
        super().__init__()
        self.heads = heads
        self.norm1 = nn.LayerNorm(width)
        self.qkv = nn.Linear(width, 3 * width)
        self.projection = nn.Linear(width, width)
        self.relative_bias = nn.Parameter(torch.zeros(heads, 36))
        self.register_buffer("offset_class", relative_position_classes(), persistent=False)
        self.norm2 = nn.LayerNorm(width)
        self.mlp = nn.Sequential(nn.Linear(width, mlp_ratio * width), nn.GELU(),
                                 nn.Linear(mlp_ratio * width, width))

    def forward(self, features: Tensor) -> Tensor:
        batch, width = features.shape[:2]
        tokens = features.flatten(2).transpose(1, 2)
        qkv = self.qkv(self.norm1(tokens)).reshape(batch, 64, 3, self.heads, width // self.heads)
        q, k, v = qkv.permute(2, 0, 3, 1, 4).unbind(0)
        bias = self.relative_bias[:, self.offset_class].to(q.dtype)
        attended = F.scaled_dot_product_attention(q, k, v, attn_mask=bias)
        tokens = tokens + self.projection(attended.transpose(1, 2).reshape(batch, 64, width))
        tokens = tokens + self.mlp(self.norm2(tokens))
        return tokens.transpose(1, 2).reshape(batch, width, 8, 8)


def line_tables():
    """The 60 Othello lines: 4 directions x 15 lines x 8 positions, padded with square 64.

    Returns (gather [480] into a 65-square board, inverse [4,64] from squares into the 480 slots)."""
    gather = np.full((4, 15, 8), 64, dtype=np.int64)
    inverse = np.zeros((4, 64), dtype=np.int64)
    lines = {0: [[(r, c) for c in range(8)] for r in range(8)],                                   # rows
             1: [[(r, c) for r in range(8)] for c in range(8)],                                   # columns
             2: [[(r, r - d) for r in range(8) if 0 <= r - d < 8] for d in range(-7, 8)],         # diagonals
             3: [[(r, s - r) for r in range(8) if 0 <= s - r < 8] for s in range(15)]}            # anti-diagonals
    for d, ls in lines.items():
        for i, line in enumerate(ls):
            for p, (r, c) in enumerate(line):
                gather[d, i, p] = r * 8 + c
                inverse[d, r * 8 + c] = (d * 15 + i) * 8 + p
    return torch.from_numpy(gather.reshape(-1)), torch.from_numpy(inverse)


class LineMixBlock(nn.Module):
    """Token mixing along rows, columns and both diagonals, where Othello discs flip.

    Channels are split into 8 groups; each group owns a learned 8x8 position-mixing matrix per
    direction, so one block passes information along a whole line. The four directional results
    are merged by a 1x1 convolution (plus global pooling bias), followed by a channel MLP."""
    def __init__(self, width, groups=8, mlp_ratio=2):
        super().__init__()
        self.groups = groups
        gather, inverse = line_tables()
        self.register_buffer("gather_index", gather, persistent=False)
        self.register_buffer("inverse_index", inverse, persistent=False)
        self.norm1 = nn.GroupNorm(norm_groups(width), width)
        self.mix = nn.Parameter(torch.eye(8).repeat(4, groups, 1, 1))
        self.direction = nn.Conv2d(4 * width, width, 1)
        self.pool = PoolBias(width)
        self.norm2 = nn.GroupNorm(norm_groups(width), width)
        self.mlp = nn.Sequential(nn.Conv2d(width, mlp_ratio * width, 1), nn.GELU(),
                                 nn.Conv2d(mlp_ratio * width, width, 1))
        self.dense_index = None  # set by export: switches to the MatMul form below

    def dense_index_map(self) -> Tensor:
        """int16 [4,64,64]: row of the [4*65, groups] padded mix table for every square pair."""
        g = self.gather_index.view(4, 15, 8).cpu()
        idx = torch.full((4, 65, 65), 64, dtype=torch.int16)
        for d in range(4):
            for line in g[d]:
                for p in range(8):
                    for q in range(8):
                        if line[p] < 64 and line[q] < 64:
                            idx[d, line[p], line[q]] = p * 8 + q
        idx = idx[:, :64, :64].contiguous()
        return idx + 65 * torch.arange(4, dtype=torch.int16).view(4, 1, 1)

    def forward(self, x: Tensor) -> Tensor:
        b, c = x.shape[:2]
        if self.dense_index is not None:
            # Same computation as dense 64x64 matrices built in-graph: fast in ONNX runtimes.
            pad = torch.cat((self.mix.flatten(2), self.mix.new_zeros(4, self.groups, 1)), dim=2)
            rows = pad.transpose(1, 2).reshape(4 * 65, self.groups)
            dense = rows[self.dense_index.long()].view(4, 64, 64, self.groups).permute(0, 3, 1, 2)
            y = self.norm1(x).reshape(b, 1, self.groups, c // self.groups, 64)
            y = (y @ dense.to(y.dtype)[None]).reshape(b, 4 * c, 8, 8)
        else:
            y = self.norm1(x).flatten(2)
            y = torch.cat((y, y.new_zeros(b, c, 1)), dim=2)[:, :, self.gather_index]       # [B,C,480]
            y = y.reshape(b, self.groups, c // self.groups, 4, 15, 8).permute(3, 1, 0, 2, 4, 5)
            y = y.reshape(4, self.groups, -1, 8) @ self.mix.to(y.dtype)                    # [4,G,N,8]
            y = y.reshape(4, self.groups, b, c // self.groups, 15 * 8).permute(2, 1, 3, 0, 4)
            y = y.reshape(b, c, 4 * 120)[:, :, self.inverse_index.flatten()]              # [B,C,256]
            y = y.reshape(b, c, 4, 64).transpose(1, 2).reshape(b, 4 * c, 8, 8)
        x = x + self.pool(self.direction(F.gelu(y)))
        return x + self.mlp(self.norm2(x))


class MingNet(nn.Module):
    def __init__(self, width=80, layout="clcalclca", heads=4):
        super().__init__()
        self.config = {"width": width, "layout": layout, "heads": heads}
        self.symmetry = True  # evaluate each search leaf under a position-hashed board symmetry
        self.stem = nn.Conv2d(PLANES, width, 3, padding=1, bias=False)
        self.scalars = nn.Linear(6, width)
        self.stem_norm = nn.GroupNorm(norm_groups(width), width)
        blocks = {"c": lambda: ConvBlock(width), "l": lambda: LineMixBlock(width),
                  "a": lambda: AttentionBlock(width, heads)}
        self.trunk = nn.Sequential(*[blocks[c]() for c in layout])
        self.policy = nn.Sequential(nn.Conv2d(width, width // 2, 1), nn.ReLU(), nn.Conv2d(width // 2, 1, 1))
        self.ownership = nn.Conv2d(width, 1, 1)
        self.value = nn.Sequential(nn.Linear(2 * width + 6, width), nn.ReLU())
        self.wdl = nn.Linear(width, 3)
        self.score = nn.Linear(width, 1)

    def forward(self, states: Tensor) -> Output:
        """Heads for live positions; the side to move must have a legal move."""
        legal = states[:, 2].flatten(1).bool()
        dtype = self.stem.weight.dtype
        scalars = global_features(states)
        x = self.stem(states.to(dtype)) + self.scalars(scalars.to(dtype))[:, :, None, None]
        x = self.trunk(F.relu(self.stem_norm(x)))
        logits = self.policy(x).flatten(1)
        logits = logits.masked_fill(~legal, torch.finfo(logits.dtype).min)
        pooled = torch.cat((x.mean((2, 3)), x.amax((2, 3)), scalars.to(dtype)), dim=1)
        hidden = self.value(pooled)
        return Output(logits, self.wdl(hidden), torch.tanh(self.score(hidden)).squeeze(-1),
                      torch.tanh(self.ownership(x)).flatten(1))

    @torch.inference_mode()
    def predict_live(self, encoded: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Search callback: priors [B,64] and values [B] for encoded non-terminal positions."""
        device = self.stem.weight.device
        x = torch.from_numpy(encoded).to(device)
        order = None
        if self.symmetry and len(encoded):
            flat = encoded[:, :2].reshape(len(encoded), 2, 64).astype(np.int64)
            sym = ((flat * _HASH).sum((1, 2)) >> 7) & 7
            order = torch.from_numpy(GATHER[sym]).to(device)
            x = x.flatten(2).gather(2, order[:, None].expand(-1, PLANES, -1)).reshape_as(x)
        out = self(x)
        priors = out.logits.float().softmax(-1)
        if order is not None:
            priors = torch.empty_like(priors).scatter_(1, order, priors)
        return priors.cpu().numpy(), out.value().cpu().numpy()
