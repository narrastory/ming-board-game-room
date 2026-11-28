import { ArrowUpRight } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { GomokuBoard } from '../gomoku/GomokuBoard';
import { parseRecord, position } from '../gomoku/board';
import { preloadEngineRuntime } from '../engine/loader';
import '../styles/gomoku.css';
import '../styles/hub.css';

const sample = position(parseRecord('H8 I9 I8 J8 G7 I7 H7 G9 H9 K8'));
const reversi = new Map([[19, 1], [27, 1], [28, 1], [35, 1], [36, 2]]);
const entries = ['reversi', 'gomoku'] as const;
const planned = ['xiangqi', 'chess'] as const;

export default function GameHub() {
  const { t } = useTranslation();
  useEffect(() => {
    void preloadEngineRuntime().catch(() => { /* AI routes retry on demand. */ });
  }, []);
  return <div className="game-hub">
    <h1>{t('hub.name')}</h1>
    <div className="game-entries">
      {entries.map(game => <Link className="game-entry" key={game} to={'/' + game}>
        <div className="entry-board" aria-hidden="true">
          {game === 'gomoku' ? <GomokuBoard board={sample} compact /> :
            <div className="reversi-sample">{Array.from({ length: 64 }, (_, i) => <span key={i}
              className={(i + Math.floor(i / 8)) % 2 ? 'dark' : undefined}>
              {reversi.has(i) && <i className={'disc ' + (reversi.get(i) === 1 ? 'black' : 'white')} />}
            </span>)}</div>}
        </div>
        <div className="entry-caption"><h2>{t('hub.' + game)}</h2><ArrowUpRight size={22} aria-hidden="true" />
          <p>{t('hub.' + game + 'Detail')}</p></div>
      </Link>)}
    </div>
    <ul className="game-planned">{planned.map(game => <li key={game}><span>{t('hub.' + game)}</span><small>{t('hub.soon')}</small></li>)}</ul>
  </div>;
}
