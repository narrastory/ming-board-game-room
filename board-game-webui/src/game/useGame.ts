import { useCallback, useEffect, useState } from 'react';
import { playEndSound, playMoveSound } from '../audio/sound';
import { counts } from '../engine/board';
import { beginGame, move, type Frame, type GameState } from './state';

export function useGame(humanSide?: number) {
  const [state, setState] = useState(beginGame);
  const [animated, setAnimated] = useState<Frame | null>(null);
  const [passedSide, setPassedSide] = useState<number>();
  const [showResult, setShowResult] = useState(false);
  const frame = state.frames[state.cursor];

  useEffect(() => {
    if (animated?.square === null || !animated?.passed) return;
    const timeout = window.setTimeout(() => setPassedSide(undefined), 1800);
    return () => window.clearTimeout(timeout);
  }, [animated]);

  const replace = useCallback((next: GameState) => {
    setState(next);
    setAnimated(null);
    setPassedSide(undefined);
    setShowResult(false);
  }, []);

  const place = useCallback((square: number) => {
    const next = move(state, square);
    if (next === state) return;
    const played = next.frames[next.cursor];
    if (played.square === null) return;
    setState(next);
    setAnimated(played);
    setPassedSide(played.passed ? -played.side : undefined);
    if (played.terminal) {
      setShowResult(true);
      const [black, white] = counts(played.game);
      const difference = black - white;
      playEndSound(humanSide === undefined || difference === 0 ? 'neutral' : difference * humanSide > 0 ? 'win' : 'loss');
    } else playMoveSound();
  }, [state, humanSide]);

  return { state, frame, animated, passedSide, showResult, setShowResult, place, replace };
}
