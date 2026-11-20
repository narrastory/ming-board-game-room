import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import { Board, type Overlay } from "./components/Board";
import { EvalChart, type EvalPoint } from "./components/EvalChart";
import { BLACK, WHITE, counts, gameLegal, initialGame, isTerminal, play, squareName, type Game } from "./engine/board";
import { Engine, type SearchParams } from "./engine/client";
import type { SearchInfo } from "./engine/mcts";

type Mode = "pvp" | "ai" | "analysis";

interface Level { name: string; desc: string; opts: SearchParams; temperature: number }
const LEVELS: Level[] = [
  { name: "新手", desc: "直觉落子，带随机性", opts: { sims: 1, exactRoot: 0 }, temperature: 1 },
  { name: "入门", desc: "网络直觉最优手", opts: { sims: 1, exactRoot: 8 }, temperature: 0 },
  { name: "中级", desc: "64 次搜索", opts: { sims: 64, timeMs: 2000, exactRoot: 12, exactLeaf: 6 }, temperature: 0 },
  { name: "高级", desc: "800 次搜索，16 空精确", opts: { sims: 800, timeMs: 4000, exactRoot: 16, exactRootMs: 2500 }, temperature: 0 },
  { name: "大师", desc: "最长 6 秒搜索，18 空精确", opts: { sims: 20000, timeMs: 6000, exactRoot: 18, exactRootMs: 5000, exactLeaf: 9 }, temperature: 0 },
];

const LIVE: SearchParams = { sims: 1e9, timeMs: 1e9, exactRoot: 16, exactRootMs: 6000, exactLeaf: 8, batch: 8 };
const REVIEW: SearchParams = { sims: 400, timeMs: 2500, exactRoot: 14, exactRootMs: 3000, exactLeaf: 8, batch: 8 };

const colorName = (c: number) => (c === BLACK ? "黑方" : "白方");
const modelUrl = new URL(`${import.meta.env.BASE_URL}models/model.onnx`, document.baseURI).href;

/** Black-perspective view of a search result at `game`. */
function blackView(info: SearchInfo, game: Game) {
  const s = game.toPlay;
  const v = info.value * s, score = info.score * s;
  return { winrate: info.exact ? (Math.sign(v) + 1) * 50 : (v + 1) * 50, score };
}

function terminalView(game: Game) {
  const [b, w] = counts(game);
  return { winrate: b > w ? 100 : b < w ? 0 : 50, score: b - w };
}

interface Quality { label: string; tone: "best" | "good" | "ok" | "bad" | "awful"; loss: number }

function moveQuality(info: SearchInfo | undefined, next: SearchInfo | undefined, game: Game, nextGame: Game, move: number): Quality | null {
  if (!info || !info.moves.length) return null;
  const bestStat = info.moves.find((m) => m.sq === info.best);
  if (!bestStat) return null;
  const best = Number.isFinite(bestStat.score) ? bestStat.score : info.score;
  const stat = info.moves.find((m) => m.sq === move);
  let played: number | null = null;
  if (stat && (stat.exact !== undefined || stat.visits >= Math.max(8, bestStat.visits * 0.08))) played = stat.score;
  else if (next) played = nextGame.toPlay === game.toPlay ? next.score : -next.score;
  else if (isTerminal(nextGame)) { const t = terminalView(nextGame).score; played = game.toPlay === BLACK ? t : -t; }
  if (played === null || !Number.isFinite(played)) return null;
  const loss = Math.max(0, best - played);
  if (move === info.best || loss < 0.5) return { label: "最佳", tone: "best", loss };
  if (loss < 2.5) return { label: "好棋", tone: "good", loss };
  if (loss < 6) return { label: "欠佳", tone: "ok", loss };
  if (loss < 12) return { label: "失误", tone: "bad", loss };
  return { label: "恶手", tone: "awful", loss };
}

export default function App() {
  const engineRef = useRef<Engine | null>(null);
  const [backend, setBackend] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("ai");
  const [positions, setPositions] = useState<Game[]>([initialGame()]);
  const [moves, setMoves] = useState<number[]>([]);
  const [index, setIndex] = useState(0);
  const [humanColor, setHumanColor] = useState(BLACK);
  const [level, setLevel] = useState(3);
  const [thinking, setThinking] = useState(false);
  const [showHints, setShowHints] = useState(true);
  const [metric, setMetric] = useState<"winrate" | "score">("winrate");
  const [live, setLive] = useState<SearchInfo | null>(null);
  const [analyses, setAnalyses] = useState<Record<number, SearchInfo>>({});
  const [review, setReview] = useState<{ done: number; total: number } | null>(null);
  const reviewCancel = useRef(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const e = new Engine(modelUrl);
    engineRef.current = e;
    e.ready.then(setBackend, (err) => setEngineError(String(err.message || err)));
  }, []);

  const game = positions[index];
  const terminal = useMemo(() => isTerminal(game), [game]);
  const legal = useMemo(() => (terminal ? [] : gameLegal(game)), [game, terminal]);
  const [nb, nw] = counts(game);
  const atEnd = index === moves.length;
  const aiTurn = mode === "ai" && !terminal && atEnd && game.toPlay !== humanColor;

  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2200);
  }, []);

  const playMove = useCallback((sq: number) => {
    const r = play(positions[index], sq);
    setPositions((ps) => [...ps.slice(0, index + 1), r.game]);
    setMoves((ms) => [...ms.slice(0, index), sq]);
    setAnalyses((a) => Object.fromEntries(Object.entries(a).filter(([k]) => Number(k) <= index)));
    setIndex(index + 1);
    if (r.passed) flash(`${colorName(-r.game.toPlay)}无子可下，轮空一手`);
  }, [positions, index, flash]);

  // Engine move in human-vs-AI mode.
  useEffect(() => {
    const engine = engineRef.current;
    if (!aiTurn || !backend || !engine) return;
    let cancelled = false;
    setThinking(true);
    const lv = LEVELS[level];
    const started = performance.now();
    // Long searches use big batches so they can run on the GPU when available.
    const big = engine.gpu && (lv.opts.sims ?? 0) >= 2000;
    const { promise } = engine.search(game, { batch: big ? 64 : 8, ...lv.opts });
    promise.then((info) => {
      if (cancelled) return;
      let mv = info.best;
      if (lv.temperature > 0 && !info.exact) {
        const ps = info.moves.map((m) => Math.pow(m.prior, 1 / lv.temperature));
        let r = Math.random() * ps.reduce((a, b) => a + b, 0);
        mv = info.moves[ps.findIndex((p) => (r -= p) <= 0)]?.sq ?? info.best;
      }
      setAnalyses((a) => ({ ...a, [index]: info }));
      // Keep the move from appearing instantly.
      const wait = Math.max(0, 350 - (performance.now() - started));
      window.setTimeout(() => { if (!cancelled) { setThinking(false); playMove(mv); } }, wait);
    }).catch((err) => { setThinking(false); setEngineError(String(err)); });
    return () => { cancelled = true; engine.stop(); setThinking(false); };
  }, [aiTurn, backend, game, level, index, playMove]);

  // Continuous analysis of the shown position.
  useEffect(() => {
    const engine = engineRef.current;
    setLive(null);
    if (mode !== "analysis" || !backend || !engine || review || terminal) return;
    let cancelled = false;
    const at = index;
    const { promise } = engine.search(game, { ...LIVE, batch: engine.gpu ? 64 : 8 }, (info) => {
      if (!cancelled) setLive(info);
    });
    promise.then((info) => {
      if (cancelled) return;
      setLive(info);
      setAnalyses((a) => ({ ...a, [at]: info }));
    }).catch(() => {});
    return () => {
      cancelled = true;
      engine.stop();
    };
  }, [mode, backend, game, index, review, terminal]);

  // Store the latest live analysis for the current ply when leaving it.
  const liveRef = useRef<{ at: number; info: SearchInfo } | null>(null);
  useEffect(() => { if (live) liveRef.current = { at: index, info: live }; }, [live, index]);
  useEffect(() => () => {
    const l = liveRef.current;
    if (l) setAnalyses((a) => (a[l.at] && a[l.at].sims >= l.info.sims ? a : { ...a, [l.at]: l.info }));
  }, [index, mode]);

  const runReview = async () => {
    const engine = engineRef.current;
    if (!engine || !backend) return;
    engine.stop();
    reviewCancel.current = false;
    const total = positions.length;
    setReview({ done: 0, total });
    const out: Record<number, SearchInfo> = {};
    for (let i = 0; i < total; i++) {
      if (reviewCancel.current) break;
      if (!isTerminal(positions[i])) {
        const info = await engine.search(positions[i], { ...REVIEW, batch: engine.gpu ? 32 : 8 }).promise;
        out[i] = info;
        setAnalyses((a) => ({ ...a, [i]: a[i] && a[i].sims > info.sims ? a[i] : info }));
      }
      setReview({ done: i + 1, total });
    }
    setReview(null);
  };

  const newGame = () => {
    reviewCancel.current = true;
    engineRef.current?.stop();
    setPositions([initialGame()]);
    setMoves([]);
    setIndex(0);
    setAnalyses({});
    setLive(null);
  };

  const undo = () => {
    if (mode === "ai") {
      // Back to the previous position where the human is to move.
      let i = index - 1;
      while (i > 0 && positions[i].toPlay !== humanColor) i--;
      if (i < 0) return;
      engineRef.current?.stop();
      setPositions((ps) => ps.slice(0, i + 1));
      setMoves((ms) => ms.slice(0, i));
      setIndex(i);
    } else if (index > 0) setIndex(index - 1);
  };

  const chartData: EvalPoint[] = useMemo(() => positions.map((g, i) => {
    const info = i === index && live ? live : analyses[i];
    const v = isTerminal(g) ? terminalView(g) : info ? blackView(info, g) : null;
    return { ply: i, winrate: v ? v.winrate : null, score: v ? v.score : null };
  }), [positions, analyses, live, index]);

  const qualities = useMemo(() => moves.map((mv, i) =>
    moveQuality(analyses[i], analyses[i + 1], positions[i], positions[i + 1], mv)), [moves, analyses, positions]);

  const shown = mode === "analysis" ? (live ?? analyses[index] ?? null) : null;
  const overlay = useMemo(() => {
    if (!shown || !shown.moves.length) return undefined;
    const m = new Map<number, Overlay>();
    const ranked = [...shown.moves].sort((a, b) => b.visits - a.visits || b.score - a.score);
    const bestScore = shown.exact ? Math.max(...shown.moves.map((x) => x.score)) : ranked[0].score;
    for (const s of shown.moves) {
      if (!shown.exact && s.visits === 0) continue;
      const diff = bestScore - s.score;
      const tone = s.sq === shown.best ? "best" : diff < 2.5 ? "good" : diff < 8 ? "ok" : "bad";
      m.set(s.sq, {
        text: `${s.score > 0 ? "+" : ""}${s.score.toFixed(shown.exact ? 0 : 1)}`,
        sub: shown.exact ? "精确" : `${((s.q + 1) * 50).toFixed(0)}%`,
        tone,
      });
    }
    return m;
  }, [shown]);

  const view = terminal ? terminalView(game) : shown ? blackView(shown, game) : null;
  const status = terminal
    ? nb === nw ? `终局 · 平局 ${nb}:${nw}` : `终局 · ${nb > nw ? "黑方" : "白方"}胜 ${nb}:${nw}`
    : thinking ? "AI 思考中…" : `${colorName(game.toPlay)}行棋`;

  return (
    <div className="app">
      <header>
        <h1><span className="logo" />黑白棋</h1>
        <nav className="modes">
          {([["pvp", "双人对战"], ["ai", "人机对战"], ["analysis", "分析模式"]] as const).map(([m, label]) => (
            <button key={m} className={mode === m ? "active" : ""} onClick={() => { setMode(m); }}>{label}</button>
          ))}
        </nav>
        <div className="engine-state">
          {engineError ? <span className="err" title={engineError}>引擎加载失败</span>
            : backend ? <span className="ok">引擎就绪 · {backend}</span> : <span>引擎加载中…</span>}
        </div>
      </header>

      <main>
        <section className="play-area">
          <div className="scorebar">
            <div className={`side ${game.toPlay === BLACK && !terminal ? "turn" : ""}`}>
              <span className="disc-icon black" /> <b>{nb}</b>
              {mode === "ai" && <small>{humanColor === BLACK ? "你" : "AI"}</small>}
            </div>
            <div className="status">{status}</div>
            <div className={`side right ${game.toPlay === WHITE && !terminal ? "turn" : ""}`}>
              {mode === "ai" && <small>{humanColor === WHITE ? "你" : "AI"}</small>}
              <b>{nw}</b> <span className="disc-icon white" />
            </div>
          </div>
          <Board
            game={game}
            legal={legal}
            lastMove={index > 0 ? moves[index - 1] : null}
            showHints={showHints}
            overlay={overlay}
            disabled={aiTurn || thinking || (mode === "ai" && !atEnd)}
            onPlay={playMove}
          />
          {toast && <div className="toast">{toast}</div>}
          <div className="nav">
            <button onClick={() => setIndex(0)} disabled={index === 0 || mode === "ai"} title="回到开局">⏮</button>
            <button onClick={undo} disabled={index === 0} title="悔棋 / 后退">◀</button>
            <span className="ply">第 {index} / {moves.length} 手</span>
            <button onClick={() => setIndex(Math.min(moves.length, index + 1))} disabled={atEnd || mode === "ai"} title="前进">▶</button>
            <button onClick={() => setIndex(moves.length)} disabled={atEnd || mode === "ai"} title="到最新">⏭</button>
          </div>
        </section>

        <aside className="panel">
          <div className="card">
            <div className="row">
              <button className="primary" onClick={newGame}>新对局</button>
              <label className="check"><input type="checkbox" checked={showHints} onChange={(e) => setShowHints(e.target.checked)} />提示可落子点</label>
            </div>
            {mode === "ai" && (
              <>
                <div className="field">
                  <span>执子</span>
                  <div className="seg">
                    <button className={humanColor === BLACK ? "active" : ""} onClick={() => { if (humanColor !== BLACK) { setHumanColor(BLACK); newGame(); } }}>执黑（先手）</button>
                    <button className={humanColor === WHITE ? "active" : ""} onClick={() => { if (humanColor !== WHITE) { setHumanColor(WHITE); newGame(); } }}>执白（后手）</button>
                  </div>
                </div>
                <div className="field">
                  <span>强度</span>
                  <div className="seg levels">
                    {LEVELS.map((l, i) => (
                      <button key={l.name} className={level === i ? "active" : ""} onClick={() => setLevel(i)} title={l.desc}>{l.name}</button>
                    ))}
                  </div>
                </div>
                <p className="hint-text">{LEVELS[level].desc}</p>
              </>
            )}
            {mode === "pvp" && <p className="hint-text">两位玩家轮流在同一设备上落子，可前后翻阅棋谱，从任一手继续。</p>}
          </div>

          {mode === "analysis" && (
            <div className="card analysis">
              <div className="winbar" aria-label="黑方胜率">
                <div className="b" style={{ width: `${view ? view.winrate : 50}%` }} />
                <span className="l">黑 {view ? `${view.winrate.toFixed(1)}%` : "–"}</span>
                <span className="r">白 {view ? `${(100 - view.winrate).toFixed(1)}%` : "–"}</span>
              </div>
              <div className="stats">
                <div><small>预计子差（黑）</small><b>{view ? `${view.score > 0 ? "+" : ""}${view.score.toFixed(shown?.exact || terminal ? 0 : 1)}` : "–"}</b></div>
                <div><small>{shown?.exact ? "残局" : "搜索"}</small><b>{shown?.exact ? "精确解" : shown ? `${shown.sims.toLocaleString()} 次` : "–"}</b></div>
                <div><small>最佳</small><b>{shown && shown.best >= 0 ? squareName(shown.best) : "–"}</b></div>
              </div>
              {shown && shown.pv.length > 0 && (
                <div className="pv"><small>主变</small> {shown.pv.map(squareName).join(" ")}</div>
              )}
              <div className="row chart-head">
                <div className="seg small">
                  <button className={metric === "winrate" ? "active" : ""} onClick={() => setMetric("winrate")}>胜率</button>
                  <button className={metric === "score" ? "active" : ""} onClick={() => setMetric("score")}>子差</button>
                </div>
                {review ? (
                  <button onClick={() => { reviewCancel.current = true; }}>停止 {review.done}/{review.total}</button>
                ) : (
                  <button onClick={runReview} disabled={!backend || moves.length === 0}>全盘分析</button>
                )}
              </div>
              <EvalChart data={chartData} metric={metric} current={index} onSelect={(i) => setIndex(Math.min(i, moves.length))} />
            </div>
          )}

          <div className="card moves">
            <div className="moves-head">棋谱</div>
            <ol className="movelist">
              {moves.map((mv, i) => {
                const q = mode !== "pvp" ? qualities[i] : null;
                const mover = positions[i].toPlay;
                return (
                  <li key={i} className={i + 1 === index ? "current" : ""} onClick={() => mode !== "ai" && setIndex(i + 1)}>
                    <span className="n">{i + 1}</span>
                    <span className={`disc-icon ${mover === BLACK ? "black" : "white"}`} />
                    <span className="mv">{squareName(mv)}</span>
                    {q && <span className={`q ${q.tone}`} title={`损失 ${q.loss.toFixed(1)} 子`}>{q.label}{q.loss >= 0.5 ? ` −${q.loss.toFixed(1)}` : ""}</span>}
                  </li>
                );
              })}
              {moves.length === 0 && <li className="empty">尚未落子</li>}
            </ol>
          </div>
        </aside>
      </main>
    </div>
  );
}
