// Quest tracker (DESIGN §8): always-on card with the current quest, its tasks and a one-line next step. Picks a claimable
// quest first, then the pinned one, then the first open quest in book order; ‹ › cycles open quests (pins). The next
// unfinished task's `at` target gets a world beacon (App → renderer).
import { registry } from '../content/registry';
import { QUESTS, type QuestDef, type QuestTask, type Target } from '../data/quests';
import type { Inv } from '../sim/player';
import { QDONE, taskProgress, unlocked } from '../sim/quests';
import type { WorldGen } from '../world/gen';
import { Tree } from '../world/gen';
import { B } from '../world/blocks';

export const openQuests = (q: Record<string, number>) => QUESTS.filter((x) => !q[x.id] && unlocked(x, q));

/** The quest to show: claimable → pinned (if still open) → first open. */
export function trackedQuest(q: Record<string, number>, pinned: string | null): { quest: QuestDef; done: boolean } | null {
  const c = QUESTS.find((x) => q[x.id] === QDONE);
  if (c) return { quest: c, done: true };
  const open = openQuests(q);
  const p = open.find((x) => x.id === pinned) ?? open[0];
  return p ? { quest: p, done: false } : null;
}

type View = Inv & { flags: Record<string, number> };
/** First unfinished task. */
export const nextTask = (quest: QuestDef, v: View, built: Record<string, number>) =>
  quest.tasks.find((t) => { const [a, b] = taskProgress(t, v, built); return a < b; });

export function taskLabel(t: QuestTask) {
  const reg = registry();
  return t.k === 'build' ? `Build: ${reg.item(`struct:${t.id}`)?.name ?? t.id}` : t.k === 'flag' ? t.label : t.label ?? reg.item(t.ids[0])?.name ?? t.ids[0];
}

function hintOf(t: QuestTask) {
  if (t.hint) return t.hint;
  const reg = registry();
  if (t.k === 'build') return `Craft a ${reg.item(`struct:${t.id}`)?.name ?? t.id} (📖), then place it with 🏭 Build`;
  if (t.k === 'flag') return t.label;
  const hand = t.ids.some((id) => reg.recipesFor(id).some((r) => r.machine === 'hand'));
  return `Get ${t.n} × ${t.label ?? reg.item(t.ids[0])?.name ?? t.ids[0]}${hand ? ' — craftable by hand in 📖' : ''}`;
}

/** Nearest tile within r of (cx, cy) that matches a tracker target (unpicked, unfelled). */
export function findTarget(gen: WorldGen, diffs: Record<string, number>, at: Target, cx: number, cy: number, r = 24): { x: number; y: number } | null {
  const hit = (x: number, y: number) => {
    if (!gen.inBounds(y)) return false;
    const xx = gen.wrapX(x), k = `${xx},${y}`;
    switch (at) {
      case 'tree': { const t = gen.tree(xx, y); return t !== Tree.None && t !== Tree.Cactus && diffs[`${k},t`] === undefined && diffs[`${k},0`] === undefined; }
      case 'plant': return diffs[`${k},p`] === undefined && !!gen.plant(xx, y);
      case 'sample': return diffs[`${k},s`] === undefined && !!gen.sample(xx, y);
      case 'clay': case 'gravel': return (diffs[`${k},0`] ?? gen.block(xx, y, 0)) === B[at];
    }
  };
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  for (let d = 0; d <= r; d++) {
    for (let i = -d; i <= d; i++) {
      for (const [x, y] of [[x0 + i, y0 - d], [x0 + i, y0 + d], [x0 - d, y0 + i], [x0 + d, y0 + i]]) if (hit(x, y)) return { x: gen.wrapX(x), y };
    }
  }
  return null;
}

interface Props {
  q: Record<string, number>; flags: Record<string, number>; inv: Inv; built: Record<string, number>;
  pinned: string | null; onPin: (id: string) => void; onClaim: (id: string) => void; onOpen: (id: string) => void;
  min: boolean; onMin: () => void; noTarget: boolean;
}

export function Tracker({ q, flags, inv, built, pinned, onPin, onClaim, onOpen, min, onMin, noTarget }: Props) {
  const tr = trackedQuest(q, pinned);
  if (!tr) return null;
  const { quest, done } = tr, v = { ...inv, flags }, open = openQuests(q);
  const i = open.indexOf(quest), nt = done ? undefined : nextTask(quest, v, built);
  const cycle = (d: number) => open.length && onPin(open[(Math.max(0, i) + d + open.length) % open.length].id);
  return (
    <div class={`tracker ${done ? 'done' : ''}`}>
      <div class="row thead">
        <button class="tt" onClick={() => onOpen(quest.id)} title="Open in the quest book (L)">{done ? '🎁' : '📜'} {quest.title}</button>
        {!done && open.length > 1 && <>
          <button onClick={() => cycle(-1)} title="Previous open quest">‹</button>
          <button onClick={() => cycle(1)} title="Next open quest">›</button>
        </>}
        <button onClick={onMin} title={min ? 'Show tasks' : 'Hide tasks'}>{min ? '▸' : '▾'}</button>
      </div>
      {done && <div class="row"><span class="grow ok">✔ Quest complete!</span><button class="primary" onClick={() => onClaim(quest.id)}>Claim reward</button></div>}
      {!done && !min && quest.tasks.map((t, k) => {
        const [a, b] = taskProgress(t, v, built), ok = a >= b;
        return <div key={k} class={`ttask ${ok ? 'ok' : t === nt ? 'cur' : 'dim'}`}>{ok ? '✔' : t === nt ? '▸' : '○'} {taskLabel(t)}{t.k !== 'flag' && b > 1 ? ` ${Math.min(a, b)}/${b}` : ''}</div>;
      })}
      {nt && <div class="thint">👉 {hintOf(nt)}{nt.at && noTarget ? ' (none nearby — look around)' : ''}</div>}
    </div>
  );
}
