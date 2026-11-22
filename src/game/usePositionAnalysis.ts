import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import type { Engine } from '../engine/client';
import type { SearchInfo } from '../engine/mcts';
import type { Frame } from './state';

const BLOCK = 30_000;
interface AnalysisResult {
  info?: SearchInfo;
  sims: number;
  limit: number;
  done?: boolean;
  failed?: boolean;
}
const EMPTY: AnalysisResult = { sims: 0, limit: BLOCK };

function subscribeVisibility(change: () => void) {
  document.addEventListener('visibilitychange', change);
  return () => document.removeEventListener('visibilitychange', change);
}

export function usePositionAnalysis(engine: Engine | undefined, frame: Frame, frames: Frame[]) {
  const [paused, setPaused] = useState(false);
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const [results, setResults] = useState<Map<Frame, AnalysisResult>>(() => new Map());
  const [revision, requestRun] = useState(0);
  const latest = useRef(new WeakMap<Frame, AnalysisResult>());
  const jobs = useRef(new WeakMap<Frame, Promise<void>>());
  const result = results.get(frame) ?? EMPTY;

  const publish = useEffectEvent((position: Frame, result: AnalysisResult) => {
    if (!frames.includes(position)) return;
    setResults(previous => new Map(previous).set(position, result));
  });

  useEffect(() => {
    const activeFrames = new Set(frames);
    setResults(previous => {
      if ([...previous.keys()].every(position => activeFrames.has(position))) return previous;
      return new Map([...previous].filter(([position]) => activeFrames.has(position)));
    });
  }, [frames]);

  useEffect(() => {
    if (!engine || paused || hidden || frame.terminal) return;
    let cancelled = false;
    let id: number | undefined;
    const previousJob = jobs.current.get(frame);

    async function run() {
      await previousJob;
      if (!engine || cancelled) return;
      const previous = latest.current.get(frame) ?? EMPTY;
      if (previous.done || previous.failed) return;
      function update(info: SearchInfo) {
        const sims = previous.sims + info.sims;
        const next: AnalysisResult = {
          info: info.rootVisits || info.exact ? info : previous.info,
          sims,
          limit: previous.limit,
          done: info.exact || sims >= previous.limit,
        };
        latest.current.set(frame, next);
        publish(frame, next);
      }
      const job = engine.search(frame.game, {
        sims: previous.limit - previous.sims, timeMs: Infinity, batch: engine.gpu ? 64 : 8,
        exactRoot: 16, exactRootMs: 6000, exactLeaf: 8, exactAll: true,
      }, info => { if (!cancelled) update(info); });
      id = job.id;
      try {
        const info = await job.promise;
        update(info);
      } catch {
        if (cancelled) return;
        const next = { ...(latest.current.get(frame) ?? previous), failed: true };
        latest.current.set(frame, next);
        publish(frame, next);
      }
    }

    jobs.current.set(frame, run());
    return () => {
      cancelled = true;
      if (id !== undefined) engine.stop(id);
    };
  }, [engine, frame, paused, hidden, revision]);

  function toggle() {
    if (frame.terminal || result.info?.exact) return;
    if (result.done || result.failed) {
      const next = { ...result, failed: false, done: false, limit: result.done ? result.limit + BLOCK : result.limit };
      latest.current.set(frame, next);
      setResults(previous => new Map(previous).set(frame, next));
      requestRun(revision + 1);
      setPaused(false);
    } else {
      setPaused(!paused);
    }
  }

  const status = frame.terminal || result.done ? 'done' : result.failed ? 'failed' : paused || hidden ? 'paused' : 'running';
  return { result, results, status, toggle };
}
