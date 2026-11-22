import { RotateCcw, Undo2 } from 'lucide-react';
import { Slider } from 'radix-ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GameBoard } from '../components/board/GameBoard';
import { EngineLoader } from '../components/EngineLoader';
import { GameOverDialog } from '../components/GameOverDialog';
import { PageHeader } from '../components/layout/AppShell';
import { Modal } from '../components/ui/Modal';
import { BLACK, WHITE, gameLegal } from '../engine/board';
import { chooseMove, levelOptions, levels, type Level } from '../engine/levels';
import { useEngine } from '../engine/loader';
import type { SearchInfo } from '../engine/mcts';
import { beginGame, previousTurn, undoToSide } from '../game/state';
import { useGame } from '../game/useGame';

export default function PlayAI() {
  const { t } = useTranslation();
  const load = useEngine();
  const { state, frame, animated, passedSide, showResult, setShowResult, place, replace } = useGame();
  const [side, setSide] = useState(BLACK);
  const [level, setLevel] = useState<Level>('medium');
  const [seconds, setSeconds] = useState(5);
  const [confirmSide, setConfirmSide] = useState<number>();
  const [failedFrame, setFailedFrame] = useState<typeof frame>();
  const engine = load.state.phase === 'ready' ? load.state.engine : undefined;
  const aiTurn = !frame.terminal && frame.game.toPlay !== side;
  const failed = failedFrame === frame;
  const thinking = Boolean(engine && aiTurn && !failed);
  const readSettings = useEffectEvent(() => ({ level, seconds }));

  useEffect(() => {
    if (!engine || !thinking) return;
    const settings = readSettings();
    const start = performance.now();
    let latest: SearchInfo | undefined;
    let finished = false;
    let revealTimer: number | undefined;
    const legal = gameLegal(frame.game);
    const { id, promise } = engine.search(frame.game, levelOptions(settings.level, settings.seconds, engine.gpu), info => { latest = info; });

    function finish(info: SearchInfo | undefined) {
      if (finished) return;
      finished = true;
      window.clearTimeout(deadline);
      window.clearTimeout(revealTimer);
      engine?.stop(id);
      place(chooseMove(settings.level, info, legal));
    }

    const deadline = window.setTimeout(() => finish(latest), settings.seconds * 1000);
    function reveal(info?: SearchInfo) {
      if (finished) return;
      const delay = Math.max(0, 400 - (performance.now() - start));
      if (delay === 0) finish(info);
      else revealTimer = window.setTimeout(() => finish(info), delay);
    }

    void promise.then(info => reveal(info), () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(deadline);
      setFailedFrame(frame);
    });
    return () => {
      finished = true;
      window.clearTimeout(deadline);
      window.clearTimeout(revealTimer);
      engine.stop(id);
    };
  }, [engine, frame, place, thinking]);

  function restart(nextSide = side) {
    setConfirmSide(undefined);
    setSide(nextSide);
    replace(beginGame());
  }

  function selectSide(nextSide: number) {
    if (nextSide === side) return;
    if (state.cursor && !frame.terminal) setConfirmSide(nextSide);
    else restart(nextSide);
  }

  return (
    <div className="page">
      <PageHeader>{t('home.ai')}</PageHeader>
      <div className="game-layout">
        <div className="game-board">
          {engine ? (
            <GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={place} thinking={thinking} locked={aiTurn}
              overlay={failed && (
                <div className="pass-toast retry-toast" role="alert">
                  <p>{t('ai.error')}</p>
                  <button className="button" type="button" onClick={() => { setFailedFrame(undefined); void load.retry(); }}>{t('ai.retry')}</button>
                </div>
              )} />
          ) : <EngineLoader load={load} />}
        </div>
        <aside className="game-sidebar ai-sidebar">
          <section className="panel ai-settings">
            <h2>{t('ai.settings')}</h2>
            <fieldset>
              <legend>{t('ai.youPlay')}</legend>
              <div className="segments side-segments">
                {[BLACK, WHITE].map(color => (
                  <button key={color} type="button" aria-pressed={side === color} onClick={() => selectSide(color)}>
                    {t(color === BLACK ? 'ai.black' : 'ai.white')}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>{t('ai.strength')}</legend>
              <div className="segments level-segments">
                {levels.map(strength => (
                  <button key={strength} type="button" aria-pressed={level === strength} onClick={() => setLevel(strength)}>
                    {t('ai.levels.' + strength)}
                  </button>
                ))}
              </div>
              <p className="muted">{t('ai.levels.' + level + 'Desc')}</p>
            </fieldset>
            <div className="time-setting">
              <div><span id="ai-time-label">{t('ai.maxTime')}</span><output>{t('ai.seconds', { n: seconds })}</output></div>
              <Slider.Root className="time-slider" value={[seconds]} min={1} max={30} step={1} onValueChange={([value]) => setSeconds(value)}>
                <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
                <Slider.Thumb className="slider-thumb" aria-labelledby="ai-time-label" aria-valuetext={t('ai.seconds', { n: seconds })} />
              </Slider.Root>
              <p className="muted">{t('ai.maxTimeDesc')}</p>
            </div>
          </section>
          <div className="button-row ai-actions">
            <button type="button" className="button" disabled={previousTurn(state, side) < 0} onClick={() => replace(undoToSide(state, side))}><Undo2 size={16} />{t('common.undo')}</button>
            <button type="button" className="button primary" onClick={() => restart()}><RotateCcw size={16} />{t('common.newGame')}</button>
          </div>
        </aside>
      </div>
      <GameOverDialog open={showResult && confirmSide === undefined} game={frame.game} side={side} onClose={() => setShowResult(false)} onAgain={() => restart()} />
      <Modal open={confirmSide !== undefined} onOpenChange={open => !open && setConfirmSide(undefined)} title={t('ai.restartConfirm')}>
        <div className="button-row modal-actions confirm-actions">
          <button className="button" type="button" onClick={() => setConfirmSide(undefined)}>{t('common.cancel')}</button>
          <button className="button primary" type="button" onClick={() => restart(confirmSide)}>{t('common.newGame')}</button>
        </div>
      </Modal>
    </div>
  );
}
