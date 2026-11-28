import { ClipboardCopy, RotateCcw, Undo2 } from 'lucide-react';
import { Slider } from 'radix-ui';
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { playEndSound, playMoveSound } from '../audio/sound';
import { MoveNavigator } from '../components/board/MoveNavigator';
import { EngineLine } from '../components/EngineLoader';
import { PageHeader } from '../components/layout/AppShell';
import { Modal } from '../components/ui/Modal';
import { levels as strengths } from '../engine/levels';
import { useGomokuEngine } from '../engine/loader';
import { analysisCandidates, candidateScore, formatExpectedScore, mergeAnalysisResult, pruneAnalysisResults, type AnalysisCandidate } from './analysis';
import { CENTER, isLegal, parseRecord, play, position, squareName, type Side } from './board';
import { GomokuBoard, type BoardMark } from './GomokuBoard';
import { choosePlayMove, playSearchOptions, type SearchInfo } from './search';
import '../styles/gomoku.css';
import '../styles/home.css';
import '../styles/analysis.css';

const Trend = lazy(() => import('../components/AnalysisTrend'));
const modes = [
  { route: 'ai', square: 127 }, { route: 'analysis', square: 129 }, // H9, J9
  { route: 'pvp', square: 114 }, { route: 'learn', square: 144 }, // J8, J10
] as const;
const analysisVisits = { min: 128, max: 2048, step: 128, initial: 512 };
const opening = position(parseRecord('H8 I9 K10 K9 L6'));
const openingChoices = modes.map(({ square }) => ({ square, side: opening.turn }));
const openingState = { fromOpening: true };
const turnName = (side: Side) => side === 1 ? 'common.black' : 'common.white';
const blackScore = (value: number, turn: Side) => (1 + (turn === 1 ? value : -value)) / 2;
const keep = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function GomokuHome() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [focus, setFocus] = useState<number | null>(null);
  const active = modes.find(mode => mode.square === focus);
  return <div className="home gomoku-home">
    <div className="home-board">
      <GomokuBoard board={opening} focus={active?.square} onHover={setFocus} allow={square => modes.some(mode => mode.square === square)}
        onMove={square => {
          const mode = modes.find(item => item.square === square);
          if (mode) navigate('/gomoku/' + mode.route, { state: mode.route === 'analysis' ? openingState : undefined });
        }}
        preview={openingChoices} />
    </div>
    <div className="home-text"><h1>{t('hub.gomoku')}</h1><p className="lede">{t('gomoku.lede')}</p>
      <nav aria-label={t('home.modes')}><ul className="modes">
        {modes.map(({ route, square }) => <li key={route}>
          <Link to={'/gomoku/' + route} state={route === 'analysis' ? openingState : undefined}
            className={'mode' + (focus === square ? ' lit' : '')}
            onMouseEnter={() => setFocus(square)} onMouseLeave={() => setFocus(null)}
            onFocus={() => setFocus(square)} onBlur={() => setFocus(null)}>
            <span className="mode-sq" aria-hidden="true">{squareName(square)}</span>
            <span className="mode-name">{t('home.' + route)}</span>
            <span className="mode-desc">{t('gomoku.' + route + 'Desc')}</span>
          </Link>
        </li>)}
      </ul></nav>
    </div>
  </div>;
}

export function GomokuPlay({ mode }: { mode: 'ai' | 'pvp' | 'analysis' }) {
  const { t } = useTranslation();
  const ai = mode === 'ai', analysis = mode === 'analysis';
  const { state } = useLocation();
  const fromOpening = analysis && state?.fromOpening === true;
  const load = useGomokuEngine(ai || analysis);
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const [moves, setMoves] = useState<number[]>(() => fromOpening ? [...opening.moves] : []);
  const [cursor, setCursor] = useState(fromOpening ? opening.moves.length : 0);
  const [human, setHuman] = useState<Side>(1);
  const [confirmSide, setConfirmSide] = useState<Side | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [level, setLevel] = useState(2);
  const [time, setTime] = useState(3);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [visitSetting, setVisitSetting] = useState(analysisVisits.initial);
  const [visitTarget, setVisitTarget] = useState(analysisVisits.initial);
  const [analysing, setAnalysing] = useState(false);
  const [results, setResults] = useState<Record<string, SearchInfo>>({});
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [draft, setDraft] = useState('');
  const [importError, setImportError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const historyList = useRef<HTMLOListElement>(null);
  const pvpHistory = useRef<HTMLDivElement>(null);
  const board = useMemo(() => position(moves.slice(0, cursor)), [cursor, moves]);
  const key = board.moves.join(',');
  const info = results[key];
  const aiTurn = ai && board.turn !== human && board.winner === null;
  const playable = board.winner === null && !aiTurn;
  const floor = ai && human === 2 ? 1 : 0;

  useLayoutEffect(() => {
    const list = ai ? historyList.current : pvpHistory.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [ai, moves.length]);

  const applyMove = useCallback((square: number) => {
    const next = play(board, square);
    if (!next) return;
    if (analysis && cursor < moves.length) setResults(previous => pruneAnalysisResults(previous, next.moves));
    setMoves([...next.moves]);
    setCursor(next.moves.length);
    setDismissed(false);
    setHover(null);
    playMoveSound();
    if (next.winner !== null) playEndSound();
  }, [board, analysis, cursor, moves.length]);

  function restart(side = human) {
    const starting = ai && side === 2 ? [CENTER] : [];
    setHuman(side); setMoves(starting); setCursor(starting.length);
    setConfirmSide(null);
    setConfirmReset(false);
    setDismissed(false); setFailed(false); setPaused(false); setHover(null);
    setResults({}); setCopyStatus(''); setShowAllCandidates(false);
    if (starting.length) playMoveSound();
  }

  const playSettings = useEffectEvent(() => ({ level: strengths[level], time }));
  useEffect(() => {
    if (!engine || !aiTurn || failed) return;
    const settings = playSettings();
    const start = performance.now();
    const request = engine.search(board.moves, playSearchOptions(settings.level, settings.time));
    let cancelled = false;
    let delay: number | undefined;
    void request.promise.then(result => {
      if (cancelled) return;
      const square = choosePlayMove(board, result, settings.level);
      if (square === null || !isLegal(board, square)) { setFailed(true); return; }
      delay = window.setTimeout(() => { if (!cancelled) applyMove(square); }, Math.max(0, 400 - (performance.now() - start)));
    }, () => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; window.clearTimeout(delay); engine.stop(request.id); };
  }, [engine, aiTurn, failed, board, applyMove]);

  const readAnalysis = useEffectEvent(() => results[key]);
  useEffect(() => {
    if (!engine || !analysis || paused || board.winner !== null || !board.moves.length || failed) return;
    const cached = readAnalysis();
    if (cached && (cached.solved || cached.visits >= visitTarget)) {
      setAnalysing(false);
      return;
    }
    let cancelled = false;
    const update = (result: SearchInfo) => {
      if (!cancelled) setResults(previous => mergeAnalysisResult(previous, key, result));
    };
    const request = engine.search(board.moves, {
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
    setHover(null); setAnalysing(false); setCursor(keep(ply, 0, moves.length));
  }, [moves.length]);

  useEffect(() => {
    if (!analysis) return;
    function keydown(event: globalThis.KeyboardEvent) {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        (event.target as Element | null)?.closest?.('input,textarea,button,[role=dialog]')) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        browse(cursor + (event.key === 'ArrowLeft' ? -1 : 1));
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [analysis, browse, cursor]);

  function undo() {
    const offset = ai && board.turn === human ? 2 : 1;
    const next = Math.max(floor, cursor - offset);
    setMoves(moves.slice(0, next)); setCursor(next); setDismissed(false); setFailed(false);
  }

  function importMoves() {
    try {
      const record = parseRecord(draft);
      setMoves(record); setCursor(record.length); setResults({}); setPaused(false);
      setShowImport(false); setImportError(''); setHover(null); setFailed(false);
    } catch (error) { setImportError((error as Error).message); }
  }

  const score = board.winner === null ? info && blackScore(info.value, board.turn)
    : board.winner === 0 ? .5 : Number(board.winner === 1);
  const openingGuide = analysis && board.moves.length === 0;
  const exactScore = board.winner !== null || Boolean(info?.solved || info?.moves[0]?.exact);
  const candidateTitle = t('gomoku.candidateScore', { side: t(turnName(board.turn)) });
  const allCandidates = useMemo(() => analysisCandidates(board, info?.moves ?? [], true), [board, info]);
  const compactCandidates = useMemo(() => analysisCandidates(board, info?.moves ?? []), [board, info]);
  const candidates = showAllCandidates ? allCandidates : compactCandidates;
  function candidateMark(candidate: AnalysisCandidate): BoardMark {
    const value = candidateScore(candidate);
    const visits = t('gomoku.visits', { n: candidate.visits });
    return {
      value,
      description: candidateTitle + ' ' + value + ' · ' + visits + (candidate.exact ? ' · ' + t('gomoku.exact') : ''),
      kind: candidate.exact ? 'proof' : 'estimate',
    };
  }
  const marks = new Map(compactCandidates.map(candidate => [candidate.square, candidateMark(candidate)]));
  if (openingGuide) marks.set(CENTER, {
    value: 'H8', description: t('gomoku.openingHint'), kind: 'opening',
  });
  const preview = candidates.find(move => move.square === hover)?.line.map((square, i) => ({
    square, side: i % 2 ? 3 - board.turn : board.turn, number: i + 1,
  })).slice(1);
  const resultTitle = board.winner === 0 ? 'over.draw' : ai ? (board.winner === human ? 'over.youWin' : 'over.youLose')
    : board.winner === 1 ? 'over.blackWins' : 'over.whiteWins';

  return <div className={'page gomoku-page' + (ai ? ' gomoku-ai-page' : analysis ? ' analysis-page' : '')}>
    <PageHeader>{t('home.' + mode)}</PageHeader>
    <div className="play">
      <div className="scoreboard">
        {([1, 2] as const).map(side => <div key={side} className={'tally gomoku-tally' + (board.turn === side && board.winner === null ? ' to-move' : '')}>
          <span className={'disc ' + (side === 1 ? 'black' : 'white')} aria-hidden="true" />
          <strong>{ai ? side === human ? t('ai.you') : 'AI' : t(turnName(side))}</strong>
          {ai && <span className="tally-name">{t(turnName(side))}</span>}
        </div>)}
        <p className={'turn' + (aiTurn && engine && !failed ? ' thinking' : '')} aria-live="polite">
          {board.winner !== null ? t(resultTitle) : aiTurn && engine && !failed ? t('ai.thinking') : t('common.toMove', { side: t(turnName(board.turn)) })}
        </p>
      </div>
      <div className="play-board">
        <GomokuBoard board={board} onMove={applyMove} allow={() => playable} marks={analysis ? marks : undefined}
          focus={analysis ? openingGuide ? CENTER : compactCandidates[0]?.square : undefined} preview={analysis ? preview : undefined}
          onHover={analysis ? setHover : undefined} />
        {analysis && <MoveNavigator cursor={cursor} total={moves.length} onNavigate={browse} />}
      </div>
      <aside className="side">
        {ai && (!engine || failed) && <section className="section">
          {!engine && <EngineLine load={load} game="gomoku" />}
          {failed && <p className="gomoku-retry" role="alert">{t('ai.error')} <button className="btn" onClick={() => setFailed(false)}>{t('ai.retry')}</button></p>}
        </section>}
        {ai && <>
          <section className="section"><h2>{t('ai.youPlay')}</h2>
            <div className="choice" role="radiogroup" aria-label={t('ai.youPlay')}>
              {([1, 2] as const).map(side => <button key={side} type="button" role="radio" aria-checked={human === side}
                onClick={() => {
                  if (human === side) return;
                  if (cursor > floor && board.winner === null) setConfirmSide(side);
                  else restart(side);
                }} className="btn">{t(side === 1 ? 'ai.black' : 'ai.white')}</button>)}
            </div>
          </section>
          <section className="section"><h2>{t('ai.strength')}</h2>
            <div className="levels" role="radiogroup" aria-label={t('ai.strength')}>
              {strengths.map((name, i) => <button key={name} type="button" role="radio" aria-checked={i === level}
                aria-label={t('ai.levels.' + name)} className={'level' + (i <= level ? ' on' : '')} onClick={() => setLevel(i)}><i /></button>)}
              <span className="level-name">{t('ai.levels.' + strengths[level])}</span>
            </div>
          </section>
          <section className="section">
            <div className="time-head"><h2 id="gomoku-time">{t('ai.maxTime')}</h2><output className="num">{t('ai.seconds', { n: time })}</output></div>
            <Slider.Root className="slider" value={[time]} min={1} max={30} step={1} onValueChange={([value]) => setTime(value)}>
              <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
              <Slider.Thumb className="slider-thumb" aria-labelledby="gomoku-time" aria-valuetext={t('ai.seconds', { n: time })} />
            </Slider.Root>
            <div className="slider-ticks num" aria-hidden="true"><span>1</span><span>10</span><span>20</span><span>30</span></div>
          </section>
        </>}
        {analysis && <>
          {!openingGuide && <section className="section"><h2>{t('analysis.winrate')}</h2>
            {score === undefined ? <p className="muted">{t('analysis.empty')}</p> : <>
              <div className="odds"><span>{t('common.black')} <strong>{formatExpectedScore(score, exactScore)}</strong></span>
                <span><strong>{formatExpectedScore(1 - score, exactScore)}</strong> {t('common.white')}</span></div>
              <div className="odds-bar"><span style={{ width: score * 100 + '%' }} /></div>
              <p className="hint-text">{t(info?.solved ? 'gomoku.proven' : 'gomoku.drawHalf')}</p>
            </>}
          </section>}
          <section className="section"><h2>{t('analysis.candidates')}</h2>
            {openingGuide ? <div className="gomoku-opening-guide">
              <button type="button" className="btn" onClick={() => applyMove(CENTER)}>H8</button>
              <span>{t('gomoku.openingHint')}</span>
            </div> : candidates.length ? <>
              <p className="gomoku-candidate-perspective">{candidateTitle}</p>
              <ul id="gomoku-candidates" className="candidates gomoku-candidates">{candidates.map((candidate, i) => <li key={candidate.square}
                className={i === 0 ? 'top' : undefined} onMouseEnter={() => setHover(candidate.square)} onMouseLeave={() => setHover(null)}>
                <span className="cand-sq">{squareName(candidate.square)}</span>
                <span className="cand-value num" title={candidateMark(candidate).description}>
                  <span>{candidateScore(candidate)}</span>
                  <small>{t('gomoku.visits', { n: candidate.visits })}</small>
                </span>
                <span className="cand-line">
                  {candidate.exact && <small>{t('gomoku.exact')}</small>}
                  {candidate.equivalents > 1 && <small>{t('gomoku.symmetric', { n: candidate.equivalents })}</small>}
                  {candidate.line.slice(1).map(squareName).join(' ')}
                </span>
              </li>)}</ul>
              {allCandidates.length > compactCandidates.length && <button type="button" className="btn gomoku-candidate-toggle"
                aria-expanded={showAllCandidates} aria-controls="gomoku-candidates" onClick={() => {
                  setShowAllCandidates(!showAllCandidates); setHover(null);
                }}>{t(showAllCandidates ? 'gomoku.showTop' : 'gomoku.showAll', { n: allCandidates.length })}</button>}
            </> : <p className="muted">{t('analysis.noMoves')}</p>}
          </section>
          {moves.length > 1 && <Suspense fallback={null}><Trend points={moves.map((_, i) => {
            const prefix = moves.slice(0, i + 1).join(',');
            return { ply: i + 1, winRate: results[prefix] ? blackScore(results[prefix].value, i % 2 ? 1 : 2) * 100 : null };
          })} cursor={cursor} navigate={browse} /></Suspense>}
        </>}
        <section className="section gomoku-history">
          <h2 id="gomoku-history-title">{t('common.history')}</h2>
          {!moves.length ? <p className="muted">{t(mode === 'pvp' ? 'gomoku.pvpHint' : 'common.noMoves')}</p>
            : mode === 'pvp' ? <div className="moves-table" ref={pvpHistory} tabIndex={0} aria-labelledby="gomoku-history-title">
              <table className="num">
                <thead><tr><th scope="col">#</th><th scope="col">{t('moves.side')}</th><th scope="col">{t('moves.square')}</th></tr></thead>
                <tbody>{moves.map((square, i) => <tr key={i} aria-current={cursor === i + 1 ? 'step' : undefined}>
                  <td>{i + 1}</td><td><i className={'disc ' + (i % 2 ? 'white' : 'black')} aria-hidden="true" />{' '}
                    {t(turnName(i % 2 ? 2 : 1))}</td><td>{squareName(square)}</td>
                </tr>)}</tbody>
              </table>
            </div> : <ol className="gomoku-record" ref={historyList} aria-labelledby="gomoku-history-title"
            tabIndex={ai ? 0 : undefined}>{moves.map((square, i) => <li key={i}>
            <button type="button" className="move-link" onClick={() => { if (analysis) browse(i + 1); }} disabled={!analysis}
              aria-current={cursor === i + 1 ? 'step' : undefined}><i className={'disc ' + (i % 2 ? 'white' : 'black')} />{squareName(square)}</button>
          </li>)}</ol>}
          {analysis && <div className="btn-row record-actions">
            <button type="button" className="btn" onClick={() => { setDraft(''); setImportError(''); setShowImport(true); }}>{t('analysis.import')}</button>
            <button type="button" className="btn" disabled={!moves.length} onClick={() => {
              void navigator.clipboard.writeText(moves.map(squareName).join(' ')).then(() => setCopyStatus('analysis.copied'), () => setCopyStatus('analysis.copyError'));
            }}><ClipboardCopy size={15} />{t('analysis.copy')}</button>
            <button type="button" className="btn" onClick={() => { if (moves.length) setConfirmReset(true); else restart(); }}>
              <RotateCcw size={16} />{t('analysis.reset')}
            </button>
          </div>}
          {copyStatus && <p className="hint-text" role="status">{t(copyStatus)}</p>}
        </section>
        {analysis && <section className="section gomoku-analysis-engine">
          <EngineLine load={load} game="gomoku" />
          {failed && <p className="gomoku-retry" role="alert">{t('analysis.failed')} <button className="btn" onClick={() => setFailed(false)}>{t('ai.retry')}</button></p>}
          <div className="time-head"><h2 id="gomoku-analysis-visits">{t('gomoku.analysisVisits')}</h2>
            <output className="num">{t('analysis.searches', { n: visitSetting })}</output></div>
          <Slider.Root className="slider" value={[visitSetting]} min={analysisVisits.min} max={analysisVisits.max}
            step={analysisVisits.step} onValueChange={([value]) => setVisitSetting(value)}
            onValueCommit={([value]) => { setVisitTarget(value); setPaused(false); }}>
            <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
            <Slider.Thumb className="slider-thumb" aria-labelledby="gomoku-analysis-visits"
              aria-valuetext={t('analysis.searches', { n: visitSetting })} />
          </Slider.Root>
          <div className="slider-ticks num" aria-hidden="true"><span>{analysisVisits.min}</span><span>1024</span>
            <span>{analysisVisits.max}</span></div>
          {engine && !failed && !openingGuide && (info || analysing || paused || board.winner !== null) && <>
            <div className="engine-row gomoku-search-status">
              <span className={'run' + (analysing && !paused ? ' running' : '')}><i />
                {t(paused ? 'analysis.paused' : analysing ? 'analysis.running' : 'analysis.done')}
              </span>
              {board.winner === null && !info?.solved && (analysing || paused) &&
                <button className="btn" onClick={() => {
                  setPaused(!paused);
                  if (!paused) setAnalysing(false);
                }}>{t(paused ? 'analysis.resume' : 'analysis.pause')}</button>}
            </div>
            <p className="hint-text gomoku-visit-progress">
              {info?.solved || board.winner !== null ? t('analysis.searches', { n: info?.visits ?? 0 })
                : t('gomoku.visitProgress', { n: info?.visits ?? 0, target: visitTarget })}
            </p>
          </>}
        </section>}
        {!analysis && <section className="section btn-row">
          <button type="button" className="btn" onClick={undo} disabled={cursor <= floor}><Undo2 size={16} />{t('common.undo')}</button>
          <button type="button" className="btn primary" onClick={() => restart()}><RotateCcw size={16} />{t('common.newGame')}</button>
        </section>}
      </aside>
    </div>
    <Modal open={confirmReset} title={t('analysis.reset')} onOpenChange={setConfirmReset}>
      <p>{t('gomoku.resetNote')}</p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" onClick={() => restart()}>{t('analysis.reset')}</button>
      </div>
    </Modal>
    <Modal open={!analysis && board.winner !== null && !dismissed} title={t(resultTitle)} onOpenChange={show => { if (!show) setDismissed(true); }}>
      {board.line.length > 0 && <p>{t('gomoku.line', { n: board.line.length })}</p>}
      <div className="btn-row"><button className="btn" onClick={() => setDismissed(true)}>{t('over.view')}</button>
        <button className="btn primary" onClick={() => restart()}>{t('over.again')}</button></div>
    </Modal>
    <Modal open={showImport} title={t('analysis.import')} onOpenChange={setShowImport}>
      <form className="import" onSubmit={event => { event.preventDefault(); importMoves(); }}>
        <label htmlFor="gomoku-import">{t('gomoku.recordHelp')}</label>
        <textarea id="gomoku-import" rows={4} value={draft} onChange={event => setDraft(event.target.value)} aria-invalid={Boolean(importError)} />
        {importError && <p className="error" role="alert">{t('analysis.importError', { n: importError })}</p>}
        <button className="btn primary" type="submit">{t('analysis.import')}</button>
      </form>
    </Modal>
    <Modal open={confirmSide !== null} title={t('ai.restartConfirm')} onOpenChange={show => { if (!show) setConfirmSide(null); }}>
      <p>{t('ai.restartNote')}</p>
      <div className="btn-row"><button className="btn" onClick={() => setConfirmSide(null)}>{t('common.cancel')}</button>
        <button className="btn primary" onClick={() => { if (confirmSide !== null) restart(confirmSide); }}>{t('common.newGame')}</button></div>
    </Modal>
  </div>;
}
