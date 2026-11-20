import { readFileSync } from "node:fs";
import { solveBest, nodes } from "../src/engine/solver.ts";
const all = JSON.parse(readFileSync("solver-positions.json", "utf8"));
const split = (s: string) => { const b = BigInt(s); return [Number(b & 0xffffffffn) | 0, Number(b >> 32n) | 0]; };
for (const e of ["14", "16", "18"]) {
  const times: number[] = []; const n0 = nodes;
  for (const p of all[e].slice(0, e === "18" ? 4 : 12)) {
    const [bl, bh] = split(p.black), [wl, wh] = split(p.white);
    const [pl, ph, ol, oh] = p.turn === 1 ? [bl, bh, wl, wh] : [wl, wh, bl, bh];
    const t = performance.now(); try { solveBest(pl, ph, ol, oh, 60000); } catch { times.push(-1); continue; } times.push(Math.round(performance.now() - t));
  }
  console.log(e, "empties ms:", times.join(" "), "Mnodes", ((nodes - n0) / 1e6).toFixed(0));
}
