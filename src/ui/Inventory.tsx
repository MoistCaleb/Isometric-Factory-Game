// Bottom HUD (DESIGN §8): 9 tool slots + bag with the 27-slot global inventory.
// Tap a slot to pick it up, tap another to move/swap/merge.
import { registry } from '../content/registry';
import type { SlotRef } from '../sim/player';
import type { Slot } from '../sim/state';
import type { Look } from './Recipes';

/** Item under the mouse (desktop R/U shortcuts). */
export let hoverItem: string | null = null;
let pressT = 0, longFired = false, lastTap = { id: '', t: 0 };

import { BATT_J } from '../data/machines';
import { fmtJ } from './format';
import { handRecipe, type CraftJob } from '../sim/craft';
import { digDone, type DigJob } from '../sim/dig';

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** Short in-slot label: material-less items keep their name; forms show the form word. */
function label(id: string, name: string): string {
  const words = name.split(' ');
  if (id.startsWith('tool:prospector')) return 'Prospect';
  if (id.startsWith('tool:')) return words.slice(-1)[0];
  return words.length > 2 ? words.slice(-2).join(' ') : name;
}

export function SlotView({ sl, sel, onClick, onLook }: { sl: Slot | null; sel?: boolean; onClick?: () => void; onLook?: (l: Look) => void }) {
  const def = sl ? registry().item(sl.id) : undefined;
  const max = def?.tool?.durability ?? 0;
  // Long-press = recipes, double-tap = uses (DESIGN §8).
  const down = () => {
    longFired = false;
    clearTimeout(pressT);
    if (sl && onLook) pressT = window.setTimeout(() => { longFired = true; onLook({ id: sl.id, tab: 'recipes' }); }, 450);
  };
  const click = () => {
    clearTimeout(pressT);
    if (longFired) return;
    const now = performance.now();
    if (sl && onLook && lastTap.id === sl.id && now - lastTap.t < 300) { lastTap = { id: '', t: 0 }; onLook({ id: sl.id, tab: 'uses' }); return; }
    lastTap = { id: sl?.id ?? '', t: now };
    onClick?.();
  };
  return (
    <button class={`slot ${sel ? 'sel' : ''}`} onPointerDown={down} onPointerUp={() => clearTimeout(pressT)} onPointerLeave={() => { clearTimeout(pressT); hoverItem = null; }}
      onPointerEnter={() => { hoverItem = sl?.id ?? null; }} onClick={click} onContextMenu={(e) => e.preventDefault()} title={def ? `${def.name}${sl!.dur !== undefined ? ` · ${sl!.dur}/${max} uses` : ''}${def.tool?.elec ? ` · ⚡ ${fmtJ(sl!.e ?? 0)} / ${fmtJ(BATT_J)}` : ''}` : ''}>
      {sl && def && (
        <>
          <span class="sw" style={{ background: hex(def.color) }} />
          <span class="lb">{label(sl.id, def.name)}</span>
          {sl.n > 1 && <span class="n">{sl.n}</span>}
          {sl.dur !== undefined && max > 0 && <span class="dur" style={{ width: `${(sl.dur / max) * 100}%` }} />}
          {def.tool?.elec && <span class="dur chg" style={{ width: `${Math.min(100, ((sl.e ?? 0) / BATT_J) * 100)}%` }} />}
        </>
      )}
    </button>
  );
}

interface Props {
  inv: (Slot | null)[];
  tools: (Slot | null)[];
  open: boolean;
  sel: SlotRef | null;
  onSel: (r: SlotRef | null) => void;
  onMove: (a: SlotRef, b: SlotRef) => void;
  onTrash: (a: SlotRef) => void;
  /** Use an item (loot crates). */
  onOpen: (id: string) => void;
  onToggle: () => void;
  onLook: (l: Look) => void;
  recipesOpen: boolean;
  onRecipes: () => void;
  cq: CraftJob[];
  onCancel: (i: number) => void;
  /** Area dig job (sim/dig) + cancel. */
  dj?: DigJob;
  onDigCancel: () => void;
  /** Bag / recipe buttons revealed by quests; `bump` changes on each pickup (bag button bounces); fresh = just revealed. */
  showBag?: boolean; showBook?: boolean; bump?: number; fresh?: (g: 'bag' | 'book') => boolean; onUsed?: (g: 'bag' | 'book') => void;
}

export function Inventory({ inv, tools, open, sel, onSel, onMove, onTrash, onOpen, onToggle, onLook, recipesOpen, onRecipes, cq, onCancel, dj, onDigCancel, showBag = true, showBook = true, bump = 0, fresh, onUsed }: Props) {
  const tap = (r: SlotRef, sl: Slot | null) => {
    if (!sel) { if (sl) onSel(r); return; }
    if (sel.box === r.box && sel.i === r.i) return onSel(null);
    onMove(sel, r);
    onSel(null);
  };
  const is = (r: SlotRef) => sel?.box === r.box && sel.i === r.i;
  return (
    <>
      {open && (
        <div class="bag">
          <div class="grid">
            {inv.map((sl, i) => <SlotView key={i} sl={sl} sel={is({ box: 'inv', i })} onClick={() => tap({ box: 'inv', i }, sl)} onLook={onLook} />)}
          </div>
          <div class="row bagbar">
            <span class="dim">{sel ? 'Tap a slot to move' : 'Tap an item to pick it up'}</span>
            <span class="grow" />
            {sel && (sel.box === 'inv' ? inv : tools)[sel.i]?.id.startsWith('crate:') && <button class="primary" onClick={() => { onOpen((sel.box === "inv" ? inv : tools)[sel.i]!.id); onSel(null); }}>🎁 Open</button>}
            {sel && <button onClick={() => { onTrash(sel); onSel(null); }} title="Destroy stack">🗑</button>}
          </div>
        </div>
      )}
      {(cq.length > 0 || dj) && (
        <div class="cqbar">
          {dj && (() => { const [d, n] = digDone(dj); return (
            <div class="cq" title={dj.g ? `Area gather ${dj.w}×${dj.h} · ${dj.n} picked · tap to cancel` : `Area dig ${dj.w}×${dj.h}, layer ${dj.z} of ${dj.z0}–${dj.z1} · ${dj.n} dug · tap to cancel`}>
              <button class="slot digjob" onClick={onDigCancel}>{dj.g ? '🌿' : '⛏'}<span class="n">{n - d}</span></button>
              <span class="cqp" style={{ width: `${(100 * d) / n}%` }} />
            </div>
          ); })()}
          {cq.map((j, i) => {
            const o = handRecipe(j.r)?.outputs[0];
            return (
              <div key={i} class={`cq ${j.w ? 'wait' : ''}`} title={`${j.w ? `Waiting for: ${j.w} · ` : ''}Tap to cancel`}>
                <SlotView sl={o ? { id: o.id, n: o.n * j.n } : null} onClick={() => onCancel(i)} />
                {i === 0 && <span class="cqp" style={{ width: `${(100 * j.p) / j.d}%` }} />}
              </div>
            );
          })}
        </div>
      )}
      <div class="hotbar">
        {tools.map((sl, i) => <SlotView key={i} sl={sl} sel={is({ box: 'tools', i })} onClick={() => tap({ box: 'tools', i }, sl)} onLook={onLook} />)}
        {(showBag || open) && <button key={`b${bump}`} class={`slot bagbtn ${open ? 'on' : ''}${bump ? ' bump' : ''}${fresh?.('bag') ? ' new' : ''}`} onClick={() => { onUsed?.('bag'); onToggle(); }} title="Inventory (I)">🎒</button>}
        {(showBook || recipesOpen) && <button class={`slot bagbtn ${recipesOpen ? 'on' : ''}${fresh?.('book') ? ' new' : ''}`} onClick={() => { onUsed?.('book'); onRecipes(); }} title="Recipes & crafting (C)">📖</button>}
      </div>
    </>
  );
}
