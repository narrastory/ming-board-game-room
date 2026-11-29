"""Policy/value Transformer for Xiangqi and the Px0 2,062-move action table."""

from dataclasses import asdict, dataclass
import json
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F
from safetensors import safe_open
from safetensors.torch import load_file, save_file


ACTION_COUNT = 2062
MODEL_MAX_BYTES = 12_000_000
DEFAULT_WEIGHTS = Path(__file__).resolve().parent / "weights" / "ming-xiangqi-v1.safetensors"


def action_table():
    """The 2,062 (source, target) square pairs of Px0, ordered by source then target, file first.

    Squares are numbered ``rank * 9 + file`` from the side to move's point of view (a0 = 0, i9 = 89).
    """
    coords = [(file, rank) for file in range(9) for rank in range(10)]
    advisors = {(3, 0), (5, 0), (4, 1), (3, 2), (5, 2)}
    elephants = {(0, 2), (2, 0), (2, 4), (4, 2), (6, 0), (6, 4), (8, 2)}
    moves = []
    for src in coords:
        for dst in coords:
            dx, dy = abs(src[0] - dst[0]), abs(src[1] - dst[1])
            straight = dx + dy > 0 and dx * dy == 0
            horse = dx * dy == 2
            advisor = dx == dy == 1 and src in advisors and dst in advisors
            elephant = dx == dy == 2 and src in elephants and dst in elephants
            if straight or horse or advisor or elephant:
                moves.append((src[1] * 9 + src[0], dst[1] * 9 + dst[0]))
    assert len(moves) == ACTION_COUNT
    return moves


def mirror_indices(device):
    """Square and action permutations for a left-right reflection of the board."""
    squares = torch.arange(90).reshape(10, 9).flip(1).flatten()
    reflection = squares.tolist()
    moves = action_table()
    move_index = {move: index for index, move in enumerate(moves)}
    actions = torch.tensor([move_index[reflection[src], reflection[dst]] for src, dst in moves])
    assert torch.equal(actions[actions], torch.arange(ACTION_COUNT))
    return squares.to(device), actions.to(device)


@dataclass
class Batch:
    """Network input (and optional training targets).

    pieces:      uint8 [B, frames, 90], piece codes 0-14 from the side to move's view
    repetitions: uint8 [B, frames], whether each frame repeats an earlier position
    rules:       float32 [B, 3], (black to move, current position repeated, no-capture plies / 119)
    policy:      float32 [B, 2062] target probabilities, -1 for non-candidates (training only)
    outcome:     float32 [B, 3] win/draw/loss target (training only)
    """
    pieces: torch.Tensor
    repetitions: torch.Tensor
    rules: torch.Tensor
    policy: torch.Tensor
    outcome: torch.Tensor

    def take(self, index):
        return Batch(self.pieces[index], self.repetitions[index], self.rules[index],
                     self.policy[index], self.outcome[index])

    def to(self, device):
        return Batch(*(tensor.to(device) for tensor in
                       (self.pieces, self.repetitions, self.rules, self.policy, self.outcome)))

    def mirror(self, mirrored, squares, actions):
        pieces = torch.where(mirrored[:, None, None], self.pieces[..., squares], self.pieces)
        policy = torch.where(mirrored[:, None], self.policy[:, actions], self.policy)
        return Batch(pieces, self.repetitions, self.rules, policy, self.outcome)


@dataclass(frozen=True)
class ModelConfig:
    relative: bool
    history: bool
    width: int = 192
    heads: int = 6
    layers: int = 10
    ffn_width: int = 352
    policy_width: int = 64


class TransformerBlock(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        self.heads = cfg.heads
        self.head_width = cfg.width // cfg.heads
        self.norm1 = nn.LayerNorm(cfg.width)
        self.qkv = nn.Linear(cfg.width, 3 * cfg.width)
        self.output = nn.Linear(cfg.width, cfg.width)
        self.norm2 = nn.LayerNorm(cfg.width)
        self.ffn = nn.Sequential(nn.Linear(cfg.width, cfg.ffn_width),
                                 nn.GELU(approximate="tanh"),
                                 nn.Linear(cfg.ffn_width, cfg.width))
        self.relative_bias = nn.Parameter(torch.zeros(cfg.heads, 323)) if cfg.relative else None

    def forward(self, tokens, offsets):
        batch, squares, width = tokens.shape
        qkv = self.qkv(self.norm1(tokens))
        q, k, v = qkv.reshape(batch, squares, 3, self.heads, self.head_width).permute(2, 0, 3, 1, 4)
        # Padding the bias stride keeps the 90-column mask compatible with fused attention.
        bias = None
        if self.relative_bias is not None:
            bias = self.relative_bias[:, offsets].to(q.dtype)
            bias = F.pad(bias, (0, 6))[..., :90].unsqueeze(0)
        attention = F.scaled_dot_product_attention(q, k, v, attn_mask=bias)
        tokens = tokens + self.output(attention.transpose(1, 2).reshape(batch, squares, width))
        return tokens + self.ffn(self.norm2(tokens))


class XiangqiNet(nn.Module):
    """90 intersection tokens -> 10 pre-norm Transformer layers -> pairwise policy and WDL heads."""

    def __init__(self, cfg):
        super().__init__()
        self.piece = nn.Embedding(15, cfg.width)
        self.position = nn.Parameter(torch.empty(90, cfg.width))
        nn.init.normal_(self.piece.weight, std=0.10)
        nn.init.normal_(self.position, std=0.05)
        self.rules = nn.Linear(3, cfg.width)
        self.history = nn.Linear(7 * 16, cfg.width, bias=False) if cfg.history else None
        self.blocks = nn.ModuleList(TransformerBlock(cfg) for _ in range(cfg.layers))
        self.norm = nn.LayerNorm(cfg.width)
        self.policy = nn.Linear(cfg.width, cfg.policy_width * 2)
        self.value = nn.Sequential(nn.Linear(cfg.width, 128), nn.GELU(), nn.Linear(128, 3))
        self.policy_scale = cfg.policy_width ** -0.5

        squares = torch.arange(90)
        ranks, files = squares // 9, squares % 9
        offsets = (ranks[None, :] - ranks[:, None] + 9) * 17 + (files[None, :] - files[:, None] + 8)
        self.register_buffer("offsets", offsets, persistent=False)
        move_indices = torch.tensor([90 * src + dst for src, dst in action_table()])
        self.register_buffer("move_indices", move_indices, persistent=False)

    def forward(self, batch):
        """Returns (policy logits [B, 2062], WDL logits [B, 3]) for the side to move."""
        tokens = self.piece(batch.pieces[:, 0].long()) + self.position + self.rules(batch.rules)[:, None]
        if self.history is not None:
            history = batch.pieces[:, 1:].long()
            valid = history.ne(0).any(dim=-1, keepdim=True).unsqueeze(-1)
            previous = F.one_hot(history, num_classes=15).to(tokens.dtype) * valid
            repeated = batch.repetitions[:, 1:, None, None].expand(-1, -1, 90, -1)
            features = torch.cat((previous, repeated.to(tokens.dtype) * valid), dim=-1)
            tokens = tokens + self.history(features.transpose(1, 2).flatten(2))
        for block in self.blocks:
            tokens = block(tokens, self.offsets)
        tokens = self.norm(tokens)
        source, target = self.policy(tokens).chunk(2, dim=-1)
        pair_logits = (source @ target.transpose(1, 2)) * self.policy_scale
        policy = pair_logits.flatten(1).index_select(1, self.move_indices)
        return policy, self.value(tokens.mean(dim=1))


def losses(policy_logits, value_logits, batch):
    """Per-position policy and WDL cross-entropies; the policy is restricted to the candidate mask."""
    candidates = batch.policy >= 0
    logits = policy_logits.float().masked_fill(~candidates, -1.0e9)
    policy_target = batch.policy.clamp_min(0)
    policy_loss = -(F.log_softmax(logits, dim=1) * policy_target).sum(dim=1)
    value_loss = -(F.log_softmax(value_logits.float(), dim=1) * batch.outcome).sum(dim=1)
    return policy_loss, value_loss, logits


def read_config(path):
    with safe_open(str(path), framework="pt", device="cpu") as checkpoint:
        return ModelConfig(**json.loads(checkpoint.metadata()["config"]))


def load_model(path=DEFAULT_WEIGHTS, device="cpu"):
    """Load a self-describing Safetensors checkpoint in eval mode."""
    model = XiangqiNet(read_config(path))
    model.load_state_dict(load_file(str(path)), strict=True)
    return model.to(device).eval()


def initialize_model(cfg, seed, checkpoint=None):
    """A seeded model, optionally warm-started (a history projection starts at zero)."""
    torch.manual_seed(seed)
    model = XiangqiNet(cfg)
    if checkpoint is not None:
        missing, unexpected = model.load_state_dict(load_file(str(checkpoint)), strict=False)
        expected_missing = ["history.weight"] if cfg.history else []
        if missing != expected_missing or unexpected:
            raise ValueError(f"Checkpoint does not match the model: {missing=}, {unexpected=}")
        if cfg.history:
            nn.init.zeros_(model.history.weight)
    return model


def export_weights(model, config, path, step):
    """Atomically write FP32 Safetensors with the model config in the metadata."""
    path = Path(path)
    temp = path.with_suffix(".safetensors.tmp")
    tensors = {name: value.detach().float().cpu().contiguous() for name, value in model.state_dict().items()}
    save_file(tensors, temp, metadata={"config": json.dumps(asdict(config)), "step": str(step)})
    size = temp.stat().st_size
    if size > MODEL_MAX_BYTES:
        raise ValueError(f"Weights occupy {size:,} bytes, above the {MODEL_MAX_BYTES:,}-byte budget")
    temp.replace(path)
    return size
