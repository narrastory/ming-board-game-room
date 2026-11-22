import type { ExactRequest, ExactResponse } from './exactWorker';
import { Timeout } from './solver';

export function solveAsync(request: ExactRequest, shouldStop: () => boolean): Promise<Map<number, number>> {
  // Without SharedArrayBuffer, the search worker must stay free to receive stop messages.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./exactWorker.ts', import.meta.url), { type: 'module' });
    const finish = (result: ExactResponse) => {
      worker.terminate();
      clearInterval(check);
      clearTimeout(timeout);
      if ('moves' in result) resolve(result.moves);
      else reject('timeout' in result ? new Timeout() : new Error(result.error));
    };
    const check = setInterval(() => { if (shouldStop()) finish({ timeout: true }); }, 20);
    const timeout = setTimeout(() => finish({ timeout: true }), request.timeMs);
    worker.onmessage = ({ data }: MessageEvent<ExactResponse>) => finish(data);
    worker.onerror = event => { event.preventDefault(); finish({ error: event.message }); };
    worker.postMessage(request);
  });
}
