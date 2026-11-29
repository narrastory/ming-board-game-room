"""QuoridorNet: the 5R+5T policy-value network for standard 9x9 Quoridor (native board encoding)."""

import math
from typing import NamedTuple

import torch
from torch import Tensor, nn
from torch.nn import functional as F

BOARD_SIDE = 9
SQUARES = BOARD_SIDE**2
PLANES = 8
SCALARS = 2
WIDTH = 64
HEADS = 4
DISTANCE_BUCKETS = 26


class Output(NamedTuple):
    policy_logits: Tensor  # [B, 209], canonical actions
    wdl_logits: Tensor  # [B, 3], win, draw, loss for the current player

    def value(self) -> Tensor:
        probabilities = self.wdl_logits.float().softmax(dim=-1)
        return probabilities[:, 0] - probabilities[:, 2]


def _pooled(board: Tensor) -> Tensor:
    return torch.cat((board.mean(dim=(2, 3)), board.amax(dim=(2, 3))), dim=1)


class ResidualBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(WIDTH, WIDTH, 3, padding=1, bias=False)
        self.norm1 = nn.BatchNorm2d(WIDTH)
        self.pool = nn.Linear(2 * WIDTH, WIDTH)
        self.conv2 = nn.Conv2d(WIDTH, WIDTH, 3, padding=1, bias=False)
        self.norm2 = nn.BatchNorm2d(WIDTH)

    def forward(self, board: Tensor) -> Tensor:
        features = F.relu(self.norm1(self.conv1(board)))
        features = features + self.pool(_pooled(features))[:, :, None, None]
        return F.relu(board + self.norm2(self.conv2(features)))


class TransformerBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm1 = nn.LayerNorm(WIDTH)
        self.qkv = nn.Linear(WIDTH, 3 * WIDTH)
        self.project = nn.Linear(WIDTH, WIDTH)
        self.geometry_bias = nn.Embedding(17 * 9, HEADS)
        self.graph_bias = nn.Embedding(DISTANCE_BUCKETS, HEADS)
        self.norm2 = nn.LayerNorm(WIDTH)
        self.ffn = nn.Sequential(nn.Linear(WIDTH, 2 * WIDTH), nn.GELU(), nn.Linear(2 * WIDTH, WIDTH))
        nn.init.zeros_(self.geometry_bias.weight)
        nn.init.zeros_(self.graph_bias.weight)

    def forward(self, board: Tensor, offsets: Tensor, distances: Tensor) -> Tensor:
        batch = board.shape[0]
        tokens = board.flatten(2).transpose(1, 2)
        qkv = self.qkv(self.norm1(tokens)).reshape(batch, SQUARES, 3, HEADS, WIDTH // HEADS)
        query, key, value = qkv.permute(2, 0, 3, 1, 4).unbind(0)
        geo = self.geometry_bias(offsets).permute(2, 0, 1)
        graph = self.graph_bias(distances).permute(0, 3, 1, 2)
        scale = (WIDTH // HEADS) ** -0.5
        scores = (query @ key.transpose(-2, -1)) * scale + geo.to(query.dtype) + graph.to(query.dtype)
        attended = (scores.softmax(dim=-1) @ value).transpose(1, 2).reshape(batch, SQUARES, WIDTH)
        tokens = tokens + self.project(attended)
        tokens = tokens + self.ffn(self.norm2(tokens))
        return tokens.transpose(1, 2).reshape(batch, WIDTH, BOARD_SIDE, BOARD_SIDE)


class QuoridorNet(nn.Module):
    """Fixed 5R+5T trunk. Inputs are planes [B,8,9,9], scalars [B,2], buckets [B,81,81]."""

    def __init__(self):
        super().__init__()
        self.stem = nn.Conv2d(PLANES, WIDTH, 3, padding=1, bias=False)
        self.scalars = nn.Linear(SCALARS, WIDTH)
        self.norm = nn.BatchNorm2d(WIDTH)
        self.trunk = nn.ModuleList(
            ResidualBlock() if kind == "R" else TransformerBlock() for kind in "RRTRTRTRTT"
        )
        self.move_head = nn.Sequential(nn.Conv2d(WIDTH, 32, 1), nn.ReLU(), nn.Conv2d(32, 1, 1))
        self.wall_head = nn.Sequential(nn.Conv2d(WIDTH, 32, 2), nn.ReLU(), nn.Conv2d(32, 2, 1))
        self.value_head = nn.Sequential(nn.Linear(4 * WIDTH + SCALARS, 128), nn.ReLU(), nn.Linear(128, 3))
        for head in (self.move_head, self.wall_head):
            nn.init.normal_(head[-1].weight, std=0.01)
            nn.init.zeros_(head[-1].bias)
        nn.init.constant_(self.move_head[-1].bias, math.log(128 / 3))

        squares = torch.arange(SQUARES)
        row, col = squares // BOARD_SIDE, squares % BOARD_SIDE
        offsets = (row[None, :] - row[:, None] + 8) * 9 + (col[None, :] - col[:, None]).abs()
        self.register_buffer("offsets", offsets, persistent=False)

    def forward(self, planes: Tensor, scalars: Tensor, distances: Tensor) -> Output:
        dtype = self.stem.weight.dtype
        scalars = scalars.to(dtype=dtype)
        board = self.stem(planes.to(dtype=dtype)) + self.scalars(scalars)[:, :, None, None]
        board = F.relu(self.norm(board))
        distances = distances.long()
        for block in self.trunk:
            if isinstance(block, ResidualBlock):
                board = block(board)
            else:
                board = block(board, self.offsets, distances)

        logits = torch.cat((self.move_head(board).flatten(1), self.wall_head(board).flatten(1)), dim=1)
        pawn_squares = planes[:, :2].flatten(2).argmax(dim=2)
        pawn_features = board.flatten(2).gather(2, pawn_squares[:, None, :].expand(-1, WIDTH, -1))
        pooled = torch.cat((_pooled(board), pawn_features[:, :, 0], pawn_features[:, :, 1], scalars), dim=1)
        return Output(logits, self.value_head(pooled))

    @torch.inference_mode()
    def predict_live(self, planes, scalars, distances):
        """Native search callback returning canonical logits [B,209] and current-player values [B]."""
        if self.training:
            raise RuntimeError("call model.eval() before using it for search")
        device = self.stem.weight.device
        result = self(*(torch.as_tensor(array, device=device) for array in (planes, scalars, distances)))
        return result.policy_logits.float().cpu().numpy(), result.value().cpu().numpy()
