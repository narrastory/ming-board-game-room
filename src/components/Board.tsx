import { useEffect, useMemo, useRef, useState } from "react";
import { BLACK, cell, type Game } from "../engine/board";

export interface Overlay {
  text: string;
  sub?: string;
  tone: "best" | "good" | "ok" | "bad";
}

interface Props {
  game: Game;
  legal: number[];
  lastMove: number | null;
  showHints: boolean;
  overlay?: Map<number, Overlay>;
  disabled?: boolean;
  onPlay: (sq: number) => void;
}

const FILES = "abcdefgh";

export function Board({ game, legal, lastMove, showHints, overlay, disabled, onPlay }: Props) {
  const legalSet = useMemo(() => new Set(legal), [legal]);
  // Remember the previous position so newly flipped discs can animate.
  const prev = useRef<Game | null>(null);
  const [flipKey, setFlipKey] = useState(0);
  const changed = useMemo(() => {
    const s = new Set<number>();
    if (prev.current) {
      for (let sq = 0; sq < 64; sq++) {
        const a = cell(prev.current, sq), b = cell(game, sq);
        if (a !== 0 && b !== 0 && a !== b) s.add(sq);
      }
    }
    return s;
  }, [game]);
  useEffect(() => { prev.current = game; setFlipKey((k) => k + 1); }, [game]);

  const cells = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = row * 8 + col;
      const c = cell(game, sq);
      const canPlay = !disabled && legalSet.has(sq);
      const ov = overlay?.get(sq);
      cells.push(
        <button
          key={sq}
          className={`cell${canPlay ? " playable" : ""}`}
          onClick={() => canPlay && onPlay(sq)}
          aria-label={`${FILES[col]}${row + 1}`}
          disabled={!canPlay}
        >
          {c !== 0 && (
            <span
              key={changed.has(sq) ? `f${flipKey}` : "d"}
              className={`disc ${c === BLACK ? "black" : "white"}${changed.has(sq) ? " flip" : ""}${sq === lastMove ? " placed" : ""}`}
            />
          )}
          {sq === lastMove && <span className="last-dot" />}
          {c === 0 && ov && (
            <span className={`overlay ${ov.tone}`}>
              <b>{ov.text}</b>
              {ov.sub && <small>{ov.sub}</small>}
            </span>
          )}
          {c === 0 && !ov && canPlay && showHints && (
            <span className={`hint ${game.toPlay === BLACK ? "black" : "white"}`} />
          )}
        </button>,
      );
    }
  }
  return (
    <div className="board-frame">
      <div className="coords top">{[...FILES].map((f) => <span key={f}>{f}</span>)}</div>
      <div className="coords left">{[1, 2, 3, 4, 5, 6, 7, 8].map((r) => <span key={r}>{r}</span>)}</div>
      <div className="board">
        {cells}
        <i className="star" style={{ left: "25%", top: "25%" }} />
        <i className="star" style={{ left: "75%", top: "25%" }} />
        <i className="star" style={{ left: "25%", top: "75%" }} />
        <i className="star" style={{ left: "75%", top: "75%" }} />
      </div>
    </div>
  );
}
