import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CandidateList, EngineStatus, MoveRecord, WinBar } from '../components/AnalysisPanels';
import { TrendPanel } from '../components/AnalysisSections';
import { GameBoard, Scoreboard } from '../components/board/GameBoard';
import { BranchToast } from '../components/BranchToast';
import type { BoardMark } from '../components/board/Board';
import { MoveNavigator, useMoveShortcuts } from '../components/board/MoveNavigator';
import { BoardLoader } from '../components/EngineLoader';
import { GameOverDialog } from '../components/GameOverDialog';
import { PageHeader } from '../components/layout/AppShell';
import { gameLegal } from '../engine/board';
import { useEngine } from '../engine/loader';
import { candidateLabel, precedingAnalysis, previewLine, rankedMoves, showBoardMark, toBlackTrend } from '../game/analysis';
import { beginGame, importRecord, navigate, type Frame, type GameState } from '../game/state';
import { useAnalysisReview } from '../game/useAnalysisReview';
import { useBranchUndo } from '../game/useBranchUndo';
import { useGame } from '../game/useGame';
import { usePositionAnalysis } from '../game/usePositionAnalysis';
import '../styles/analysis.css';

const hoverable = window.matchMedia('(hover: hover)');

export default function Analysis() {
  const { t } = useTranslation();
  const load = useEngine();
  const { state, frame, animated, passedSide, showResult, setShowResult, place, replace } = useGame();
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const analysis = usePositionAnalysis(engine, frame, state.frames);
  const { info } = analysis.result;
  const [hover, setHover] = useState<{ frame: Frame; square: number }>();
  const { branch, remember, clear, restore } = useBranchUndo<GameState>();
  const { review, clearReview } = useAnalysisReview(true, record => {
    const imported = importRecord(record);
    if ('error' in imported) return false;
    clear();
    setHover(undefined);
    replace(imported.state);
    return true;
  });
  const move = (square: number) => {
    if (!gameLegal(frame.game).includes(square)) return;
    const original = state.frames[state.cursor + 1];
    if (original && original.square !== square) remember(state, state.cursor, state.frames.length - 1 - state.cursor);
    else clear();
    setHover(undefined);
    place(square);
  };
  const replaceRecord = (next: GameState) => {
    clearReview();
    clear();
    setHover(undefined);
    replace(next);
  };
  const restart = () => replaceRecord(beginGame());
  const undoBranch = () => {
    const original = restore();
    if (original) {
      setHover(undefined);
      replace(original);
    }
  };

  const browse = useCallback((ply: number) => {
    const next = navigate(state, ply);
    if (next !== state) {
      clear();
      setHover(undefined);
      replace(next);
    }
  }, [state, replace, clear]);
  useMoveShortcuts(state.cursor, state.frames.length - 1, browse, Boolean(engine) && !showResult);

  const candidates = rankedMoves(info);
  const earlier = !info && !frame.terminal
    ? precedingAnalysis(state.cursor, ply => analysis.results.get(state.frames[ply])?.info) : undefined;
  const best = candidates.find(candidate => candidate.sq === info?.best);
  const marks = new Map<number, BoardMark>(candidates.filter(candidate => showBoardMark(candidate, info)).map(candidate => [candidate.sq, {
    value: candidateLabel(candidate),
    exact: candidate.exact !== undefined,
    best: candidate.sq === info?.best,
    faint: best !== undefined && best.q - candidate.q > 0.2,
  }]));
  function hoverSquare(square: number | null) {
    setHover(square === null ? undefined : { frame, square });
  }
  const ghosts = hover?.frame === frame ? previewLine(frame.game, candidates.find(move => move.sq === hover.square)) : undefined;
  const points = state.frames.map((position, ply) => {
    const evaluation = analysis.results.get(position)?.info;
    return { ply, winRate: toBlackTrend(position, evaluation), exact: position.terminal || evaluation?.exact };
  });
  return (
    <div className="page analysis-page">
      <PageHeader>{t('home.analysis')}</PageHeader>
      <div className="play">
        <Scoreboard frame={frame} />
        <div className="play-board">
          {engine ? (
            <>
              <GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={move}
                marks={marks} onHover={hoverable.matches ? hoverSquare : undefined} preview={ghosts}
                onWheelStep={step => browse(state.cursor + step)}
                overlay={<BranchToast branch={branch} onUndo={undoBranch} />} />
              <MoveNavigator cursor={state.cursor} total={state.frames.length - 1} onNavigate={browse} />
            </>
          ) : <BoardLoader load={load} />}
        </div>
        {engine && <aside className="side">
          <WinBar frame={earlier ? state.frames[earlier.ply] : frame} info={info ?? earlier?.info}
            previousPly={earlier?.ply} currentPly={state.cursor} />
          <CandidateList moves={earlier ? rankedMoves(earlier.info) : candidates} best={(info ?? earlier?.info)?.best}
            onHover={hoverSquare} onMove={move} pending={!info && !frame.terminal} previousPly={earlier?.ply} />
          <TrendPanel points={points} cursor={state.cursor} navigate={browse} review={review} />
          <MoveRecord state={state} navigate={browse} replace={replaceRecord} reset={restart} />
          <EngineStatus engine={engine} analysis={analysis} terminal={frame.terminal} retryEngine={load.retry} />
        </aside>}
      </div>
      <GameOverDialog open={showResult} game={frame.game} onClose={() => setShowResult(false)} onAgain={restart} />
    </div>
  );
}
