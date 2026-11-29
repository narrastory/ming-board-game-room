import { ArrowDownUp, RotateCcw, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { playEndSound, playMoveSound } from '../audio/sound';
import { PageHeader } from '../components/layout/AppShell';
import { Modal } from '../components/ui/Modal';
import { actionName, parseAction, sideIndex, type Action, type Player } from './actions';
import { goalDistance, initial, play, position, type Position } from './board';
import { QuoridorBoard, WallIntentText, type Intent } from './QuoridorBoard';
import { QuoridorRecord } from './QuoridorRecord';
import '../styles/home.css';

const opening = initial();
const modes = ([
  ['ai', 'e8'], ['pvp', 'd9'], ['learn', 'f9'], ['analysis', 'd1h'],
] as const).map(([route, move]) => ({ route, action: parseAction(move) }));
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

function Scoreboard({ board, intent, onHover, resultTitle, human, thinking, hint }: {
  board: Position; intent: Intent | null; onHover: (side: Player | null) => void; resultTitle: string;
  human?: Player; thinking?: boolean; hint?: boolean;
}) {
  const { t } = useTranslation();
  return <div className="scoreboard">
    {players.map(side => {
      const n = board.stock[sideIndex(side)];
      return <div key={side} onPointerEnter={() => onHover(side)} onPointerLeave={() => onHover(null)}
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
      {intent?.kind === 'wall' ? <WallIntentText intent={intent} turn={board.turn} /> :
        board.winner ? t(resultTitle) : thinking ? t('ai.thinking') : t('quoridor.toMove', { side: t(sideKey(board.turn)) })}
      {hint && !intent && !board.winner && !thinking && board.moves.length < 2 && <span className="quoridor-opening-hint">
        <span className="quoridor-pointer-hint">{t('quoridor.hint')}</span>
        <span className="quoridor-touch-hint">{t('quoridor.touchHint')}</span>
      </span>}
    </p>
  </div>;
}

export function QuoridorPlay() {
  const { t } = useTranslation();
  const [board, setBoard] = useState(opening);
  const [bottom, setBottom] = useState<Player>('north');
  const [intent, setIntent] = useState<Intent | null>(null);
  const [hovered, setHovered] = useState<Player | null>(null);
  const [paths, setPaths] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const title = board.winner === 'south' ? 'quoridor.whiteWins' : 'quoridor.blackWins';
  function reset(next = opening) {
    setBoard(next); setIntent(null); setDismissed(false);
  }
  function apply(a: Action) {
    const next = play(board, a);
    if (next) {
      setBoard(next); setIntent(null);
      if (next.winner) playEndSound(); else playMoveSound();
    }
  }
  return <div className="page quoridor-page">
    <PageHeader>{t('home.pvp')}</PageHeader>
    <div className="play">
      <Scoreboard board={board} intent={intent} onHover={setHovered} resultTitle={title} hint />
      <div className="play-board">
        <QuoridorBoard position={board} bottom={bottom} onAction={apply} onIntent={setIntent} paths={paths || (hovered ?? false)} />
        <div className="quoridor-board-actions">
          <button type="button" className="btn icon quiet" aria-label={t('quoridor.flip')} title={t('quoridor.flip')}
            aria-pressed={bottom === 'south'} onClick={() => setBottom(bottom === 'north' ? 'south' : 'north')}><ArrowDownUp size={18} /></button>
        </div>
      </div>
      <aside className="side">
        <section className="section"><label className="quoridor-show-paths">
          <input type="checkbox" checked={paths} onChange={event => setPaths(event.target.checked)} />{t('quoridor.showPaths')}
        </label></section>
        <section className="section quoridor-history"><h2 id="quoridor-history-title">{t('common.history')}</h2>
          {board.moves.length ? <QuoridorRecord moves={board.moves} cursor={board.moves.length} /> :
            <p className="muted">{t('quoridor.pvpHint')}</p>}
        </section>
        <section className="section btn-row">
          <button type="button" className="btn" disabled={!board.moves.length} onClick={() => reset(position(board.moves.slice(0, -1)))}>
            <Undo2 size={16} />{t('common.undo')}
          </button>
          <button type="button" className="btn primary" onClick={() => reset()}><RotateCcw size={16} />{t('common.newGame')}</button>
        </section>
      </aside>
    </div>
    <Modal open={!!board.winner && !dismissed} title={t(title)} onOpenChange={show => { if (!show) setDismissed(true); }}>
      {board.winner && <p>{t('quoridor.reached', { side: t(sideKey(board.winner)) })}</p>}
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => setDismissed(true)}>{t('over.view')}</button>
        <button type="button" className="btn primary" onClick={() => reset()}>{t('over.again')}</button>
      </div>
    </Modal>
  </div>;
}
