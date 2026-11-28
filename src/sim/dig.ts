// Area dig (DESIGN §8): the player marks a rectangle and a depth; the sim digs it layer by layer from the top at
// hand speed (one hit per HIT_TICKS, the same tools, rules and wear as tapping). It is hands-free, not faster.
// Cells that can't be dug (too hard, under water, buildings, trees without an axe) are skipped and reported at the end.
// Digging picks samples/plants and fells trees (axe) on the surface first. Gather mode (g) only does that: one
// surface pass doing what a tap does (fell or snap twigs, tap rubber trees, pick plants and samples), ground untouched.
import { B } from '../world/blocks';
import { LAYERS, type WorldGen } from '../world/gen';
import { builtOn } from './build';
import { simEvents } from './machines';
import { blockAt, digBlock, gather, type ActResult } from './player';
import { checkQuests } from './quests';
import type { GameState } from './state';

export interface DigJob {
  /** Corner (x wraps), size, layers z0..z1; z/i = current layer and cell index; t = tick counter; n = blocks dug. */
  x: number; y: number; w: number; h: number; z0: number; z1: number; z: number; i: number; t: number; n: number;
  skip: Record<string, number>; dig?: { key: string; hits: number };
  /** Gather mode; r = repeats on a tile that stays (twig snaps, resin taps). */
  g?: 1; r?: number;
}
/** Bare-hand snaps / treetap taps per tree in gather mode. */
export const REPEATS = 3;
export const AREA_MAX = 8, DEPTH_MAX = 8;
/** 4 hits per second, the hold-to-dig rate. */
export const HIT_TICKS = 5;

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Start digging the rectangle (x0, y0)–(x1, y1) from layer z down `layers` layers. */
export function areaDig(s: GameState, gen: WorldGen, x0: number, y0: number, x1: number, y1: number, z: number, layers: number, g?: boolean): ActResult {
  if (s.dj) return { ok: false, msg: 'Already digging an area — cancel it first' };
  const dx = mod(x1 - x0 + gen.w / 2, gen.w) - gen.w / 2;
  const w = Math.min(AREA_MAX, Math.abs(dx) + 1), h = Math.min(AREA_MAX, Math.abs(y1 - y0) + 1);
  const x = gen.wrapX(dx < 0 ? x0 - w + 1 : x0), y = Math.max(0, y1 < y0 ? y0 - h + 1 : y0);
  if (g) { s.dj = { x, y, w, h, z0: 0, z1: 0, z: 0, i: 0, t: 0, n: 0, skip: {}, g: 1 }; return { ok: true, msg: `Gathering ${w}×${h}` }; }
  z = Math.max(0, Math.min(LAYERS.bedrock - 1, z | 0));
  const z1 = Math.min(LAYERS.bedrock - 1, z + Math.max(1, Math.min(DEPTH_MAX, layers | 0)) - 1);
  s.dj = { x, y, w, h, z0: z, z1, z, i: 0, t: 0, n: 0, skip: {} };
  return { ok: true, msg: `Digging ${w}×${h}, ${z1 - z + 1} layer${z1 > z ? 's' : ''} deep` };
}

export function cancelDig(s: GameState): ActResult {
  if (!s.dj) return { ok: false };
  const g = s.dj.g;
  s.dj = undefined;
  return { ok: true, msg: g ? 'Area gather cancelled' : 'Area dig cancelled' };
}

/** Blocks done / total, for the queue strip. */
export const digDone = (j: DigJob) => [(j.z - j.z0) * j.w * j.h + j.i, (j.z1 - j.z0 + 1) * j.w * j.h] as const;

function finish(s: GameState, why?: string) {
  const j = s.dj!;
  s.dj = undefined;
  if (j.n) { s.flags.area = (s.flags.area ?? 0) + 1; checkQuests(s); }
  const sk = Object.entries(j.skip).map(([m, n]) => `${n}× ${m}`).join('; ');
  const done = j.g ? `Area gathered: ${j.n} pick${j.n === 1 ? '' : 's'}` : `Area dug: ${j.n} block${j.n === 1 ? '' : 's'}`;
  simEvents.push({ ok: !why, sim: true, msg: [why ?? done, sk && `skipped ${sk}`].filter(Boolean).join(' · ') });
}

const skip = (j: DigJob, msg?: string) => { const m = (msg ?? 'blocked').toLowerCase(); j.skip[m] = (j.skip[m] ?? 0) + 1; };

/** Report a finished pick/chop/dig; true = stop (inventory full). */
function done(s: GameState, j: DigJob, r: ActResult): boolean {
  j.n++;
  const ch = Object.keys(r.changes ?? {});
  const f = ch.some((k) => k.endsWith(',s')) ? 'sample' : ch.some((k) => k.endsWith(',t')) ? 'chop' : ch.some((k) => !k.endsWith(',p')) ? 'mine' : undefined;
  if (f) s.flags[f] = (s.flags[f] ?? 0) + 1;
  const full = !!r.msg?.includes('Inventory full');
  simEvents.push({ ...r, sim: true, msg: full ? undefined : r.msg });
  if (full) finish(s, `Inventory full — area ${j.g ? 'gather' : 'dig'} stopped`);
  return full;
}

/** One tick: every HIT_TICKS, one hit on the next diggable cell. */
export function stepDig(s: GameState, gen: WorldGen) {
  const j = s.dj;
  if (!j || ++j.t < HIT_TICKS) return;
  j.t = 0;
  const cells = j.w * j.h;
  for (; j.z <= j.z1; j.z++, j.i = 0) {
    for (; j.i < cells; j.i++) {
      const x = gen.wrapX(j.x + (j.i % j.w)), y = j.y + Math.floor(j.i / j.w);
      if (!gen.inBounds(y) || blockAt(s, gen, x, y, j.z) === B.air) continue;
      if (j.z === 0) {
        // Surface first: samples, plants, trees (gather mode: everything a tap does; dig mode: fell with an axe).
        const r = gather(s, gen, x, y, j, !j.g);
        if (r && !r.ok) { skip(j, r.target && !r.msg?.toLowerCase().includes(r.target.toLowerCase()) ? `${r.target}: ${r.msg}` : r.msg); j.r = 0; continue; }
        if (r?.progress) return;
        if (r) {
          // A tree that stays (twig snaps, resin taps) gets a few goes, then the job moves on.
          const stays = !Object.keys(r.changes ?? {}).length && !r.ents;
          if (stays) { j.r = (j.r ?? 0) + 1; if (j.r >= REPEATS) { j.r = 0; j.i++; } }
          else { j.r = 0; if (j.g) j.i++; }
          done(s, j, r);
          return;
        }
        if (j.g) continue;
        if (builtOn(s, x, y)) { skip(j, 'built on'); continue; }
      }
      const r = digBlock(s, gen, x, y, j.z, j);
      if (!r.ok) { skip(j, r.msg); continue; }
      if (r.progress) return;
      j.i++;
      done(s, j, r);
      return;
    }
  }
  finish(s);
}
