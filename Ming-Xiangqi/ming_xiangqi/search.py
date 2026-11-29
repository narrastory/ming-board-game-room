"""Python PUCT search with tree reuse, repetition handling and a native checking-win prover.

This is the search used by the strength benchmark (``benchmarks/evaluate_strength.py``).
"""

from dataclasses import dataclass
import math
from pathlib import Path
from time import perf_counter
import warnings

import numpy as np
import torch

from .network import Batch, DEFAULT_WEIGHTS, MODEL_MAX_BYTES, load_model, read_config
from .rules import MATE_AVAILABLE, Position, action_index, encode_position


REPETITION_MIN_VISITS = 3
REPETITION_PROBE_PERIOD = 3
REPETITION_VALUE_MARGIN = 0.025
PRESERVE_DRAW_BELOW = -0.12
MATE_ROOT_DEPTH = 7
MATE_CHILD_DEPTH = 5
MATE_TURN_NODES = 1024
MATE_ROOT_NODES = 640
MATE_CHILD_NODES = 96
MATE_TURN_SECONDS = 0.0025
# First-play urgency: unvisited children start at parent value minus this reduction.
FPU_REDUCTION = 0.3


@dataclass(slots=True)
class Edge:
    move: str
    prior: float
    child: "Node | None" = None

    @property
    def visits(self):
        return self.child.visits if self.child else 0

    def value(self, draw_cost=0.0):
        if not self.visits:
            return 0.0
        return (-self.child.value_sum - draw_cost * self.child.draw_sum) / self.visits

    def score(self, exploration, draw_cost=0.0, fpu=0.0):
        if self.child is None:
            return fpu + exploration * self.prior
        visits = self.child.visits + self.child.pending
        if not visits:
            return fpu + exploration * self.prior
        evaluated = -self.child.value_sum - self.child.pending
        if draw_cost:
            evaluated -= draw_cost * self.child.draw_sum
        return evaluated / visits + exploration * self.prior / (1 + visits)

    def repeats(self):
        if self.child is None:
            return False
        if self.child.outcome is not None:
            return self.child.outcome == (0, "repetition")
        return (self.child.position.repeats > 0 or
                self.child.repetition_draws >= 2 and 2 * self.child.repetition_draws >= self.visits)


@dataclass(slots=True)
class Node:
    position: Position
    visits: int = 0
    value_sum: float = 0.0
    moves: tuple = ()
    outcome: "tuple | None" = None
    edges: "list | None" = None
    draw_sum: float = 0.0
    repetition_draws: int = 0
    pending: int = 0
    evaluation: "float | None" = None
    evaluated_depth: int = -1
    proven: "int | None" = None
    proof_move: "str | None" = None
    proof_source: "str | None" = None


@dataclass(slots=True)
class Request:
    node: Node
    path: list
    indices: np.ndarray
    active: bool = True
    repetition_probe: bool = False


class Search:
    def __init__(self, position, cpuct=1.5, *, avoid_repetition=False, draw_preference=0.0,
                 track_draws=False, solver=False, fpu_reduction=FPU_REDUCTION):
        self.root = Node(position)
        self.game_position = position
        self.cpuct = cpuct
        self.fpu_reduction = fpu_reduction
        self.track_draws = track_draws
        self.solver = solver
        self.configure(avoid_repetition=avoid_repetition, draw_preference=draw_preference)
        self.reset_turn_stats()

    def configure(self, *, avoid_repetition, draw_preference):
        if not 0.0 <= draw_preference <= 1.0:
            raise ValueError("Draw preference must be in [0, 1]")
        self.avoid_repetition = avoid_repetition
        self.requested_draw_preference = draw_preference

    @property
    def draw_preference(self):
        estimate = self.root.evaluation
        if estimate is not None and estimate < PRESERVE_DRAW_BELOW:
            return 0.0
        return self.requested_draw_preference

    def reset_turn_stats(self):
        self.repetition_probes = 0
        self.avoided_repetition = False
        self.network_evaluations = 0
        self.inference_batches = 0
        self.max_evaluated_depth = 0
        self.mate_nodes = 0
        self.mate_seconds = 0.0
        self.mate_probes = 0
        self.mate_proofs = 0

    def probe_mate(self, node, stop, *, root=False):
        if not MATE_AVAILABLE or node.proven is not None:
            return
        began = perf_counter()
        seconds = min(MATE_TURN_SECONDS - self.mate_seconds, stop - began)
        micros = int(seconds * 1_000_000)
        nodes = min(MATE_ROOT_NODES if root else MATE_CHILD_NODES, MATE_TURN_NODES - self.mate_nodes)
        if micros <= 0 or nodes <= 0:
            return
        proof = node.position.checking_win(depth=MATE_ROOT_DEPTH if root else MATE_CHILD_DEPTH,
                                           nodes=nodes, microseconds=micros)
        self.mate_seconds += perf_counter() - began
        self.mate_nodes += proof.nodes
        self.mate_probes += 1
        if proof.proved:
            if proof.move is None:
                raise RuntimeError("A nonterminal proof must have a winning move")
            node.proven, node.proof_move, node.proof_source = 1, proof.move, "checking_win"
            self.mate_proofs += 1

    def update_proofs(self, path):
        for node in reversed(path):
            if node.proven is not None or not node.edges:
                continue
            best = None
            all_resolved = True
            for edge in node.edges:
                if edge.child is None or edge.child.proven is None:
                    all_resolved = False
                    continue
                if edge.child.proven == -1:
                    best = edge
                    break
                if best is None or (edge.child.proven, -edge.visits) < (best.child.proven, -best.visits):
                    best = edge
            if best and (all_resolved or best.child.proven == -1):
                node.proven = -best.child.proven
                node.proof_move = best.move
                node.proof_source = "tree"

    def advance(self, move, position):
        """Retain a child only along the actual game's history and played move."""
        if self.root.pending:
            raise ValueError("Cannot advance a search with pending evaluations")
        child = None
        if position.parent is self.game_position and self.root.edges is not None:
            child = next((edge.child for edge in self.root.edges if edge.move == move), None)
        if (child is not None and child.position.parent is self.root.position
                and child.position.squares == position.squares and child.position.black == position.black
                and child.position.repeats == position.repeats and child.position.clock == position.clock):
            self.root = child
        else:
            self.root = Node(position)
        self.game_position = position
        self.reset_turn_stats()

    @staticmethod
    def backup(path, value, draw_probability=0.0, repetition_draw=False, evaluated=False):
        for depth, node in enumerate(reversed(path)):
            node.visits += 1
            node.value_sum += value
            node.draw_sum += draw_probability
            node.repetition_draws += repetition_draw
            if evaluated and depth > node.evaluated_depth:
                node.evaluated_depth = depth
            value = -value

    def leader(self, edges=None):
        edges = self.root.edges if edges is None else edges
        draw_cost = self.draw_preference
        if draw_cost:
            return max(edges, key=lambda edge: (edge.visits, edge.value(draw_cost), edge.prior))
        return max(edges, key=lambda edge: (edge.visits, edge.prior))

    def cycle_alternatives(self, leader):
        if (leader.visits < REPETITION_MIN_VISITS or not leader.repeats()
                or self.root.value_sum / self.root.visits < PRESERVE_DRAW_BELOW):
            return ()
        return [edge for edge in self.root.edges if edge is not leader and not edge.repeats()
                and (edge.child is None or edge.child.outcome is None or edge.child.outcome[0] == -1)]

    def request(self, *, mate_stop=None):
        if self.solver and self.root.proven is not None or self.root.edges is None and self.root.pending:
            return None
        path, blocked = [self.root], set()
        repetition_probe = False
        root_draw_cost = self.draw_preference

        def available(edge):
            child = edge.child
            return child is None or (id(child) not in blocked and (child.edges is not None or not child.pending)
                                     and (not self.solver or child.proven is None))

        while path[-1].edges is not None:
            node = path[-1]
            visits = node.visits + node.pending
            exploration = self.cpuct * math.sqrt(visits)
            edges = [edge for edge in node.edges if available(edge)] if node.pending or self.solver else node.edges
            if node is self.root:
                repetition_probe = False
                if self.avoid_repetition and visits % REPETITION_PROBE_PERIOD == 0:
                    alternatives = [edge for edge in self.cycle_alternatives(self.leader()) if available(edge)]
                else:
                    alternatives = ()
                if alternatives:
                    edges = alternatives
                    repetition_probe = True
            if not edges:
                blocked.add(id(path.pop()))
                if not path:
                    return None
                continue
            # Draw utility is defined from the root player's perspective.
            draw_cost = root_draw_cost
            if draw_cost and node.position.black != self.root.position.black:
                draw_cost = -draw_cost
            # Unvisited moves start from the parent's value minus a reduction
            # (Lc0-style FPU) instead of a neutral 0.
            fpu = 0.0
            if self.fpu_reduction and node.visits:
                visited = sum(e.prior for e in node.edges if e.child is not None and e.child.visits + e.child.pending)
                fpu = node.value_sum / node.visits - self.fpu_reduction * math.sqrt(visited)
            edge = max(edges, key=lambda e: e.score(exploration, draw_cost, fpu))
            if edge.child is None:
                edge.child = Node(node.position.play(edge.move))
            path.append(edge.child)

        node = path[-1]
        if node.outcome is None and not node.moves:
            node.moves, node.outcome = node.position.rules()
        if node.outcome is not None:
            value, cause = node.outcome
            if self.solver:
                node.proven, node.proof_source = value, "terminal"
                self.update_proofs(path)
            self.repetition_probes += repetition_probe
            self.backup(path, value, draw_probability=float(value == 0), repetition_draw=value == 0 and cause == "repetition")
            return None
        if self.solver and mate_stop is not None and len(path) == 2:
            self.probe_mate(node, mate_stop)
            if node.proven is not None:
                self.update_proofs(path)
                self.repetition_probes += repetition_probe
                self.backup(path, node.proven)
                return None
        indexed = sorted((action_index(move, node.position.black), move) for move in node.moves)
        node.moves = tuple(move for _, move in indexed)
        for ancestor in path:
            ancestor.pending += 1
        self.repetition_probes += repetition_probe
        return Request(node, path, np.asarray([index for index, _ in indexed], dtype=np.int64),
                       repetition_probe=repetition_probe)

    def release(self, request, *, completed=False):
        if not request.active or request.path[0] is not self.root:
            raise ValueError("Search request is already settled or belongs to another search")
        for node in request.path:
            node.pending -= 1
        request.active = False
        if not completed:
            self.repetition_probes -= request.repetition_probe

    def complete(self, request, priors, value, draw_probability=0.0):
        self.release(request, completed=True)
        request.node.edges = [Edge(move, float(prior)) for move, prior in zip(request.node.moves, priors, strict=True)]
        request.node.evaluation = float(value)
        self.backup(request.path, float(value), float(draw_probability), evaluated=True)
        self.network_evaluations += 1
        self.max_evaluated_depth = max(self.max_evaluated_depth, len(request.path) - 1)

    def choice(self):
        if self.solver and self.root.proof_move is not None:
            return self.root.proof_move
        edges = self.root.edges
        if self.solver:
            viable = [edge for edge in edges if edge.child is None or edge.child.proven != 1]
            if viable:
                edges = viable
        leader = self.leader(edges)
        self.avoided_repetition = False
        if self.solver:
            draws = [edge for edge in edges if edge.child is not None and edge.child.proven == 0]
            if draws and leader.value(self.draw_preference) < -self.draw_preference:
                return self.leader(draws).move
        if self.avoid_repetition:
            alternatives = [
                edge for edge in self.cycle_alternatives(leader)
                if edge.visits >= REPETITION_MIN_VISITS and edge.value() >= leader.value() - REPETITION_VALUE_MARGIN
                and (not self.solver or edge.child.proven != 1)
            ]
            if alternatives:
                self.avoided_repetition = True
                return max(alternatives, key=lambda edge: (edge.value(self.draw_preference), edge.visits, edge.prior)).move
        return leader.move


class Evaluator:
    """Batched network evaluation for :class:`Search`.

    On CUDA the model runs under bfloat16 autocast and fixed batch sizes can be captured as CUDA
    graphs (``graph_sizes``); on CPU it runs in FP32.
    """

    def __init__(self, path=DEFAULT_WEIGHTS, *, device=None, graph_sizes=()):
        self.path = Path(path)
        if self.path.stat().st_size > MODEL_MAX_BYTES:
            raise ValueError(f"Weight file exceeds 12 MB: {self.path}")
        self.device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
        self.frames = 8 if read_config(self.path).history else 1
        self.model = load_model(self.path, self.device)
        self.graphs = {}
        for size in sorted(set(graph_sizes)) if self.device.type == "cuda" else ():
            try:
                self.graphs[size] = self.capture(size)
            except RuntimeError as error:
                warnings.warn(f"CUDA graph capture failed for batch {size}. Using eager inference for uncaptured batches: {error}")
                break

    def forward(self, batch):
        with torch.autocast("cuda", dtype=torch.bfloat16, cache_enabled=False,
                            enabled=self.device.type == "cuda"):
            policy, wdl = self.model(batch)
        outcome = wdl.float().softmax(dim=1)
        values = outcome[:, 0] - outcome[:, 2]
        return torch.cat((policy.float(), values[:, None], outcome[:, 1:2]), dim=1)

    @torch.inference_mode()
    def capture(self, size):
        inputs = (
            torch.zeros((size, self.frames, 90), device="cuda", dtype=torch.uint8),
            torch.zeros((size, self.frames), device="cuda", dtype=torch.uint8),
            torch.zeros((size, 3), device="cuda", dtype=torch.float32),
        )
        batch = Batch(*inputs, None, None)
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            for _ in range(3):
                self.forward(batch)
        torch.cuda.current_stream().wait_stream(stream)
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph, stream=stream, capture_error_mode="thread_local"):
            output = self.forward(batch)
        return graph, inputs, output

    @torch.inference_mode()
    def evaluate(self, requests, *, include_draw=False):
        fields = [np.stack(column) for column in zip(*(encode_position(req.node.position, self.frames) for req in requests))]
        count = len(requests)
        captured = next((entry for size, entry in self.graphs.items() if size >= count), None)
        if captured is not None:
            graph, inputs, output = captured
            for target, array in zip(inputs, fields):
                target[:count].copy_(torch.from_numpy(array))
            # Padding positions do not interact with real positions in the network.
            graph.replay()
            results = output[:count].cpu().numpy()
        else:
            inputs = (torch.from_numpy(array).to(self.device) for array in fields)
            results = self.forward(Batch(*inputs, None, None)).cpu().numpy()
        for request, row in zip(requests, results):
            logits = row[request.indices]
            priors = np.exp(logits - logits.max())
            priors /= priors.sum()
            if include_draw:
                yield priors, float(row[-2]), float(row[-1])
            else:
                yield priors, float(row[-2])


def complete_batch(evaluator, work):
    if work:
        try:
            requests = [request for _, request in work]
            if any(search.track_draws or search.requested_draw_preference for search, _ in work):
                estimates = evaluator.evaluate(requests, include_draw=True)
            else:
                estimates = evaluator.evaluate(requests)
            for search in {search for search, _ in work}:
                search.inference_batches += 1
            for (search, request), estimate in zip(work, estimates, strict=True):
                search.complete(request, *estimate)
        finally:
            for search, request in work:
                if request.active:
                    search.release(request)


def run_search(search, evaluator, *, nodes=None, seconds=None, batch_size=1, cancel=None):
    """Search one move in batches, counting only completed simulations as visits."""
    if batch_size <= 0 or (nodes is None and seconds is None) or (nodes is not None and nodes <= 0):
        raise ValueError("Supply a positive search and batch budget")
    if seconds is not None and (not math.isfinite(seconds) or seconds <= 0):
        raise ValueError("The time budget must be positive and finite")
    start = perf_counter()
    stop = start + seconds if seconds is not None else math.inf
    target = search.root.visits + nodes if nodes is not None else None
    evaluation_seconds = 0.0
    if search.solver and (cancel is None or not cancel.is_set()) and search.root.proven is None:
        if search.root.outcome is None and not search.root.moves:
            search.root.moves, search.root.outcome = search.root.position.rules()
        if search.root.outcome is None:
            search.probe_mate(search.root, stop, root=True)
    if search.root.outcome is not None:
        return None
    while cancel is None or not cancel.is_set():
        previous = search.root.visits
        if (search.solver and search.root.proven is not None
                or target is not None and previous >= target
                or search.root.edges is not None and perf_counter() + evaluation_seconds >= stop):
            break
        count = batch_size if target is None else min(batch_size, target - previous)
        work = []
        try:
            for _ in range(count):
                if (cancel is not None and cancel.is_set()
                        or search.root.edges is not None and perf_counter() + evaluation_seconds >= stop):
                    break
                visits = search.root.visits
                request = search.request(mate_stop=stop if search.solver else None)
                if search.root.outcome is not None:
                    return None
                if request is not None:
                    work.append((search, request))
                elif (search.solver and search.root.proven is not None or search.root.visits == visits):
                    # Finish the current GPU batch when the frontier is occupied.
                    break
        except BaseException:
            for _, request in work:
                search.release(request)
            raise
        if (cancel is not None and cancel.is_set()
                or search.solver and search.root.proven is not None
                or search.root.edges is not None and perf_counter() >= stop):
            for _, request in work:
                search.release(request)
            break
        if work:
            began = perf_counter()
            complete_batch(evaluator, work)
            evaluation_seconds = perf_counter() - began
        elif previous == search.root.visits:
            break
    if (cancel is None or not cancel.is_set()) and (search.root.edges is not None or search.root.proof_move is not None):
        return search.choice()
    return None
