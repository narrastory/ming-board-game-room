import { RotateCcw, Undo2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { GameBoard } from '../components/board/GameBoard';
import { GameOverDialog } from '../components/GameOverDialog';
import { PageHeader } from '../components/layout/AppShell';
import { BLACK, WHITE, squareName } from '../engine/board';
import { beginGame, undo } from '../game/state';
import { useGame } from '../game/useGame';

export default function PvP() {
  const { t } = useTranslation();
  const { state, frame, animated, passedSide, showResult, setShowResult, place, replace } = useGame();
  const historyList = useRef<HTMLDivElement>(null);
  const latestMove = useRef<HTMLLIElement>(null);
  const restart = () => replace(beginGame());

  useEffect(() => {
    const list = historyList.current;
    const latest = latestMove.current;
    if (!list || !latest) return;
    const delta = latest.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    if (delta > -8) list.scrollTop += delta + 8;
  }, [state.cursor]);

  return (
    <div className="page">
      <PageHeader>{t('home.pvp')}</PageHeader>
      <div className="game-layout">
        <div className="game-board"><GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={place} /></div>
        <aside className="game-sidebar pvp-sidebar">
          <section className="panel history-panel">
            <h2>{t('common.history')}</h2>
            <div className="history-columns" ref={historyList}>
              {[BLACK, WHITE].map(side => (
                <div key={side}>
                  <h3>{t(side === BLACK ? 'common.black' : 'common.white')}</h3>
                  <ol>
                    {state.frames.map((entry, i) => entry.square !== null && entry.side === side && (
                      <li key={i} className={i === state.cursor ? 'latest' : ''} ref={i === state.cursor ? latestMove : undefined}>
                        <span>{i}.</span> {squareName(entry.square)}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
            {!state.cursor && <p className="muted">{t('common.noMoves')}</p>}
          </section>
          <div className="button-row pvp-actions">
            <button type="button" className="button" onClick={() => replace(undo(state))} disabled={!state.cursor}><Undo2 size={16} />{t('common.undo')}</button>
            <button type="button" className="button primary" onClick={restart}><RotateCcw size={16} />{t('common.newGame')}</button>
          </div>
        </aside>
      </div>
      <GameOverDialog open={showResult} game={frame.game} onClose={() => setShowResult(false)} onAgain={restart} />
    </div>
  );
}
