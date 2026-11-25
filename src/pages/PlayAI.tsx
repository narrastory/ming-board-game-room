import { RotateCcw, Undo2 } from 'lucide-react';
import { Slider } from 'radix-ui';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GameBoard, Scoreboard } from '../components/board/GameBoard';
import { BoardLoader } from '../components/EngineLoader';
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
  const [preview, setPreview] = useState<number>();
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

  const you = t('ai.you');
  const names: [string, string] = side === BLACK ? [you, 'AI'] : ['AI', you];
  const status = thinking ? <span className="thinking">{t('ai.thinking')}</span> : undefined;
  const shown = levels.indexOf(preview !== undefined ? levels[preview] : level);
  const scoreboard = <Scoreboard frame={frame} names={names} status={status} />;

  return (
    <div className="page">
      <PageHeader>{t('home.ai')}</PageHeader>
      <div className="play">
        {scoreboard}
        <div className="play-board">
          {engine ? (
            <GameBoard frame={frame} animated={animated} passedSide={passedSide} onMove={place} locked={aiTurn}
              overlay={failed && (
                <div className="board-toast action" role="alert">
                  <p>{t('ai.error')}</p>
                  <button className="btn" type="button" onClick={() => { setFailedFrame(undefined); void load.retry(); }}>{t('ai.retry')}</button>
                </div>
              )} />
          ) : <BoardLoader load={load} />}
        </div>
        <aside className="side">
          <section className="section">
            <h2 id="ai-side">{t('ai.youPlay')}</h2>
            <div className="choice" role="radiogroup" aria-labelledby="ai-side">
              {[BLACK, WHITE].map(color => (
                <button key={color} type="button" role="radio" className="btn" aria-checked={side === color} onClick={() => selectSide(color)}>
                  <i className={'disc ' + (color === BLACK ? 'black' : 'white')} aria-hidden="true" />{t(color === BLACK ? 'ai.black' : 'ai.white')}
                </button>
              ))}
            </div>
          </section>
          <section className="section">
            <h2 id="ai-level">{t('ai.strength')}</h2>
            <div className="levels" role="radiogroup" aria-labelledby="ai-level" onMouseLeave={() => setPreview(undefined)}>
              {levels.map((strength, index) => (
                <button key={strength} type="button" role="radio" aria-checked={level === strength} aria-label={t('ai.levels.' + strength)}
                  title={t('ai.levels.' + strength)}
                  className={'level' + (index <= levels.indexOf(level) ? ' on' : '') + (preview !== undefined && index <= preview ? ' preview' : '')}
                  onMouseEnter={() => setPreview(index)} onClick={() => setLevel(strength)}><i /></button>
              ))}
              <span className="level-name" aria-hidden="true">{t('ai.levels.' + levels[shown])}</span>
            </div>
            <p className="level-desc">{t('ai.levels.' + levels[shown] + 'Desc')}</p>
          </section>
          <section className="section">
            <div className="time-head"><h2 id="ai-time">{t('ai.maxTime')}</h2><output className="num">{t('ai.seconds', { n: seconds })}</output></div>
            <Slider.Root className="slider" value={[seconds]} min={1} max={30} step={1} onValueChange={([value]) => setSeconds(value)}>
              <Slider.Track className="slider-track"><Slider.Range className="slider-range" /></Slider.Track>
              <Slider.Thumb className="slider-thumb" aria-labelledby="ai-time" aria-valuetext={t('ai.seconds', { n: seconds })} />
            </Slider.Root>
            <div className="slider-ticks num" aria-hidden="true"><span>1</span><span>10</span><span>20</span><span>30</span></div>
            <p className="hint-text">{t('ai.maxTimeDesc')}</p>
          </section>
          <section className="section btn-row">
            <button type="button" className="btn" disabled={previousTurn(state, side) < 0} onClick={() => replace(undoToSide(state, side))}><Undo2 size={16} aria-hidden="true" />{t('common.undo')}</button>
            <button type="button" className="btn primary" onClick={() => restart()}><RotateCcw size={16} aria-hidden="true" />{t('common.newGame')}</button>
          </section>
        </aside>
      </div>
      <GameOverDialog open={showResult && confirmSide === undefined} game={frame.game} side={side} onClose={() => setShowResult(false)} onAgain={() => restart()} />
      <Modal open={confirmSide !== undefined} onOpenChange={open => !open && setConfirmSide(undefined)} title={t('ai.restartConfirm')}>
        <p className="muted dialog-text">{t('ai.restartNote')}</p>
        <div className="btn-row">
          <button className="btn" type="button" onClick={() => setConfirmSide(undefined)}>{t('common.cancel')}</button>
          <button className="btn primary" type="button" onClick={() => restart(confirmSide)}>{t('common.newGame')}</button>
        </div>
      </Modal>
    </div>
  );
}
