import { ArrowUpRight } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { GomokuBoard } from '../gomoku/GomokuBoard';
import { parseRecord, position } from '../gomoku/board';
import { preloadEngineRuntime } from '../engine/loader';
import { BLACK, cell, initialGame } from '../engine/board';
import { importRecord } from '../game/state';
import { parseIccs, position as xiangqiPosition, START_FEN } from '../xiangqi/board';
import { XiangqiBoard } from '../xiangqi/XiangqiBoard';
import { QuoridorBoard } from '../quoridor/QuoridorBoard';
import { position as quoridorPosition } from '../quoridor/board';
import { isWall, parseRecord as quoridorRecord } from '../quoridor/actions';
import '../styles/gomoku.css';
import '../styles/hub.css';

const sample = position(parseRecord('H8 I9 I8 J8 G7 I7 H7 G9 H9 K8 G8 F8 F7 I6 H6 H5'));
const reversiRecord = importRecord('d3c3f5d2d1e3b2g6f4d6c5f3g3c2f6e2c7g5h4h3');
const reversi = 'state' in reversiRecord ? reversiRecord.state.frames[reversiRecord.state.cursor].game : initialGame();
const xiangqi = xiangqiPosition(START_FEN, parseIccs('h2e2 h9g7 h0g2 i9h9 i0h0 g6g5 h0h6 b9c7'));
const quoridor = quoridorPosition(quoridorRecord('e8 e2 e6h d2 e5v f3v e3h d5v e7h d4h c3h b5v f8 c2 g8 b2 g7'));
const quoridorLastWall = quoridor.moves.filter(isWall).at(-1) ?? null;
const entries = ['reversi', 'gomoku', 'xiangqi', 'quoridor'] as const;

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
          {game === 'gomoku' ? <GomokuBoard board={sample} compact showLast={false} /> :
            game === 'xiangqi' ? <XiangqiBoard position={xiangqi} compact last={null} /> :
            game === 'quoridor' ? <QuoridorBoard position={quoridor} bottom="north" compact last={quoridorLastWall} /> :
            <div className="reversi-sample">{Array.from({ length: 64 }, (_, i) => {
              const side = cell(reversi, i);
              return <span key={i} className={(i + Math.floor(i / 8)) % 2 ? 'dark' : undefined}>
                {side !== 0 && <i className={'disc ' + (side === BLACK ? 'black' : 'white')} />}
              </span>;
            })}</div>}
        </div>
        <div className="entry-caption"><h2>{t('hub.' + game)}</h2><ArrowUpRight size={22} aria-hidden="true" />
          <p>{t('hub.' + game + 'Detail')}</p></div>
      </Link>)}
    </div>
  </div>;
}
