import { useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Position } from './board';
import { formatMove } from './notation';

export function XiangqiRecord({ frames, cursor, onNavigate }: {
  frames: readonly Position[];
  cursor: number;
  onNavigate?: (ply: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? 'en';
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const rounds = new Map<number, Partial<Record<Position['turn'], { label: string; ply: number }>>>();
    const moves = frames.at(-1)?.moves ?? [];
    for (const [index, move] of moves.entries()) {
      const before = frames[index];
      const round = rounds.get(before.fullmove) ?? {};
      round[before.turn] = { label: formatMove(before, move, language), ply: index + 1 };
      rounds.set(before.fullmove, round);
    }
    return [...rounds];
  }, [frames, language]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [frames]);

  return <div className="moves-table xiangqi-record" ref={list} tabIndex={0} aria-labelledby="xiangqi-history-title">
    <table className="num">
      <thead><tr><th scope="col" aria-label={t('xiangqi.round')}>#</th>
        <th scope="col">{t('xiangqi.red')}</th><th scope="col">{t('xiangqi.black')}</th></tr></thead>
      <tbody>{rows.map(([round, columns]) => <tr key={round}>
        <td>{round}</td>{(['red', 'black'] as const).map(side => {
          const move = columns[side];
          return <td key={side}>{move && <button type="button" className={'move-link' + (move.ply > cursor ? ' future' : '')}
            aria-current={move.ply === cursor ? 'step' : undefined} disabled={!onNavigate}
            onClick={() => onNavigate?.(move.ply)}>{move.label}</button>}</td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}
