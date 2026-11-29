"""High-level move selection with the settings used in the strength benchmark."""

from .search import Evaluator, Search, run_search


#: The "standard" profile from the strength report: up to 128 new simulations per move in
#: batches of 8, tree reuse, checking-win proofs, repetition avoidance and draw preference 0.08.
STANDARD = {"nodes": 128, "batch_size": 8}
FAST = {"seconds": 0.080, "batch_size": 16}
DRAW_PREFERENCES = {"balanced": 0.0, "prefer_win": 0.08, "strongly_prefer_win": 0.16}
STANDARD_OPTIONS = {"avoid_repetition": True, "draw_preference": DRAW_PREFERENCES["prefer_win"]}


def choose_move(position, evaluator, *, nodes=None, seconds=None, batch_size=1, cancel=None,
                avoid_repetition=False, draw_preference=0.0, search=None):
    """Search ``position`` and return the chosen move (e.g. ``"h2e2"``), or None if the game is over.

    Pass a persistent ``Search`` (created with ``Search(position, track_draws=True, solver=True)``)
    and call ``search.advance(move, new_position)`` after every played move to reuse the tree.
    """
    if search is None:
        search = Search(position)
    if search.game_position is not position:
        raise ValueError("The search tree does not match the played position")
    search.configure(avoid_repetition=avoid_repetition, draw_preference=draw_preference)
    return run_search(search, evaluator, nodes=nodes, seconds=seconds, batch_size=batch_size, cancel=cancel)


class Engine:
    """Weights + search with the benchmark's standard settings."""

    def __init__(self, evaluator):
        self.evaluator = evaluator

    @classmethod
    def load(cls, path=None, *, device=None, graph_sizes=(1, 4, 8, 16)):
        kwargs = {} if path is None else {"path": path}
        return cls(Evaluator(**kwargs, device=device, graph_sizes=graph_sizes))

    def new_search(self, position):
        return Search(position, track_draws=True, solver=True)

    def best_move(self, position, *, search=None, nodes=STANDARD["nodes"], seconds=None,
                  batch_size=STANDARD["batch_size"], **options):
        options = {**STANDARD_OPTIONS, **options}
        search = search or self.new_search(position)
        return choose_move(position, self.evaluator, search=search, nodes=nodes, seconds=seconds,
                           batch_size=batch_size, **options)
