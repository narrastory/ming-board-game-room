import { Tabs } from 'radix-ui';
import { lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { CandidateList, EngineStatus, MoveRecord, WinBar } from '../components/AnalysisPanels';
import { GameBoard } from '../components/board/GameBoard';
import type { BoardMark } from '../components/board/Board';
import { MoveNavigator } from '../components/board/MoveNavigator';
import { EngineLoader } from '../components/EngineLoader';
import { GameOverDialog } from '../components/GameOverDialog';
import { PageHeader } from '../components/layout/AppShell';
import { useEngine } from '../engine/loader';
import { candidateLabel, previewLine, rankedMoves, showBoardMark, toBlackTrend } from '../game/analysis';
import { beginGame, navigate, type Frame } from '../game/state';
import { useGame } from '../game/useGame';
import { usePositionAnalysis } from '../game/usePositionAnalysis';
import '../styles/analysis.css';

const Trend = lazy(() => import('../components/AnalysisTrend'));
const narrow = window.matchMedia('(width < 900px)');
const hoverable = window.matchMedia('(hover: hover)');
const subscribeWidth = (change: () => void) => {
  narrow.addEventListener('change', change);
  return () => narrow.removeEventListener('change', change);
};

export default function Analysis() {
  const { t } = useTranslation();
  const load = useEngine();
  const { state, frame, animated, passedSide, showResult, setShowResult, place, replace } = useGame();
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const analysis = usePositionAnalysis(engine, frame, state.frames);
  const { info } = analysis.result;
  const mobile = useSyncExternalStore(subscribeWidth, () => narrow.matches);
  const [hover, setHover] = useState<{ frame: Frame; square: number }>();
  const move = (square: number) => { setHover(undefined); place(square); };
  const restart = () => { setHover(undefined); replace(beginGame()); };

  const browse = useCallback((ply: number) => {
    const next = navigate(state, ply);
    if (next !== state) {
      setHover(undefined);
      replace(next);
    }
  }, [state, replace]);

  useEffect(() => {
    function navigateKeys(event: KeyboardEvent) {
      if (!engine || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || showResult ||
          !(event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return;
      if ((event.target as Element | null)?.closest?.('input,textarea,[contenteditable],[role=dialog],[role=tablist]')) return;
      event.preventDefault();
      browse(state.cursor + (event.key === 'ArrowRight' ? 1 : -1));
    }
    window.addEventListener('keydown', navigateKeys);
    return () => window.removeEventListener('keydown', navigateKeys);
  }, [engine, browse, state.cursor, showResult]);

  const candidates = rankedMoves(info);
  const best = candidates.find(candidate => candidate.sq === info?.best);
  const marks = new Map<number, BoardMark>(candidates.filter(candidate => showBoardMark(candidate, info)).map(candidate => [candidate.sq, {
    value: candidateLabel(candidate),
    exact: candidate.exact !== undefined,
    best: candidate.sq === info?.best,
    faint: best !== undefined && best.q - candidate.q > 0.2,
  }]));
  function hoverSquare(square: number | null) {
    setHover(square === null || !hoverable.matches ? undefined : { frame, square });
  }
  const ghosts = !mobile && hover?.frame === frame ? previewLine(frame.game, candidates.find(move => move.sq === hover.square)) : undefined;
  const points = state.frames.map((position, ply) => ({ ply, winRate: toBlackTrend(position, analysis.results.get(position)?.info) }));
  const trend = (
    <>
      <WinBar frame={frame} info={info} />
      <Suspense fallback={null}><Trend points={points} cursor={state.cursor} navigate={browse} /></Suspense>
    </>
  );
  const shortlist = (
    <>
      <CandidateList moves={candidates} best={info?.best} onHover={hoverSquare} />
      {engine && <EngineStatus engine={engine} analysis={analysis} terminal={frame.terminal} retryEngine={load.retry} />}
    </>
  );
  const record = <MoveRecord state={state} navigate={browse} replace={replace} reset={restart} />;

  return (
    <div className="page analysis-page">
      <PageHeader>{t('home.analysis')}</PageHeader>
      <div className="game-layout">
        <div className="game-board">
          {engine ? (
            <>
              <GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={move}
                marks={marks} onHover={hoverSquare} preview={ghosts} onWheelStep={step => browse(state.cursor + step)} />
              <MoveNavigator cursor={state.cursor} total={state.frames.length - 1} onNavigate={browse} />
            </>
          ) : <EngineLoader load={load} />}
        </div>
        {engine && (mobile ? (
          <Tabs.Root defaultValue="trend" className="analysis-tabs">
            <Tabs.List className="tabs-list" aria-label={t('home.analysis')}>
              <Tabs.Trigger value="trend">{t('analysis.trend')}</Tabs.Trigger>
              <Tabs.Trigger value="candidates">{t('analysis.candidateTab')}</Tabs.Trigger>
              <Tabs.Trigger value="moves">{t('analysis.moves')}</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content className="game-sidebar" value="trend">{trend}</Tabs.Content>
            <Tabs.Content className="game-sidebar" value="candidates">{shortlist}</Tabs.Content>
            <Tabs.Content className="game-sidebar" value="moves">{record}</Tabs.Content>
          </Tabs.Root>
        ) : <aside className="game-sidebar">{trend}{shortlist}{record}</aside>)}
      </div>
      <GameOverDialog open={showResult} game={frame.game} onClose={() => setShowResult(false)} onAgain={restart} />
    </div>
  );
}
