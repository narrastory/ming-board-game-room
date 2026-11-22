"""Batched Gumbel AlphaZero search over independent trees (C++), with exact endgame solving."""

from dataclasses import dataclass

import numpy as np

from ._native import SearchParams, _SearchForest, solve_endgame

__all__ = ["MCTS", "SearchParams", "SearchResult", "search_params", "solve_endgame"]


@dataclass
class SearchResult:
    visits: np.ndarray       # [N,64] root visit counts
    value_sums: np.ndarray   # [N,64] summed values of each root action
    policy: np.ndarray       # [N,64] improved policy (or the set of optimal moves when solved)
    values: np.ndarray       # [N] root value for the side to move (exact result when solved)
    actions: np.ndarray      # [N] chosen move
    solved: np.ndarray       # [N] True when the root was solved exactly
    network_rows: int
    inference_batches: int
    exact_calls: int


def search_params(**options) -> SearchParams:
    """SearchParams with keyword overrides: gumbel, c_puct, exact_root, exact_leaf, considered,
    c_visit, c_scale. Defaults: Gumbel search, exact root at <= 14 empties, exact leaves at <= 10."""
    params = SearchParams()
    for name, value in options.items():
        if not hasattr(params, name):
            raise TypeError(f"unknown search option: {name}")
        setattr(params, name, value)
    return params


class MCTS:
    def __init__(self, boards, *, workers=4, seeds=None, params=None, **options):
        """One independent search tree per board; leaves of all trees share inference batches."""
        boards = list(boards)
        seeds = range(len(boards)) if seeds is None else seeds
        if params is None:
            params = search_params(**options)
        elif options:
            raise TypeError("pass either params or keyword options")
        self._forest = _SearchForest(boards, list(seeds), workers, params)

    def search(self, evaluator, *, simulations=None) -> SearchResult:
        """Run `simulations` more simulations per tree. evaluator is a MingNet or a callback
        mapping encoded states uint8 [B,4,8,8] to (priors [B,64], values [B])."""
        if simulations is not None and simulations < 1:
            raise ValueError("simulations must be positive")
        budget = -1 if simulations is None else simulations
        predict = getattr(evaluator, "predict_live", evaluator)
        return SearchResult(**self._forest.search(predict, budget, False, 32, 64))

    def advance(self, actions):
        """Keep the subtree below each played move. None leaves that tree at its current root."""
        self._forest.advance(actions)
