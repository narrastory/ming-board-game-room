import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { actionName, isHorizontal, isWall, localizedActionName, type Action } from './actions';

export function ActionLabel({ action }: { action: Action }) {
  const { t, i18n } = useTranslation();
  const name = actionName(action);
  if (!isWall(action)) return name;
  const a = name.slice(0, 2), horizontal = isHorizontal(action);
  const b = horizontal ? String.fromCharCode(a.charCodeAt(0) + 1) + a[1] : a[0] + (Number(a[1]) + 1);
  return <span className="quoridor-wall-name" title={t(horizontal ? 'quoridor.wallTitleH' : 'quoridor.wallTitleV', { a, b })}>
    {localizedActionName(action, i18n.resolvedLanguage?.startsWith('zh') ? horizontal =>
      t(horizontal ? 'quoridor.horizontal' : 'quoridor.vertical') : undefined)}
  </span>;
}

export function QuoridorRecord({ moves, cursor, onNavigate }: {
  moves: readonly Action[];
  cursor: number;
  onNavigate?: (ply: number) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [moves]);
  return <div className="moves-table quoridor-record" ref={list} tabIndex={0} aria-labelledby="quoridor-history-title">
    <table className="num">
      <thead><tr><th scope="col" aria-label={t('quoridor.round')}>#</th>
        <th scope="col">{t('quoridor.black')}</th><th scope="col">{t('quoridor.white')}</th></tr></thead>
      <tbody>{Array.from({ length: Math.ceil(moves.length / 2) }, (_, round) => <tr key={round}>
        <td>{round + 1}</td>{[2 * round, 2 * round + 1].map(index => <td key={index}>
          {index < moves.length && <button type="button" className={'move-link' + (index + 1 > cursor ? ' future' : '')}
            aria-current={index + 1 === cursor ? 'step' : undefined} disabled={!onNavigate}
            onClick={() => onNavigate?.(index + 1)}><ActionLabel action={moves[index]} /></button>}
        </td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}
