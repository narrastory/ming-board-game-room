import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import type { Engine } from '../engine/client';
import type { SearchInfo } from '../engine/mcts';
import type { Frame } from './state';

const BLOCK = 30_000;
let nextTreeKey = 1;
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
  const treeKeys = useRef(new WeakMap<Frame, number>());
  const result = results.get(frame) ?? EMPTY;

  const publish = useEffectEvent((position: Frame, result: AnalysisResult) => {
    if (!frames.includes(position)) return;
    setResults(previous => {
      const inLine = new Set(frames);
      return new Map([...previous].filter(([candidate]) => inLine.has(candidate))).set(position, result);
    });
  });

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
      const treeKey = treeKeys.current.get(frame) ?? nextTreeKey++;
      treeKeys.current.set(frame, treeKey);
      function update(info: SearchInfo) {
        // An evicted tree is rebuilt to the current limit while the prior evaluation stays visible.
        const deeper = info.rootVisits > 0 && info.rootVisits >= (previous.info?.rootVisits ?? 0);
        const next: AnalysisResult = {
          info: info.exact || deeper ? info : previous.info,
          sims: info.rootVisits,
          limit: previous.limit,
          done: info.exact || info.rootVisits >= previous.limit,
        };
        latest.current.set(frame, next);
        publish(frame, next);
      }
      const job = engine.search(frame.game, {
        sims: previous.limit, rootVisitLimit: previous.limit, treeKey,
        timeMs: Infinity, batch: engine.gpu ? 64 : 8,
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
