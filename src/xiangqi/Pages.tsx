import { ArrowDownUp, ClipboardCopy, RotateCcw, Undo2 } from 'lucide-react';
import { Slider } from 'radix-ui';
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { playEndSound, playMoveSound } from '../audio/sound';
import { MoveNavigator } from '../components/board/MoveNavigator';
import { EngineLine } from '../components/EngineLoader';
import { PageHeader } from '../components/layout/AppShell';
import { Modal } from '../components/ui/Modal';
import { levels as strengths } from '../engine/levels';
import { useXiangqiEngine } from '../engine/loader';
import { moveFrom, moveTo, parseIccs, type Move, type Square } from './actions';
import {
  candidateScore, defaultCandidateCount, exportRecord, importRecord, mergeAnalysisResult, positionKey,
  probabilities, pruneAnalysisResults, sideName, variation,
} from './analysis';
import { fromFen, inCheck, isLegal, PIECES, play, resultValue, START_FEN, toFen, type Position, type Side } from './board';
import { formatMove } from './notation';
import { choosePlayMove, playSearchOptions, type SearchInfo } from './search';
import { XiangqiBoard, XiangqiPiece, type XiangqiMark } from './XiangqiBoard';
import { XiangqiRecord } from './XiangqiRecord';
import '../styles/home.css';
import '../styles/analysis.css';

const Trend = lazy(() => import('../components/AnalysisTrend'));
const opening = fromFen(START_FEN);
const openingMoves = parseIccs('h2e2 b0c2 c3c4 a0a1');
const modes = (['ai', 'analysis', 'pvp', 'learn'] as const).map((route, index) => ({ route, move: openingMoves[index] }));
const openingChoices = modes.map(({ move }) => ({ square: moveTo(move), piece: opening.cells[moveFrom(move)] }));
const openingState = { fromOpening: true };
const analysisVisits = { min: 64, max: 1024, step: 64, initial: 256 };
const sides = ['red', 'black'] as const;
const captureOrder = [1, 5, 3, 6, 2, 4];
const drawPreferences = { balanced: 0, preferWin: .08, aggressive: .16 };
// Board score marks: at most five, and only for candidates searched at least a tenth as much as the leader.
const markLimit = 5;
const markMinShare = .1;
type PreviewInput = 'pointer' | 'focus';
const noCandidatePreview: Record<PreviewInput, Move | null> & { latest: PreviewInput } = {
  pointer: null, focus: null, latest: 'pointer',
};

export function XiangqiHome() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [focus, setFocus] = useState<Move | null>(null);
  const language = i18n.resolvedLanguage ?? 'en';
  function hover(square: Square | null) {
    setFocus(modes.find(mode => moveFrom(mode.move) === square || moveTo(mode.move) === square)?.move ?? null);
  }
  return <div className="home xiangqi-home">
    <div className="home-board">
      <XiangqiBoard position={opening} last={null} allow={move => openingMoves.includes(move)}
        focus={focus === null ? null : moveFrom(focus)} preview={openingChoices}
        arrow={focus ?? undefined} onHover={hover}
        onMove={move => {
          const mode = modes.find(item => item.move === move);
          if (mode) navigate('/xiangqi/' + mode.route, { state: mode.route === 'analysis' ? openingState : undefined });
        }} />
    </div>
    <div className="home-text">
      <h1>{t('hub.xiangqi')}</h1><p className="lede">{t('xiangqi.lede')}</p>
      <nav aria-label={t('home.modes')}><ul className="modes">{modes.map(({ route, move }) => <li key={route}>
        <Link to={'/xiangqi/' + route} state={route === 'analysis' ? openingState : undefined}
          className={'mode' + (focus === move ? ' lit' : '')}
          onMouseEnter={() => setFocus(move)} onMouseLeave={() => setFocus(null)}
          onFocus={() => setFocus(move)} onBlur={() => setFocus(null)}>
          <span className="mode-sq" aria-hidden="true">{formatMove(opening, move, language)}</span>
          <span className="mode-name">{t('home.' + route)}</span>
          <span className="mode-desc">{t('xiangqi.' + route + 'Desc')}</span>
        </Link>
      </li>)}</ul></nav>
    </div>
  </div>;
}

function initialFrames(fromOpening: boolean) {
  const afterOpening = fromOpening ? play(opening, openingMoves[1]) : null;
  return afterOpening ? [opening, afterOpening] : [opening];
}

function capturedPieces(frames: readonly Position[], cursor: number) {
  const captured: Record<Side, number[]> = { red: [], black: [] };
  for (const [index, move] of frames[cursor].moves.entries()) {
    const before = frames[index];
    const piece = before.cells[moveTo(move)];
    if (piece) captured[before.turn].push(piece);
  }
  for (const side of sides) {
    captured[side].sort((a, b) => captureOrder.indexOf((a - 1) % 7 + 1) - captureOrder.indexOf((b - 1) % 7 + 1));
  }
  return captured;
}

function XiangqiScoreboard({ board, captured, human, thinking, resultTitle }: {
  board: Position; captured: Record<Side, number[]>; human?: Side; thinking: boolean; resultTitle: string;
}) {
  const { t } = useTranslation();
  const checked = inCheck(board);
  const status = board.outcome ? t(resultTitle) : checked ? t('xiangqi.inCheck', { side: t(sideName(board.turn)) })
    : thinking ? t('ai.thinking') : t('xiangqi.toMove', { side: t(sideName(board.turn)) });
  return <div className="scoreboard">
    {sides.map(side => <div key={side}
      className={'tally xiangqi-tally' + (board.turn === side && !board.outcome ? ' to-move' : '')}>
      <XiangqiPiece piece={side === 'red' ? 7 : 14} />
      <strong>{human ? side === human ? t('ai.you') : 'AI' : t(sideName(side))}</strong>
      {human && <span className="tally-name">{t(sideName(side))}</span>}
      <div className="xiangqi-captured">{captured[side].map((piece, index) =>
        <span key={index} role="img" aria-label={t('xiangqi.pieceNames.' + PIECES[piece])}><XiangqiPiece piece={piece} /></span>)}</div>
    </div>)}
    <p className={'turn' + (!board.outcome && (checked || thinking) ? ' thinking' : '')} aria-live="polite">
      {status}{board.repeats > 0 && <span className="xiangqi-repetition"> · {t('xiangqi.repetition')}</span>}
    </p>
  </div>;
}

function SearchSlider({ id, title, value, min, max, step, label, ticks, onChange, onCommit }: {
  id: string; title: string; value: number; min: number; max: number; step: number; label: string;
  ticks: number[]; onChange: (value: number) => void; onCommit?: (value: number) => void;
}) {
  return <>
    <div className="time-head"><h2 id={id}>{title}</h2><output className="num">{label}</output></div>
    <Slider.Root className="slider" value={[value]} min={min} max={max} step={step}
      onValueChange={([next]) => onChange(next)} onValueCommit={onCommit && (([next]) => onCommit(next))}>
      <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
      <Slider.Thumb className="slider-thumb" aria-labelledby={id} aria-valuetext={label} />
    </Slider.Root>
    <div className="slider-ticks num" aria-hidden="true">{ticks.map(tick => <span key={tick}>{tick}</span>)}</div>
  </>;
}

export function XiangqiPlay({ mode }: { mode: 'ai' | 'pvp' | 'analysis' }) {
  const { t, i18n } = useTranslation();
  const { state } = useLocation();
  const ai = mode === 'ai', analysis = mode === 'analysis';
  const load = useXiangqiEngine(ai || analysis);
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const [frames, setFrames] = useState(() => initialFrames(analysis && state?.fromOpening === true));
  const [cursor, setCursor] = useState(frames.length - 1);
  const [human, setHuman] = useState<Side>('red');
  const [flipped, setFlipped] = useState(false);
  const [confirmSide, setConfirmSide] = useState<Side | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [level, setLevel] = useState(2);
  const [time, setTime] = useState(3);
  const [drawPreference, setDrawPreference] = useState(drawPreferences.preferWin);
  const [avoidRepetition, setAvoidRepetition] = useState(true);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [visitSetting, setVisitSetting] = useState(analysisVisits.initial);
  const [visitTarget, setVisitTarget] = useState(analysisVisits.initial);
  const [analysing, setAnalysing] = useState(false);
  const [results, setResults] = useState<Record<string, SearchInfo>>({});
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [candidatePreview, setCandidatePreview] = useState(noCandidatePreview);
  // Tied to the position it was recorded on, so it lapses by itself after a move or navigation.
  const [boardHover, setBoardHover] = useState<{ key: string; square: Square } | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [draft, setDraft] = useState('');
  const [importError, setImportError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const board = frames[cursor];
  const total = frames.length - 1;
  const key = positionKey(board);
  const info = results[key];
  const aiTurn = ai && board.turn !== human && !board.outcome;
  const floor = ai && human === 'black' ? 1 : 0;
  const language = i18n.resolvedLanguage ?? 'en';
  const captured = useMemo(() => capturedPieces(frames, cursor), [frames, cursor]);

  const applyMove = useCallback((move: Move) => {
    const next = play(board, move);
    if (!next) return;
    const branch = [...frames.slice(0, cursor + 1), next];
    if (analysis && cursor < total) setResults(previous => pruneAnalysisResults(previous, branch));
    setFrames(branch);
    setCursor(cursor + 1);
    setDismissed(false);
    setAnalysing(false);
    setCandidatePreview(noCandidatePreview);
    setCopyStatus('');
    playMoveSound();
    if (next.outcome) playEndSound();
  }, [board, analysis, cursor, frames, total]);

  function resetLine(next: Position[]) {
    setFrames(next); setCursor(next.length - 1);
    setDismissed(false); setFailed(false); setPaused(false); setAnalysing(false);
    setCandidatePreview(noCandidatePreview); setResults({}); setCopyStatus(''); setShowAllCandidates(false);
  }

  function restart(side = human) {
    setHuman(side);
    setConfirmSide(null);
    setConfirmReset(false);
    resetLine(initialFrames(false));
  }

  const playSettings = useEffectEvent(() => ({ level: strengths[level], time, drawPreference, avoidRepetition }));
  useEffect(() => {
    if (!engine || !aiTurn || failed) return;
    const settings = playSettings();
    const options = playSearchOptions(settings.level, settings.time);
    const request = engine.search({ fen: board.startFen, moves: board.moves }, {
      ...options, drawPreference: settings.drawPreference,
      avoidRepetition: settings.avoidRepetition && options.avoidRepetition,
    });
    let cancelled = false;
    void request.promise.then(result => {
      if (cancelled) return;
      const move = choosePlayMove(board, result, settings.level);
      if (move === null || !isLegal(board, move)) setFailed(true);
      else applyMove(move);
    }, () => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; engine.stop(request.id); };
  }, [engine, aiTurn, failed, board, applyMove]);

  const readAnalysis = useEffectEvent(() => results[key]);
  useEffect(() => {
    if (!engine || !analysis || paused || board.outcome || failed) return;
    const cached = readAnalysis();
    if (cached && (cached.solved || cached.visits >= visitTarget)) return;
    let cancelled = false;
    const update = (result: SearchInfo) => {
      if (!cancelled) setResults(previous => mergeAnalysisResult(previous, key, result));
    };
    const request = engine.search({ fen: board.startFen, moves: board.moves }, {
      sims: visitTarget + 1, rootVisitLimit: visitTarget, timeMs: Infinity, allCandidates: true,
    }, update);
    const started = window.setTimeout(() => { if (!cancelled) setAnalysing(true); }, 0);
    void request.promise.then(result => {
      window.clearTimeout(started);
      if (!cancelled) { update(result); setAnalysing(false); }
    }, () => {
      window.clearTimeout(started);
      if (!cancelled) { setAnalysing(false); setFailed(true); }
    });
    return () => { cancelled = true; window.clearTimeout(started); engine.stop(request.id); };
  }, [analysis, engine, board, key, paused, failed, visitTarget]);

  const browse = useCallback((ply: number) => {
    const clamped = Math.max(0, Math.min(total, ply));
    if (clamped === cursor) return;
    setCandidatePreview(noCandidatePreview); setAnalysing(false); setCursor(clamped);
  }, [cursor, total]);

  useEffect(() => {
    if (!analysis) return;
    function keydown(event: globalThis.KeyboardEvent) {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        (event.target as Element | null)?.closest?.('input, textarea, [role="dialog"], [role="slider"], .xiangqi-grid')) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        browse(cursor + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [analysis, browse, cursor]);

  function undo() {
    const next = Math.max(floor, cursor - (ai && board.turn === human ? 2 : 1));
    setFrames(frames.slice(0, next + 1)); setCursor(next); setDismissed(false); setFailed(false);
  }

  function importMoves() {
    try {
      resetLine(importRecord(draft));
      setShowImport(false); setImportError('');
    } catch (error) { setImportError((error as Error).message); }
  }

  function copy(text: string) {
    if (!navigator.clipboard) { setCopyStatus('analysis.copyError'); return; }
    void navigator.clipboard.writeText(text).then(() => setCopyStatus('analysis.copied'), () => setCopyStatus('analysis.copyError'));
  }

  function previewCandidate(input: PreviewInput, move: Move | null) {
    setCandidatePreview(previous => ({ ...previous, [input]: move, latest: move === null ? previous.latest : input }));
  }

  const allCandidates = useMemo(() => info?.moves.filter(candidate => candidate.visits > 0 || candidate.exact) ?? [], [info]);
  const compactCandidates = allCandidates.slice(0, defaultCandidateCount);
  const candidates = showAllCandidates ? allCandidates : compactCandidates;
  const activeCandidate = candidates.find(candidate => candidate.square === candidatePreview[candidatePreview.latest]) ??
    candidates.find(candidate => candidate.square === candidatePreview.pointer || candidate.square === candidatePreview.focus);
  // Score marks on destinations: a handful of credible candidates, one per point.
  const leader = compactCandidates[0];
  const credible = compactCandidates.filter(candidate => candidate.exact || candidate.visits >= (leader?.visits ?? 0) * markMinShare)
    .slice(0, markLimit);
  const hoveredSquare = boardHover?.key === key ? boardHover.square : null;
  const hoveredMark = activeCandidate ? undefined : credible.find(candidate => moveTo(candidate.square) === hoveredSquare);
  // Hovering a piece shows every searched move of that piece and dims the rest; no arrows, so moves along one line cannot overlap.
  const pieceCandidates = activeCandidate || hoveredMark || hoveredSquare === null ? []
    : compactCandidates.filter(candidate => moveFrom(candidate.square) === hoveredSquare);
  const marked = [...pieceCandidates, ...credible]
    .filter((candidate, index, list) => list.findIndex(other => moveTo(other.square) === moveTo(candidate.square)) === index);
  const marks: XiangqiMark[] = marked.map(candidate => ({
    move: candidate.square, label: candidateScore(candidate), best: candidate === leader,
    dim: pieceCandidates.length > 0 && !pieceCandidates.includes(candidate),
  }));
  const focusCandidate = activeCandidate ?? hoveredMark;
  const arrows = focusCandidate ? [focusCandidate.square] : pieceCandidates.length || !leader ? [] : [leader.square];
  const preview = focusCandidate && variation(board, focusCandidate.line, language, 4).preview;
  const terminal = resultValue(board);
  const evaluation = terminal === undefined ? info : { value: terminal, draw: Number(terminal === 0) };
  const odds = evaluation && probabilities(evaluation);
  const [red, draw, black] = odds ? board.turn === 'red' ? odds : [odds[2], odds[1], odds[0]] : [];
  const resultTitle = board.outcome?.winner == null ? 'over.draw' : ai ? (board.outcome.winner === human ? 'over.youWin' : 'over.youLose')
    : board.outcome.winner === 'red' ? 'xiangqi.redWins' : 'xiangqi.blackWins';
  const resultCause = board.outcome ? t('xiangqi.cause.' + board.outcome.cause) : '';
  const ready = Boolean(engine && !failed);
  const flip = <button type="button" className="btn icon quiet" aria-label={t('xiangqi.flip')} title={t('xiangqi.flip')}
    aria-pressed={flipped} onClick={() => setFlipped(!flipped)}><ArrowDownUp size={18} /></button>;

  return <div className={'page xiangqi-page' + (ai ? ' xiangqi-ai-page' : analysis ? ' analysis-page' : '')}>
    <PageHeader>{t('home.' + mode)}</PageHeader>
    <div className="play">
      <XiangqiScoreboard board={board} captured={captured} human={ai ? human : undefined} thinking={aiTurn && ready} resultTitle={resultTitle} />
      <div className="play-board">
        <XiangqiBoard position={board} onMove={applyMove} disabled={Boolean(board.outcome || aiTurn)}
          flipped={ai ? human === 'black' : flipped} arrows={analysis ? arrows : undefined}
          marks={analysis ? marks : undefined} focus={analysis && pieceCandidates.length ? hoveredSquare : undefined}
          onHover={analysis ? square => setBoardHover(square === null ? null : { key, square }) : undefined}
          preview={analysis ? preview : undefined} />
        {!ai && <div className="xiangqi-board-actions">
          {analysis && <MoveNavigator cursor={cursor} total={total} onNavigate={browse} />}
          {flip}
        </div>}
      </div>
      <aside className="side">
        {ai && !ready && <section className="section">
          {!engine && <EngineLine load={load} game="xiangqi" />}
          {failed && <p className="xiangqi-retry" role="alert">{t('ai.error')} <button className="btn" onClick={() => setFailed(false)}>{t('ai.retry')}</button></p>}
        </section>}
        {ai && <>
          <section className="section"><h2>{t('ai.youPlay')}</h2>
            <div className="choice" role="radiogroup" aria-label={t('ai.youPlay')}>
              {sides.map(side => <button key={side} type="button" role="radio" aria-checked={human === side}
                onClick={() => {
                  if (human === side) return;
                  if (cursor > 0 && !board.outcome) setConfirmSide(side);
                  else restart(side);
                }} className="btn">{t(side === 'red' ? 'xiangqi.playRed' : 'xiangqi.playBlack')}</button>)}
            </div>
          </section>
          <section className="section"><h2>{t('ai.strength')}</h2>
            <div className="levels" role="radiogroup" aria-label={t('ai.strength')}>
              {strengths.map((name, i) => <button key={name} type="button" role="radio" aria-checked={i === level}
                aria-label={t('ai.levels.' + name)} className={'level' + (i <= level ? ' on' : '')} onClick={() => setLevel(i)}><i /></button>)}
              <span className="level-name">{t('ai.levels.' + strengths[level])}</span>
            </div>
            <div className="xiangqi-play-preferences">
              <label>{t('xiangqi.drawPreference.title')}
                <select value={drawPreference} onChange={event => setDrawPreference(Number(event.target.value))}>
                  {Object.entries(drawPreferences).map(([key, cost]) => <option key={key} value={cost}>
                    {t('xiangqi.drawPreference.' + key)}
                  </option>)}
                </select>
              </label>
              <label><input type="checkbox" checked={avoidRepetition && level >= 2} disabled={level < 2}
                onChange={event => setAvoidRepetition(event.target.checked)} />{t('xiangqi.avoidRepetition')}</label>
            </div>
          </section>
          <section className="section">
            <SearchSlider id="xiangqi-time" title={t('ai.maxTime')} value={time} min={1} max={30} step={1}
              label={t('ai.seconds', { n: time })} ticks={[1, 10, 20, 30]} onChange={setTime} />
          </section>
        </>}
        {analysis && <>
          <section className="section"><h2>{t('analysis.winrate')}</h2>
            {odds ? <>
              <div className="xiangqi-odds num"><span>{t('xiangqi.red')} <strong>{red}%</strong></span>
                <span>{t('xiangqi.draw')} <strong>{draw}%</strong></span>
                <span><strong>{black}%</strong> {t('xiangqi.black')}</span></div>
              <div className="xiangqi-odds-bar" aria-hidden="true">
                <span className="red" style={{ width: red + '%' }} />
                <span className="draw" style={{ width: draw + '%' }} />
                <span className="black" style={{ width: black + '%' }} />
              </div>
              <p className="hint-text">{resultCause || t(info?.proofSource === 'checking_win' ? 'xiangqi.proven' : 'xiangqi.drawHalf')}</p>
            </> : <p className="muted">{t('analysis.empty')}</p>}
          </section>
          <section className="section"><h2>{t('analysis.candidates')}</h2>
            {candidates.length ? <>
              <p className="xiangqi-candidate-perspective">{t('xiangqi.candidateScore', { side: t(sideName(board.turn)) })}</p>
              <ul id="xiangqi-candidates" className="candidates xiangqi-candidates">{candidates.map((candidate, index) => <li key={candidate.square}
                data-move={candidate.square} className={(index === 0 ? 'top' : '') + (candidate === focusCandidate ? ' previewing' : '')}
                onMouseEnter={() => previewCandidate('pointer', candidate.square)} onMouseLeave={() => previewCandidate('pointer', null)}>
                <button type="button" onClick={() => applyMove(candidate.square)}
                  onFocus={() => previewCandidate('focus', candidate.square)} onBlur={() => previewCandidate('focus', null)}>
                  <span className="cand-sq">{formatMove(board, candidate.square, language)}</span>
                  <span className="cand-value num"><span>{candidateScore(candidate)}</span>
                    <small>{t('xiangqi.visits', { n: candidate.visits })}</small>
                  </span>
                  <span className="cand-line">{variation(board, candidate.line, language, 5).label}</span>
                </button>
              </li>)}</ul>
              {allCandidates.length > compactCandidates.length && <button type="button" className="btn xiangqi-candidate-toggle"
                aria-expanded={showAllCandidates} aria-controls="xiangqi-candidates" onClick={() => {
                  setShowAllCandidates(!showAllCandidates); setCandidatePreview(noCandidatePreview);
                }}>{t(showAllCandidates ? 'xiangqi.showTop' : 'xiangqi.showAll', { n: allCandidates.length })}</button>}
            </> : <p className="muted">{t('analysis.noMoves')}</p>}
          </section>
          {total > 1 && <Suspense fallback={null}><Trend title="xiangqi.trendTitle" points={frames.slice(1).map((frame, index) => {
            const value = resultValue(frame) ?? results[positionKey(frame)]?.value;
            return { ply: index + 1, winRate: value === undefined ? null : (1 + (frame.turn === 'red' ? value : -value)) * 50 };
          })} cursor={cursor} navigate={browse} /></Suspense>}
        </>}
        <section className="section xiangqi-history">
          <h2 id="xiangqi-history-title">{t('common.history')}</h2>
          {total > 0 ? <XiangqiRecord frames={frames} cursor={cursor} onNavigate={analysis ? browse : undefined} />
            : <p className="muted">{t(mode === 'pvp' ? 'xiangqi.pvpHint' : 'common.noMoves')}</p>}
          {analysis && <div className="xiangqi-record-actions">
            <button type="button" className="btn" onClick={() => { setDraft(''); setImportError(''); setShowImport(true); }}>{t('analysis.import')}</button>
            <button type="button" className="btn" disabled={!total && board.startFen === START_FEN}
              onClick={() => copy(exportRecord(board.startFen, frames[total].moves))}><ClipboardCopy size={15} />{t('analysis.copy')}</button>
            <button type="button" className="btn" onClick={() => copy(toFen(board))}><ClipboardCopy size={15} />{t('xiangqi.copyFen')}</button>
            <button type="button" className="btn" onClick={() => { if (total) setConfirmReset(true); else restart(); }}>
              <RotateCcw size={16} />{t('analysis.reset')}
            </button>
          </div>}
          {copyStatus && <p className="hint-text" role="status">{t(copyStatus)}</p>}
        </section>
        {analysis && <section className="section xiangqi-analysis-engine">
          <EngineLine load={load} game="xiangqi" />
          {failed && <p className="xiangqi-retry" role="alert">{t('analysis.failed')} <button className="btn" onClick={() => setFailed(false)}>{t('ai.retry')}</button></p>}
          <SearchSlider id="xiangqi-analysis-visits" title={t('xiangqi.analysisVisits')} value={visitSetting}
            min={analysisVisits.min} max={analysisVisits.max} step={analysisVisits.step}
            label={t('analysis.searches', { n: visitSetting })} ticks={[analysisVisits.min, 512, analysisVisits.max]}
            onChange={setVisitSetting} onCommit={value => {
              if (value !== visitTarget) setAnalysing(false);
              setVisitTarget(value); setPaused(false);
            }} />
          {ready && (info || analysing || paused || board.outcome) && <>
            <div className="engine-row xiangqi-search-status">
              <span className={'run' + (analysing && !paused ? ' running' : '')}><i />
                {t(paused ? 'analysis.paused' : analysing ? 'analysis.running' : 'analysis.done')}
              </span>
              {!board.outcome && !info?.solved && (analysing || paused) && <button type="button" className="btn" onClick={() => {
                setPaused(!paused);
                if (!paused) setAnalysing(false);
              }}>{t(paused ? 'analysis.resume' : 'analysis.pause')}</button>}
            </div>
            <p className="hint-text xiangqi-visit-progress">{info?.solved || board.outcome ? t('analysis.searches', { n: info?.visits ?? 0 })
              : t('xiangqi.visitProgress', { n: info?.visits ?? 0, target: visitTarget })}</p>
          </>}
        </section>}
        {!analysis && <section className="section btn-row">
          <button type="button" className="btn" onClick={undo} disabled={cursor <= floor}><Undo2 size={16} />{t('common.undo')}</button>
          <button type="button" className="btn primary" onClick={() => restart()}><RotateCcw size={16} />{t('common.newGame')}</button>
        </section>}
      </aside>
    </div>
    <Modal open={confirmReset} title={t('analysis.reset')} onOpenChange={setConfirmReset}>
      <p>{t('xiangqi.resetNote')}</p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" onClick={() => restart()}>{t('analysis.reset')}</button>
      </div>
    </Modal>
    <Modal open={!analysis && Boolean(board.outcome) && !dismissed} title={t(resultTitle)} onOpenChange={show => { if (!show) setDismissed(true); }}>
      <p>{resultCause}</p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => setDismissed(true)}>{t('over.view')}</button>
        <button type="button" className="btn primary" onClick={() => restart()}>{t('over.again')}</button>
      </div>
    </Modal>
    <Modal open={showImport} title={t('analysis.import')} onOpenChange={setShowImport}>
      <form className="import" onSubmit={event => { event.preventDefault(); importMoves(); }}>
        <label htmlFor="xiangqi-import">{t('xiangqi.recordHelp')}</label>
        <textarea id="xiangqi-import" rows={4} value={draft} onChange={event => setDraft(event.target.value)} aria-invalid={Boolean(importError)} />
        {importError && <p className="error" role="alert">{importError === 'fen' ? t('xiangqi.fenError') : t('analysis.importError', { n: importError })}</p>}
        <button className="btn primary" type="submit">{t('analysis.import')}</button>
      </form>
    </Modal>
    <Modal open={confirmSide !== null} title={t('ai.restartConfirm')} onOpenChange={show => { if (!show) setConfirmSide(null); }}>
      <p>{t('ai.restartNote')}</p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => setConfirmSide(null)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" onClick={() => { if (confirmSide !== null) restart(confirmSide); }}>{t('common.newGame')}</button>
      </div>
    </Modal>
  </div>;
}
