import type { OrtRuntime } from '../engine/runtime';
import { ACTION_COUNT, INPUT_SIZE } from './actions';
import { encode, fromFen } from './board';
import type { Evaluate } from './search';

// Local Chrome throughput crossed over to WebGPU at batch 4 and plateaued around 32.
export const XIANGQI_GPU_MIN_BATCH = 4;
export const xiangqiBatch = (hasGpu: boolean) => hasGpu ? 32 : 4;

export function createXiangqiEvaluator(runtime: Pick<OrtRuntime, 'run'>): Evaluate {
  return async positions => {
    const out = await runtime.run(encode(positions), [positions.length, INPUT_SIZE]);
    const policy = out.policy.data as Float32Array;
    const wdl = out.wdl.data as Float32Array;
    return positions.map((_, i) => ({
      policy: policy.subarray(i * ACTION_COUNT, (i + 1) * ACTION_COUNT),
      value: wdl[i * 3] - wdl[i * 3 + 2],
      draw: wdl[i * 3 + 1],
    }));
  };
}

export async function warmXiangqiEvaluator(runtime: Pick<OrtRuntime, 'run' | 'hasGpu'>): Promise<Evaluate> {
  const evaluate = createXiangqiEvaluator(runtime);
  const opening = fromFen();
  await evaluate([opening]);
  if (runtime.hasGpu) await evaluate(Array(XIANGQI_GPU_MIN_BATCH).fill(opening));
  return evaluate;
}
