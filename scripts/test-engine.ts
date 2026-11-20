import { readFileSync } from "node:fs";
import { legalMoves, movesL, movesH } from "../src/engine/board.ts";
import { solveMoves, solveBest, nodes } from "../src/engine/solver.ts";
const pos = JSON.parse(readFileSync("test-positions.json", "utf8"));
const split = (s: string) => { const b = BigInt(s); return [Number(b & 0xffffffffn) | 0, Number(b >> 32n) | 0]; };
let bad = 0; const t0 = performance.now();
for (const p of pos) {
  const [bl, bh] = split(p.black), [wl, wh] = split(p.white);
  const [pl, ph, ol, oh] = p.turn === 1 ? [bl, bh, wl, wh] : [wl, wh, bl, bh];
  legalMoves(pl, ph, ol, oh);
  const got = (BigInt(movesH >>> 0) << 32n) | BigInt(movesL >>> 0);
  if (got !== BigInt(p.legal)) { bad++; console.log("legal mismatch", p, got); continue; }
  const vals = solveMoves(pl, ph, ol, oh);
  const best = Math.max(...vals.values());
  const wld = Math.sign(best);
  let opt = 0n; for (const [sq, v] of vals) if (Math.sign(v) === wld) opt |= 1n << BigInt(sq);
  if (wld !== p.wld || opt !== BigInt(p.opt)) { bad++; console.log("solve mismatch", p, best, opt); }
  const sb = solveBest(pl, ph, ol, oh);
  if (sb.score !== best || vals.get(sb.move) !== best) { bad++; console.log("best mismatch", sb, best); }
}
console.log("bad", bad, "ms", (performance.now() - t0).toFixed(0), "nodes", nodes);
