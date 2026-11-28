import { describe, expect, it } from 'vitest';
import { planet } from '../src/data/planets';
import { count, digTarget, give, mineLook } from '../src/sim/player';
import { areaDig, cancelDig, HIT_TICKS } from '../src/sim/dig';
import { step } from '../src/sim/step';
import { newGame } from '../src/sim/state';
import { B } from '../src/world/blocks';
import { Water, worldGen } from '../src/world/gen';

const s0 = newGame(7);
const gen = worldGen(7, planet('earth'));
/** A 3×3 dry, treeless, built-free patch with dirt under it. */
function patch() {
  for (let r = 0; r < 300; r++) for (let dx = -r; dx <= r; dx++) {
    const x = gen.wrapX(s0.spawn.x + dx), y = s0.spawn.y + r;
    let ok = true;
    for (let i = 0; i < 3 && ok; i++) for (let j = 0; j < 3 && ok; j++) {
      const sf = gen.surface(x + i, y + j);
      ok = sf.water === Water.None && !sf.ice && !gen.tree(x + i, y + j) && !gen.plant(x + i, y + j) && !gen.sample(x + i, y + j) && gen.block(x + i, y + j, 1) === B.dirt;
    }
    if (ok) return { x, y };
  }
  throw new Error('no patch');
}

describe('mining checks', () => {
  it('digTarget explains why a block cannot be dug', () => {
    const s = structuredClone(s0), p = patch();
    expect(digTarget(s, gen, p.x, p.y, 0).msg).toBeUndefined();
    expect(digTarget(s, gen, p.x, p.y, 2).msg).toMatch(/above or beside/);
    expect(mineLook(s, gen, p.x, p.y, 0)).toMatchObject({ z: 0, ok: true });
  });
});

describe('area dig', () => {
  it('digs a 3×3 layer at hand speed and sets the area flag', () => {
    const s = structuredClone(s0), p = patch();
    expect(areaDig(s, gen, p.x, p.y, p.x + 2, p.y + 2, 0, 1).ok).toBe(true);
    expect(areaDig(s, gen, p.x, p.y, p.x, p.y, 0, 1).ok).toBe(false);
    const need = digTarget(s, gen, p.x, p.y, 0).need!;
    for (let i = 0; i < need * HIT_TICKS; i++) step(s, gen);
    expect(s.diffs[`${p.x},${p.y},0`]).toBe(B.air);
    for (let i = 0; i < 9 * 40 * HIT_TICKS && s.dj; i++) step(s, gen);
    expect(s.dj).toBeUndefined();
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect(s.diffs[`${gen.wrapX(p.x + i)},${p.y + j},0`]).toBe(B.air);
    expect(s.diffs[`${p.x},${p.y},1`]).toBeUndefined(); // one layer only
    expect(s.flags.area).toBe(1);
    expect(count(s, 'dirt')).toBeGreaterThan(0);
  });
  it('corners in any order, size clamped, cancel', () => {
    const s = structuredClone(s0), p = patch();
    areaDig(s, gen, p.x + 20, p.y + 20, p.x, p.y, 0, 99);
    expect(s.dj).toMatchObject({ x: gen.wrapX(p.x + 13), y: p.y + 13, w: 8, h: 8, z0: 0, z1: 7 });
    expect(cancelDig(s).ok).toBe(true);
    expect(s.dj).toBeUndefined();
  });
  it('skips what it cannot dig and goes down layers', () => {
    const s = structuredClone(s0), p = patch();
    give(s, 'tool:shovel:flint', 1);
    areaDig(s, gen, p.x, p.y, p.x, p.y, 0, 4);
    for (let i = 0; i < 4000 && s.dj; i++) step(s, gen);
    expect(s.dj).toBeUndefined();
    expect(s.diffs[`${p.x},${p.y},1`]).toBe(B.air);
  });
});
