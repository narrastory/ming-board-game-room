import { ArrowDownUp, ChartLine, ClipboardCopy, RotateCcw, Undo2 } from 'lucide-react';
import { Slider } from 'radix-ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { playEndSound, playMoveSound } from '../audio/sound';
import { CandidatePanel, CandidateStats, ScoreNumber, ScorePanel, TrendPanel } from '../components/AnalysisSections';
import { MoveNavigator, useMoveShortcuts } from '../components/board/MoveNavigator';
import { BranchToast } from '../components/BranchToast';
import { EngineBoard, EngineReady } from '../components/EngineLoader';
import { PageHeader } from '../components/layout/AppShell';
import { PlaySettings, SettingsSummary } from '../components/PlaySettings';
import { Modal } from '../components/ui/Modal';
import { HOME_MODES } from '../config';
import { levels } from '../engine/levels';
import { useQuoridorEngine } from '../engine/loader';
import { precedingAnalysis } from '../game/analysis';
import { useAnalysisReview } from '../game/useAnalysisReview';
import { useBranchUndo } from '../game/useBranchUndo';
import { actionName, parseAction, sideIndex, type Action, type Player } from './actions';
import { ANALYSIS_VISITS, analysisOptions, candidateLabel, exportRecord, importRecord, mergeAnalysisResult, positionKey, pruneAnalysisResults, variation, winRate } from './analysis';
import { goalDistance, initial, play, type Position } from './board';
import { QuoridorBoard, WallIntentText, type Intent, type Mark } from './QuoridorBoard';
import { ActionLabel, QuoridorRecord } from './QuoridorRecord';
import { choosePlayMove, playSearchOptions, type SearchInfo } from './search';
import '../styles/home.css';
import '../styles/analysis.css';

const opening = initial();
const movesByMode = { ai: 'e8', analysis: 'd1h', pvp: 'd9', learn: 'f9' };
const modes = HOME_MODES.map(route => ({ route, action: parseAction(movesByMode[route]) }));
const openingChoices = modes.map(({ action }) => ({ action, step: 0 }));
const allowOpening = (action: Action) => modes.some(mode => mode.action === action);
const players = ['north', 'south'] as const;
const sideKey = (side: Player) => side === 'north' ? 'quoridor.black' : 'quoridor.white';

export function QuoridorHome() {
  const { t } = useTranslation(), navigate = useNavigate();
  const [focus, setFocus] = useState<Action | null>(null);
  return <div className="home quoridor-home">
    <div className="home-board">
      <QuoridorBoard position={opening} bottom="north" last={null} allow={allowOpening}
        preview={openingChoices} focusAction={focus} onAction={action => {
          const mode = modes.find(item => item.action === action);
          if (mode) navigate('/quoridor/' + mode.route);
        }} />
    </div>
    <div className="home-text">
      <h1>{t('hub.quoridor')}</h1><p className="lede">{t('quoridor.lede')}</p>
      <nav aria-label={t('home.modes')}><ul className="modes">{modes.map(({ route, action }) => <li key={route}>
        <Link to={'/quoridor/' + route} className={'mode' + (focus === action ? ' lit' : '')}
          onMouseEnter={() => setFocus(action)} onMouseLeave={() => setFocus(null)}
          onFocus={() => setFocus(action)} onBlur={() => setFocus(null)}>
          <span className="mode-sq" aria-hidden="true">{actionName(action)}</span>
          <span className="mode-name">{t('home.' + route)}</span>
          <span className="mode-desc">{t('quoridor.' + route + 'Desc')}</span>
        </Link>
      </li>)}</ul></nav>
    </div>
  </div>;
}

function Scoreboard({ board, intent, resultTitle, human, thinking, hint }: {
  board: Position; intent: Intent | null; resultTitle: string;
  human?: Player; thinking?: boolean; hint?: boolean;
}) {
  const { t } = useTranslation();
  const status = board.winner ? t(resultTitle) : thinking ? t('ai.thinking') : human === board.turn ? t('ai.yourTurn') :
    t('quoridor.toMove', { side: t(sideKey(board.turn)) });
  return <div className="scoreboard">
    {players.map(side => {
      const n = board.stock[sideIndex(side)];
      return <div key={side}
        className={'tally quoridor-tally' + (!board.winner && board.turn === side ? ' to-move' : '')}>
        <span className={'quoridor-pawn ' + (side === 'north' ? 'black' : 'white')} aria-hidden="true" />
        <strong>{human ? side === human ? t('ai.you') : 'AI' : t(sideKey(side))}</strong>
        {human && <span className="tally-name">{t(sideKey(side))}</span>}
        <div className="quoridor-stock" aria-label={t('quoridor.wallsLeft', { n })}>
          {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < n ? 'on' : ''} />)}
          <span>{t('quoridor.walls', { n })}</span>
        </div>
        <div className="quoridor-distance">{t('quoridor.distance', { n: goalDistance(board, side) })}</div>
      </div>;
    })}
    <p className={'turn' + (thinking ? ' thinking' : '')} aria-live="polite">
      {intent?.kind === 'wall' ? <WallIntentText intent={intent} turn={board.turn} /> : status}
      {hint && !intent && !board.winner && !thinking && board.moves.length < 2 && <span className="quoridor-opening-hint">
        <span className="quoridor-pointer-hint">{t('quoridor.hint')}</span>
        <span className="quoridor-touch-hint">{t('quoridor.touchHint')}</span>
      </span>}
    </p>
  </div>;
}

function SearchSlider({ id, title, label, value, min, max, step, ticks, onChange, onCommit }: {
  id: string; title: string; label: string; value: number; min: number; max: number; step: number;
  ticks: number[]; onChange: (value: number) => void; onCommit?: (value: number) => void;
}) {
  return <>
    <div className="time-head"><h2 id={id}>{title}</h2><output className="num">{label}</output></div>
    <Slider.Root className="slider" value={[value]} min={min} max={max} step={step}
      onValueChange={([next]) => onChange(next)} onValueCommit={onCommit && (([next]) => onCommit(next))}>
      <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
      <Slider.Thumb className="slider-thumb" aria-labelledby={id} aria-valuetext={label} />
    </Slider.Root>
    <div className="slider-ticks num" aria-hidden="true">{ticks.map(value => <span key={value}>{value}</span>)}</div>
  </>;
}

export function QuoridorPlay({ mode }: { mode: 'ai' | 'pvp' | 'analysis' }) {
  const { t } = useTranslation();
  const goTo = useNavigate();
  const ai = mode === 'ai', analysis = mode === 'analysis';
  const load = useQuoridorEngine(ai || analysis);
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const [frames, setFrames] = useState<Position[]>([opening]);
  const [cursor, setCursor] = useState(0);
  const [bottom, setBottom] = useState<Player>('north');
  const [human, setHuman] = useState<Player>('north');
  const [confirmSide, setConfirmSide] = useState<Player | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [level, setLevel] = useState(2);
  const [time, setTime] = useState(3);
  const [failed, setFailed] = useState(false);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [results, setResults] = useState<Record<string, SearchInfo>>({});
  const [paused, setPaused] = useState(false);
  const [analysing, setAnalysing] = useState(false);
  const [visitSetting, setVisitSetting] = useState(ANALYSIS_VISITS);
  const [visitTarget, setVisitTarget] = useState(ANALYSIS_VISITS);
  const [showAll, setShowAll] = useState(false);
  const [pointed, setPointed] = useState<Action | null>(null);
  const [focused, setFocused] = useState<Action | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [draft, setDraft] = useState('');
  const [importError, setImportError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const branchUndo = useBranchUndo<{ frames: Position[]; results: Record<string, SearchInfo> }>();
  const { review, clearReview } = useAnalysisReview(analysis, loadRecord);
  const board = frames[cursor], total = frames.length - 1, key = positionKey(board);
  const info = results[key], ready = Boolean(engine && !failed);
  const aiTurn = ai && board.turn !== human && !board.winner;
  const floor = ai && human === 'south' ? 1 : 0;

  function clearPreview() {
    setPointed(null); setFocused(null); setIntent(null); setCopyStatus('');
  }
  function reset(next: Position[] = [opening], side = human) {
    branchUndo.clear(); clearReview();
    setFrames(next); setCursor(next.length - 1); setHuman(side);
    setDismissed(false); setFailed(false); setConfirmSide(null); setConfirmReset(false);
    setResults({}); setPaused(false); setAnalysing(false); setShowAll(false);
    clearPreview();
  }
  function apply(a: Action) {
    if (analysis && a === frames[cursor + 1]?.moves[cursor]) {
      navigate(cursor + 1);
      return;
    }
    const next = play(board, a);
    if (!next) return;
    if (analysis && cursor < total) branchUndo.remember({ frames, results }, cursor, total - cursor);
    else branchUndo.clear();
    const line = [...frames.slice(0, cursor + 1), next];
    setFrames(line); setCursor(cursor + 1); setAnalysing(false);
    if (analysis) setResults(previous => pruneAnalysisResults(previous, line));
    clearPreview();
    if (next.winner) playEndSound(ai ? next.winner === human ? 'win' : 'loss' : 'neutral');
    else playMoveSound();
  }
  function undoBranch() {
    const ply = branchUndo.branch?.ply;
    const previous = branchUndo.restore();
    if (!previous || ply === undefined) return;
    setFrames(previous.frames); setResults(previous.results); setCursor(ply); setAnalysing(false);
    clearPreview();
  }
  function undo() {
    const ply = Math.max(floor, cursor - (ai && board.turn === human ? 2 : 1));
    setFrames(frames.slice(0, ply + 1)); setCursor(ply); setDismissed(false); setFailed(false);
    clearPreview();
  }
  function navigate(ply: number) {
    const next = Math.min(total, Math.max(0, ply));
    if (next === cursor) return;
    branchUndo.clear();
    setCursor(next); setAnalysing(false); clearPreview();
  }
  useMoveShortcuts(cursor, total, navigate, analysis);

  const applyAI = useEffectEvent(apply);
  const playSettings = useEffectEvent(() => ({ level: levels[level], time }));
  useEffect(() => {
    if (!aiTurn || !engine || failed) return;
    const { level, time } = playSettings();
    let stale = false;
    const request = engine.search({ moves: board.moves }, playSearchOptions(level, time));
    void request.promise.then(result => {
      if (stale) return;
      const move = choosePlayMove(board, result, level);
      if (move !== null && play(board, move)) applyAI(move);
      else setFailed(true);
    }, () => { if (!stale) setFailed(true); });
    return () => { stale = true; engine.stop(request.id); };
  }, [engine, board, failed, aiTurn]);

  const cached = useEffectEvent(() => results[key]);
  useEffect(() => {
    if (!analysis || !engine || paused || failed || board.winner) return;
    const previous = cached();
    if (previous && (previous.solved || previous.visits >= visitTarget)) return;
    let stale = false;
    const update = (result: SearchInfo) => {
      if (!stale) setResults(old => mergeAnalysisResult(old, key, result));
    };
    const request = engine.search({ moves: board.moves }, analysisOptions(visitTarget), update);
    const timer = window.setTimeout(() => { if (!stale) setAnalysing(true); }, 0);
    void request.promise.then(result => {
      window.clearTimeout(timer);
      if (!stale) { update(result); setAnalysing(false); }
    }, () => {
      window.clearTimeout(timer);
      if (!stale) { setAnalysing(false); setFailed(true); }
    });
    return () => { stale = true; window.clearTimeout(timer); engine.stop(request.id); };
  }, [analysis, engine, board, key, paused, failed, visitTarget]);

  function loadRecord(record: string) {
    try {
      reset(importRecord(record)); setShowImport(false); setImportError('');
      return true;
    } catch (error) {
      setImportError((error as Error).message);
      return false;
    }
  }
  function copy() {
    branchUndo.clear();
    if (!navigator.clipboard) { setCopyStatus('analysis.copyError'); return; }
    void navigator.clipboard.writeText(exportRecord(frames[total].moves))
      .then(() => setCopyStatus('analysis.copied'), () => setCopyStatus('analysis.copyError'));
  }
  const title = ai && board.winner ? board.winner === human ? 'over.youWin' : 'over.youLose' :
    board.winner === 'south' ? 'quoridor.whiteWins' : 'quoridor.blackWins';
  const earlier = analysis && !info && !board.winner
    ? precedingAnalysis(cursor, ply => results[positionKey(frames[ply])]) : undefined;
  const displayBoard = earlier ? frames[earlier.ply] : board;
  const displayInfo = info ?? earlier?.info;
  const recommendations = displayInfo?.moves.filter(candidate => candidate.visits || candidate.exact) ?? [];
  const candidates = recommendations.toSorted((a, b) => b.visits - a.visits);
  const shortlistSize = 4;
  const shown = showAll ? candidates : candidates.slice(0, shortlistSize);
  const hoveredCandidate = earlier ? undefined : shown.find(candidate => candidate.action === (pointed ?? focused));
  const marks: Mark[] = (earlier ? [] : hoveredCandidate ? [hoveredCandidate] : recommendations.slice(0, 3)).map(candidate => ({
    action: candidate.action, label: candidateLabel(candidate.value), kind: candidate.action === info?.best ? 'best' : 'other',
  }));
  const ghosts = hoveredCandidate ? variation(board, hoveredCandidate.line, 4) : undefined;
  const moverWin = displayInfo ? winRate(displayInfo.value) : null;
  const black = board.winner ? board.winner === 'north' ? 100 : 0 :
    moverWin === null ? null : displayBoard.turn === 'north' ? moverWin : 100 - moverWin;
  const flip = <button type="button" className={'btn quiet' + (analysis ? ' icon' : '')}
    aria-label={t('quoridor.flip')} title={t('quoridor.flip')} aria-pressed={bottom === 'south'} onClick={() => {
      branchUndo.clear(); setBottom(bottom === 'north' ? 'south' : 'north');
    }}><ArrowDownUp size={analysis ? 18 : 16} />{!analysis && t('quoridor.flip')}</button>;
  function retry(key: string) {
    return failed && <p role="alert" className="quoridor-retry">{t(key)} <button type="button" className="btn" onClick={() => setFailed(false)}>{t('ai.retry')}</button></p>;
  }

  return <div className={'page quoridor-page' + (ai ? ' quoridor-ai-page' : analysis ? ' analysis-page' : '')}>
    <PageHeader>{t('home.' + mode)}</PageHeader>
    <div className="play">
      <Scoreboard board={board} intent={intent} resultTitle={title}
        human={ai ? human : undefined} thinking={Boolean(aiTurn && ready)} hint={!analysis} />
      <div className="play-board">
        <EngineBoard load={ai || analysis ? load : undefined} game="quoridor">
          <QuoridorBoard position={board} bottom={ai ? human : bottom} onAction={apply} onIntent={setIntent}
            disabled={Boolean(aiTurn || board.winner)} marks={analysis ? marks : undefined} preview={analysis ? ghosts : undefined}
            overlay={<BranchToast branch={branchUndo.branch} onUndo={undoBranch} />} />
        </EngineBoard>
        {analysis && <MoveNavigator cursor={cursor} total={total} onNavigate={navigate} endAction={flip} />}
        {mode === 'pvp' && <div className="flip-row">{flip}</div>}
      </div>
      <aside className="side">
        {ai && failed && <section className="section">{retry('ai.error')}</section>}
        {ai && <PlaySettings collapsed={cursor > 0} summary={<SettingsSummary items={[
          t(human === 'north' ? 'ai.sideBlack' : 'ai.sideWhite'), t('ai.levels.' + levels[level]), t('ai.perMove', { n: time }),
        ]} />}>
          <section className="section">
            <h2>{t('ai.youPlay')}</h2>
            <div className="choice" role="radiogroup" aria-label={t('ai.youPlay')}>
              {players.map(side => <button type="button" role="radio" key={side} aria-checked={side === human}
                className="btn" onClick={() => {
                  if (side !== human) {
                    if (total && !board.winner) setConfirmSide(side);
                    else reset([opening], side);
                  }
                }}>{t(side === 'north' ? 'quoridor.playBlack' : 'quoridor.playWhite')}</button>)}
            </div>
          </section>
          <section className="section"><h2>{t('ai.strength')}</h2>
            <div className="levels" role="radiogroup" aria-label={t('ai.strength')}>
              {levels.map((item, i) => <button type="button" role="radio" key={item} aria-checked={level === i}
                aria-label={t('ai.levels.' + item)} className={'level' + (i <= level ? ' on' : '')} onClick={() => setLevel(i)}><i /></button>)}
              <span className="level-name">{t('ai.levels.' + levels[level])}</span>
            </div>
          </section>
          <section className="section"><SearchSlider id="quoridor-time" title={t('ai.maxTime')} label={t('ai.seconds', { n: time })}
            value={time} min={1} max={30} step={1} ticks={[1, 10, 20, 30]} onChange={setTime} /></section>
        </PlaySettings>}
        {analysis && <>
          <ScorePanel title="analysis.winrate" previousPly={earlier?.ply} currentPly={cursor}
            note={black === null ? t('analysis.empty') : info?.solved && info.value > 0 ? t('quoridor.proven') : undefined}>
            <div className="odds quoridor-odds num">
              <span><i className="quoridor-pawn black" />{t('quoridor.black')} <ScoreNumber value={black === null ? '—' : black + '%'} /></span>
              <span><ScoreNumber value={black === null ? '—' : (100 - black) + '%'} /> {t('quoridor.white')}<i className="quoridor-pawn white" /></span>
            </div>
            <div className="odds-bar" aria-hidden="true" data-pending={black === null || undefined}>
              {black !== null && <span style={{ width: black + '%' }} />}
            </div>
          </ScorePanel>
          <CandidatePanel perspective={t('quoridor.candidateScore', { side: t(sideKey(displayBoard.turn)) })}
            sorted={candidates.some(candidate => !candidate.exact)}
            previousPly={shown.length ? earlier?.ply : undefined} controls={candidates.length > shortlistSize ?
              <button type="button" className="btn" aria-expanded={showAll} aria-controls="quoridor-candidates" onClick={() => {
                branchUndo.clear(); setShowAll(!showAll); setPointed(null); setFocused(null);
              }}>
                {t(showAll ? 'analysis.showTop' : 'analysis.showAll', { n: candidates.length })}
              </button> : undefined}>
            {shown.length ?
              <ul id="quoridor-candidates" className="candidates quoridor-candidates">
                {shown.map(candidate => <li key={candidate.action} data-move={candidate.action}
                  className={(candidate.action === displayInfo?.best ? 'top ' : '') + (hoveredCandidate === candidate ? 'previewing' : '')}
                  onPointerEnter={() => setPointed(candidate.action)} onPointerLeave={() => setPointed(null)}>
                  <button type="button" className="candidate-move" onClick={() => apply(candidate.action)}
                    onFocus={() => setFocused(candidate.action)} onBlur={() => setFocused(null)}>
                    <span className="cand-sq"><ActionLabel action={candidate.action} /></span>
                    <span className="cand-value num">{candidateLabel(candidate.value)}</span>
                    <span className="cand-line" title={candidate.line.slice(0, 12).map(actionName).join(' ')}>
                      {candidate.line.slice(1, 12).map((a, step) => <span key={step}><ActionLabel action={a} />{' '}</span>)}
                      {candidate.line.length > 12 ? '…' : ''}</span>
                    <CandidateStats visits={candidate.visits} maxVisits={candidates[0].visits} exact={candidate.exact} />
                  </button>
                </li>)}
              </ul> : <p className="muted">{t(!info && !board.winner ? 'analysis.empty' : 'analysis.noCandidates')}</p>}
          </CandidatePanel>
          <TrendPanel title="quoridor.trendTitle" cursor={cursor} navigate={navigate} review={review}
            points={frames.map((frame, ply) => {
              const evaluation = results[positionKey(frame)];
              const rate = frame.winner ? frame.winner === 'north' ? 100 : 0 :
                evaluation ? winRate(frame.turn === 'north' ? evaluation.value : -evaluation.value) : null;
              return { ply, winRate: rate, exact: Boolean(frame.winner || evaluation?.solved) };
            })} />
        </>}
        <section className="section quoridor-history"><h2 id="quoridor-history-title">{t('common.history')}</h2>
          {total ? <QuoridorRecord moves={frames[total].moves} cursor={cursor} onNavigate={analysis ? navigate : undefined} /> :
            <p className="muted">{t(mode === 'pvp' ? 'quoridor.noMoves' : 'common.noMoves')}</p>}
          {analysis && <div className="quoridor-record-actions">
            <button type="button" className="btn" onClick={() => {
              branchUndo.clear(); setDraft(''); setImportError(''); setShowImport(true);
            }}>{t('analysis.import')}</button>
            <button type="button" className="btn" disabled={!total} onClick={copy}><ClipboardCopy size={15} />{t('analysis.copy')}</button>
            <button type="button" className="btn" onClick={() => {
              branchUndo.clear(); if (total) setConfirmReset(true); else reset();
            }}>
              <RotateCcw size={16} />{t('analysis.reset')}</button>
          </div>}
          {copyStatus && <p className="hint-text" role="status">{t(copyStatus)}</p>}
        </section>
        {analysis ? <section className="section quoridor-analysis-engine">
          <EngineReady load={load} />{retry('analysis.failed')}
          <SearchSlider id="quoridor-analysis-visits" title={t('quoridor.analysisVisits')}
            label={t('analysis.searches', { n: visitSetting })} value={visitSetting} min={128} max={4096} step={128}
            ticks={[128, 512, 4096]} onChange={setVisitSetting} onCommit={value => {
              branchUndo.clear(); setVisitTarget(value); setPaused(false); setAnalysing(false);
            }} />
          {ready && <><div className="engine-row quoridor-search-status">
            <span className={'run' + (analysing && !paused ? ' running' : '')}><i />
              {t(paused ? 'analysis.paused' : analysing ? 'analysis.running' : 'analysis.done')}</span>
            {!board.winner && !info?.solved && (analysing || paused) && <button type="button" className="btn"
              onClick={() => { branchUndo.clear(); setPaused(!paused); setAnalysing(false); }}>{t(paused ? 'analysis.resume' : 'analysis.pause')}</button>}
          </div><p className="hint-text quoridor-visit-progress">{info?.solved || board.winner ?
            t('analysis.searches', { n: info?.visits ?? 0 }) : t('quoridor.visitProgress', { n: info?.visits ?? 0, target: visitTarget })}</p></>}
        </section> : <section className="section btn-row">
          <button type="button" className="btn" disabled={cursor <= floor} onClick={undo}><Undo2 size={16} />{t('common.undo')}</button>
          <button type="button" className={'btn' + (board.winner && dismissed ? ' primary' : '')} onClick={() => reset()}>
            <RotateCcw size={16} />{t(board.winner ? 'over.again' : 'common.newGame')}</button>
        </section>}
      </aside>
    </div>
    <Modal open={!analysis && !!board.winner && !dismissed} title={t(title)} onOpenChange={show => { if (!show) setDismissed(true); }}>
      {board.winner && <p>{t('quoridor.reached', { side: t(sideKey(board.winner)) })}</p>}
      <div className="btn-row over-actions">
        <button type="button" className="btn" onClick={() => setDismissed(true)}>{t('over.view')}</button>
        <button type="button" className="btn" onClick={() => void goTo('/quoridor/analysis', {
          state: { review: { record: exportRecord(frames[total].moves) } },
        })}><ChartLine size={16} />{t('over.review')}</button>
        <button type="button" className="btn primary" onClick={() => reset()}>{t('over.again')}</button>
      </div>
    </Modal>
    <Modal open={confirmSide !== null} title={t('ai.restartConfirm')} onOpenChange={show => { if (!show) setConfirmSide(null); }}>
      <p>{t('ai.restartNote')}</p><div className="btn-row">
        <button type="button" className="btn" onClick={() => setConfirmSide(null)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" onClick={() => { if (confirmSide) reset([opening], confirmSide); }}>
          {t('common.newGame')}</button>
      </div>
    </Modal>
    <Modal open={confirmReset} title={t('analysis.reset')} onOpenChange={setConfirmReset}>
      <p>{t('quoridor.resetNote')}</p><div className="btn-row">
        <button type="button" className="btn" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" onClick={() => reset()}>{t('analysis.reset')}</button>
      </div>
    </Modal>
    <Modal open={showImport} title={t('analysis.import')} onOpenChange={setShowImport}>
      <form className="import" onSubmit={event => { event.preventDefault(); loadRecord(draft); }}>
        <label htmlFor="quoridor-import">{t('analysis.importLabel')}</label>
        <p id="quoridor-record-help" className="hint-text">{t('quoridor.recordHelp')}</p>
        <textarea id="quoridor-import" rows={4} value={draft} placeholder="e8 e2 e6h d2" aria-describedby="quoridor-record-help"
          onChange={event => setDraft(event.target.value)} aria-invalid={!!importError} />
        {importError && <p className="error" role="alert">{importError.startsWith('token:') ?
          t('quoridor.tokenError', { token: importError.slice(6) }) : t('analysis.importError', { n: importError })}</p>}
        <div className="btn-row">
          <button type="button" className="btn" onClick={() => setShowImport(false)}>{t('common.cancel')}</button>
          <button type="submit" className="btn primary">{t('analysis.import')}</button>
        </div>
      </form>
    </Modal>
  </div>;
}
