// Hand-craft queue (DESIGN §8): crafting happens from the inventory, one batch at a time, each taking
// a short time. Inputs are taken when a batch starts; cancelling refunds the batch in progress.
// Queuing a recipe with missing ingredients first queues the hand recipes that make them (chain).
import { registry } from '../content/registry';
import type { Recipe } from '../content/types';
import { bestTool, count, give, missing, take, wear, type Inv, type ActResult } from './player';
import { next } from './rng';
import { checkQuests } from './quests';
import { simEvents } from './machines';
import type { GameState } from './state';

export interface CraftJob { r: string; n: number; p: number; d: number; w?: string }
export const CQ_MAX = 12;
const DEPTH = 5;

/** Ticks per batch: 0.5 s + 0.2 s per input item, at most 5 s. */
export const handTicks = (r: Recipe) => Math.min(100, 10 + 4 * r.inputs.reduce((a, i) => a + i.n, 0));

let byId: Map<string, Recipe> | null = null;
export const handRecipe = (id: string) => {
  byId ??= new Map(registry().recipes.filter((r) => r.machine === 'hand').map((r) => [r.id, r]));
  return byId.get(id);
};

/** Hand recipe that makes an item (prefers one without chance outputs). */
function maker(id: string, seen: Set<string>): Recipe | undefined {
  return registry().recipesFor(id).filter((r) => r.machine === 'hand' && !seen.has(r.id) && r.outputs.some((o) => o.id === id && o.chance === undefined))[0];
}

export type Plan = { jobs: { r: string; n: number }[]; miss?: undefined } | { jobs?: undefined; miss: string[] };

/** Jobs (ingredients first) that make n batches of recipe id from what the inventory holds now. */
export function plan(inv: Inv, id: string, n: number): Plan {
  const r = handRecipe(id);
  if (!r) return { miss: ['not a hand recipe'] };
  const have = new Map<string, number>();
  const has = (x: string) => have.get(x) ?? count(inv, x);
  const jobs: { r: string; n: number }[] = [], miss = new Set<string>();
  const reg = registry();
  const need = (rec: Recipe, k: number, depth: number, seen: Set<string>) => {
    for (const t of rec.tools ?? []) if (!bestTool(inv, t)) miss.add(t.replace('_', ' '));
    for (const x of rec.keep ?? []) if (has(x) < 1) miss.add(reg.item(x)?.name ?? x);
    for (const i of rec.inputs) {
      const want = i.n * k, got = Math.min(has(i.id), want);
      have.set(i.id, has(i.id) - got);
      if (got === want) continue;
      const m = depth < DEPTH ? maker(i.id, seen) : undefined;
      if (!m) { miss.add(reg.item(i.id)?.name ?? i.id); continue; }
      const per = m.outputs.filter((o) => o.id === i.id).reduce((a, o) => a + o.n, 0);
      const b = Math.ceil((want - got) / per);
      need(m, b, depth + 1, new Set([...seen, m.id]));
      jobs.push({ r: m.id, n: b });
      for (const o of m.outputs) if (o.chance === undefined) have.set(o.id, has(o.id) + o.n * b);
      have.set(i.id, has(i.id) - (want - got));
    }
  };
  need(r, n, 0, new Set([r.id]));
  if (miss.size) return { miss: [...miss] };
  jobs.push({ r: id, n });
  return { jobs };
}

/** Queue n batches (chain-queuing missing hand-made ingredients). */
export function enqueue(s: GameState, id: string, n: number): ActResult {
  n = Math.max(1, Math.min(64, n | 0));
  const p = plan(s, id, n);
  if (p.miss) return { ok: false, msg: `Missing: ${p.miss.join(', ')}` };
  if (s.cq.length + p.jobs.length > CQ_MAX) return { ok: false, msg: 'Craft queue full' };
  for (const j of p.jobs) s.cq.push({ r: j.r, n: j.n, p: 0, d: handTicks(handRecipe(j.r)!) });
  if (p.jobs.length > 1) s.flags.chain = (s.flags.chain ?? 0) + 1;
  return { ok: true };
}

/** Cancel job i, refunding the batch in progress. */
export function cancel(s: GameState, i: number): ActResult {
  const j = s.cq[i];
  if (!j) return { ok: false };
  if (j.p > 0) for (const x of handRecipe(j.r)?.inputs ?? []) give(s, x.id, x.n);
  s.cq.splice(i, 1);
  return { ok: true };
}

/** Advance the head job one tick. */
export function stepCraft(s: GameState) {
  const j = s.cq[0];
  if (!j) return;
  const r = handRecipe(j.r);
  if (!r) { s.cq.shift(); return; }
  if (j.p === 0) {
    const miss = missing(s, r)?.join(', ');
    if (miss) {
      if (!j.w) simEvents.push({ ok: false, sim: true, msg: `Crafting ${r.outputs[0] && (registry().item(r.outputs[0].id)?.name ?? r.outputs[0].id)} waits for: ${miss}` });
      j.w = miss;
      return;
    }
    j.w = undefined;
    for (const x of r.inputs) take(s, x.id, x.n);
  }
  if (++j.p < j.d) return;
  let msg: string | undefined, lost = 0;
  for (const t of r.tools ?? []) { const b = bestTool(s, t); if (b) msg = wear(s, b.i) ?? msg; }
  const gained: { id: string; n: number }[] = [];
  for (const o of r.outputs) {
    if (o.chance !== undefined && next(s) >= o.chance) continue;
    const left = give(s, o.id, o.n);
    lost += left;
    if (o.n > left) gained.push({ id: o.id, n: o.n - left });
  }
  if (lost) msg = [msg, 'Inventory full — items dropped'].filter(Boolean).join(' · ');
  simEvents.push({ ok: true, sim: true, msg, gained });
  s.flags.craft = (s.flags.craft ?? 0) + 1;
  checkQuests(s);
  j.p = 0;
  if (--j.n <= 0) s.cq.shift();
}

