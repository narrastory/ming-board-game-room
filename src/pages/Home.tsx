import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Board } from '../components/board/Board';
import { EngineLine } from '../components/EngineLoader';
import { BLACK, squareName } from '../engine/board';
import { useEngine } from '../engine/loader';
import { useGame } from '../game/useGame';
import '../styles/home.css';

/* The four ways to play are the four legal opening moves for black. */
const modes = [
  { square: 19, path: 'ai' },        // d3
  { square: 26, path: 'analysis' },  // c4
  { square: 37, path: 'pvp' },       // f5
  { square: 44, path: 'learn' },     // e6
] as const;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

export default function Home() {
  const { t } = useTranslation();
  const load = useEngine();
  const go = useNavigate();
  const { frame, animated, place } = useGame();
  const [hover, setHover] = useState<number | null>(null);
  const leaving = useRef(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function open(square: number) {
    const mode = modes.find(entry => entry.square === square);
    if (!mode || leaving.current) return;
    leaving.current = true;
    place(square);
    // Let the opening move land and flip before leaving the board.
    timer.current = window.setTimeout(() => go('/' + mode.path), reducedMotion.matches ? 0 : 560);
  }

  const opening = frame.square === null;
  return (
    <div className="home">
      <div className="home-board">
        <Board frame={frame} animated={animated} onMove={open} onHover={setHover} locked={!opening}
          focus={hover === null ? undefined : [hover]}
          preview={opening && hover !== null ? [{ square: hover, side: BLACK }] : undefined} />
      </div>
      <div className="home-text">
        <h1>{t('site.name')}</h1>
        <p className="lede">{t('home.lede')}</p>
        <nav aria-label={t('home.modes')}>
          <ul className="modes">
            {modes.map(({ square, path }) => (
              <li key={path}>
                <button type="button" className={'mode' + (hover === square ? ' lit' : '')}
                  onClick={() => open(square)} onMouseEnter={() => setHover(square)} onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(square)} onBlur={() => setHover(null)}>
                  <span className="mode-sq" aria-hidden="true">{squareName(square)}</span>
                  <span className="mode-name">{t('home.' + path)}</span>
                  <span className="mode-desc">{t('home.' + path + 'Desc')}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="home-engine"><EngineLine load={load} /></div>
      </div>
    </div>
  );
}
