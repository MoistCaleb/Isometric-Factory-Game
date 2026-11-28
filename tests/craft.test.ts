import { describe, expect, it } from 'vitest';
import { registry } from '../src/content/registry';
import { cancel, enqueue, handTicks, plan, stepCraft } from '../src/sim/craft';
import { simEvents } from '../src/sim/machines';
import { bestTool, count, give } from '../src/sim/player';
import { newGame } from '../src/sim/state';
import { migrate } from '../src/save/migrations';

const s0 = newGame(7);
const reg = registry();
const r = (out: string) => reg.recipesFor(out).find((x) => x.machine === 'hand' && !x.tools?.length)!;
const run = (s: ReturnType<typeof newGame>, ticks: number) => { for (let i = 0; i < ticks; i++) stepCraft(s); };

describe('hand-craft queue', () => {
  it('takes time per batch and gives outputs at the end', () => {
    const s = structuredClone(s0);
    give(s, 'shard:flint', 3);
    const rec = r('head_pickaxe:flint');
    expect(enqueue(s, rec.id, 1).ok).toBe(true);
    run(s, handTicks(rec) - 1);
    expect(count(s, 'head_pickaxe:flint')).toBe(0);
    expect(count(s, 'shard:flint')).toBe(0);
    run(s, 1);
    expect(count(s, 'head_pickaxe:flint')).toBe(1);
    expect(s.cq).toHaveLength(0);
    expect(s.flags.craft).toBe(1);
  });
  it('chain-queues hand-made ingredients first', () => {
    const s = structuredClone(s0);
    give(s, 'shard:flint', 3); give(s, 'stick:wood', 1); give(s, 'fiber', 1);
    const p = plan(s, r('tool:pickaxe:flint').id, 1);
    expect(p.jobs?.map((j) => j.r)).toEqual([r('head_pickaxe:flint').id, r('tool:pickaxe:flint').id]);
    expect(enqueue(s, r('tool:pickaxe:flint').id, 1).ok).toBe(true);
    expect(s.flags.chain).toBe(1);
    run(s, 400);
    expect(bestTool(s, 'pickaxe')).not.toBeNull();
    expect(s.cq).toHaveLength(0);
  });
  it('refuses when raw inputs are missing; cancel refunds the batch in progress', () => {
    const s = structuredClone(s0);
    expect(enqueue(s, r('head_pickaxe:flint').id, 1).msg).toMatch(/Missing/);
    give(s, 'shard:flint', 6);
    enqueue(s, r('head_pickaxe:flint').id, 2);
    run(s, 3);
    expect(count(s, 'shard:flint')).toBe(3);
    expect(cancel(s, 0).ok).toBe(true);
    expect(count(s, 'shard:flint')).toBe(6);
    expect(s.cq).toHaveLength(0);
  });
  it('waits (once-reported) when inputs vanish', () => {
    const s = structuredClone(s0);
    give(s, 'shard:flint', 3);
    enqueue(s, r('head_pickaxe:flint').id, 1);
    s.inv.fill(null);
    simEvents.length = 0;
    run(s, 50);
    expect(s.cq[0].w).toBeTruthy();
    expect(simEvents.filter((e) => /waits/.test(e.msg ?? ''))).toHaveLength(1);
  });
  it('migrates v14 saves', () => {
    const { cq: _cq, ...old } = structuredClone(s0);
    expect(migrate({ ...old, version: 14 } as never).cq).toEqual([]);
  });
});
