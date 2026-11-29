import type { OrtRuntime } from '../engine/runtime';
import { ACTIONS, INPUT_SIZE } from './actions';
import { encode, initial } from './board';
import type { Evaluate } from './search';

// Chrome measurements on the round-790 export. At 16 positions GPU replay
// took 10.13 ms versus 19.03 ms for WASM with four threads.
export const QUORIDOR_GPU_MIN_BATCH = 16;
// A 4-row WASM batch also keeps single-thread fallback responsive (15.92 ms).
export const quoridorBatch = (hasGpu: boolean) => hasGpu ? 16 : 4;

export function createQuoridorEvaluator(runtime: Pick<OrtRuntime, 'run'>): Evaluate {
  return async boards => {
    const outputs = await runtime.run(encode(boards), [boards.length, INPUT_SIZE]);
    const policy = outputs.policy.data as Float32Array, wdl = outputs.wdl.data as Float32Array;
    if (policy.length !== boards.length * ACTIONS || wdl.length !== boards.length * 3) {
      throw new Error('Invalid Quoridor policy or WDL tensor shape');
    }
    return boards.map((_, i) => ({
      logits: policy.subarray(i * ACTIONS, (i + 1) * ACTIONS),
      value: wdl[i * 3] - wdl[i * 3 + 2],
    }));
  };
}

export async function warmQuoridorEvaluator(runtime: OrtRuntime): Promise<Evaluate> {
  const evaluate = createQuoridorEvaluator(runtime);
  const board = initial();
  await evaluate(Array.from({ length: runtime.hasGpu ? QUORIDOR_GPU_MIN_BATCH : 1 }, () => board));
  return evaluate;
}
