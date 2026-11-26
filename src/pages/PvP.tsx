import { RotateCcw, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { GameBoard, MoveTable, Scoreboard } from '../components/board/GameBoard';
import { GameOverDialog } from '../components/GameOverDialog';
import { PageHeader } from '../components/layout/AppShell';
import { beginGame, undo } from '../game/state';
import { useGame } from '../game/useGame';

export default function PvP() {
  const { t } = useTranslation();
  const { state, frame, animated, passedSide, showResult, setShowResult, place, replace } = useGame();
  const restart = () => replace(beginGame());

  return (
    <div className="page">
      <PageHeader>{t('home.pvp')}</PageHeader>
      <div className="play">
        <Scoreboard frame={frame} />
        <div className="play-board"><GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={place} /></div>
        <aside className="side">
          <section className="section">
            <h2>{t('common.history')}</h2>
            {state.cursor ? <MoveTable frames={state.frames} cursor={state.cursor} /> : <p className="muted">{t('pvp.empty')}</p>}
          </section>
          <section className="section btn-row">
            <button type="button" className="btn" onClick={() => replace(undo(state))} disabled={!state.cursor}><Undo2 size={16} aria-hidden="true" />{t('common.undo')}</button>
            <button type="button" className="btn primary" onClick={restart}><RotateCcw size={16} aria-hidden="true" />{t('common.newGame')}</button>
          </section>
        </aside>
      </div>
      <GameOverDialog open={showResult} game={frame.game} onClose={() => setShowResult(false)} onAgain={restart} />
    </div>
  );
}
