import { useEffect, useMemo, useState } from 'preact/hooks';
import { registry } from '../content/registry';
import type { Game } from '../game';
import { LEVEL_MAX, LEVEL_MIN, type Act, type Renderer, type View } from '../render/renderer';
import * as store from '../save/store';
import type { MachView, SimStats } from '../sim/client';
import { controllerAt, controllerInStorey, machineAt, MS, MS_TEXT } from '../sim/machines';
import { ACID, BLIGHT, HAZE, pollKey, SMOG } from '../sim/pollution';
const pollAt = (pl: Record<string, number> | undefined, key: string) => { const [x, y] = key.split(',').map(Number); return pl?.[pollKey(x, y)] ?? 0; };
import { STOREY } from '../sim/state';
import { mineLook, type ActResult, type SlotRef } from '../sim/player';
import { AREA_MAX, DEPTH_MAX } from '../sim/dig';
import { nearSide, topInStorey, type BaseKind } from '../sim/build';
import { isPlantItem } from '../data/crops';
import { BuildBar } from './BuildBar';
import { bytes, duration, gameClock, levelName, weatherText } from './format';
import { hoverItem, Inventory } from './Inventory';
import { Conduit } from './Conduit';
import { isConduit } from '../data/structures';
import { Recipes, type Look } from './Recipes';
import { Machine } from './Machine';
import { Veins } from './Veins';
import { claimable, Quests } from './Quests';
import { QUEST, type UI_FLAGS } from '../data/quests';
import { builtCounts, QDONE, unlocked } from '../sim/quests';
import { findTarget, nextTask, Tracker, trackedQuest } from './Tracker';
import { rotateBp } from '../sim/blueprints';
import { BlueprintBar, type BpTool } from './Blueprints';
import { Planner } from './Planner';
import { Stats } from './Stats';

/** Modes: act, icon, short label, title, quest that reveals the button (DESIGN §8: buttons appear as quests need them). */
const ACTS: [Act, string, string, string, string | null][] = [
  ['mine', '⛏', 'Mine', 'Mining (X)', null],
  ['view', '👁', 'View', 'View (V) — tap machines to open them', 'pit_kiln'],
  ['build', '🏭', 'Build', 'Machine Build (B)', 'pit_kiln'],
  ['base', '🧱', 'Base', 'Base Build (N)', 'base_build'],
  ['demolish', '💥', 'Demolish', 'Demolition (Z)', 'demolish'],
  ['blueprint', '📋', 'Copy', 'Blueprints (Y)', 'm_blueprint'],
];
/** Top-bar / hotbar buttons → quest that reveals them. */
const GATES = { cam: 'camera', maps: 'maps', veins: 'samples', overlays: 'samples', planner: 'm_planner', stats: 'm_stats', alerts: 'fire', bag: 'crates', book: 'recipes', zbar: 'camera' } as const;
type Gate = keyof typeof GATES | Act;
const GATE_NAME: Partial<Record<Gate, string>> = { cam: '⟲ ⟳ rotate', maps: '🗺 Map / 🌐 Globe', veins: '◎ Veins', overlays: '🎛 Overlays', planner: '📐 Planner', stats: '📈 Stats',
  alerts: '⚠ Alerts', bag: '🎒 Bag', book: '📖 Recipes', zbar: 'level bar', view: '👁 View', build: '🏭 Build', base: '🧱 Base', demolish: '💥 Demolish', blueprint: '📋 Blueprints' };
let prevGates: Record<string, boolean> | null = null;
const ls = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } } };
interface Floater { id: number; x: number; y: number; text: string }

interface Feed { id: number; text: string; err?: boolean }
let feedId = 0;
/** Tile of the last hand dig (hit progress → mining highlight). */
let lastMine: { x: number; y: number } | null = null;
/** Last quest state seen (completion toasts). */
let lastQ: Record<string, number> | null = null;
/** Tutorial flags already sent this session. */
const sentFlags = new Set<string>();
let lastView: View | null = null, lastPaused: boolean | null = null;

/** Paste preview of a blueprint at rotation r (P5f). */
const bpGhost = (bp: import('../sim/blueprints').Blueprint, r: number) => {
  const b = rotateBp(bp, r);
  return { kind: 'bp' as const, cells: b.ents.map((e): [number, number, number, string, number] => [e.x, e.y, e.b, e.s, e.r]), sig: `${bp.name}:${bp.ents.length}:${r}` };
};

/** Alerts (DESIGN §8): machines stuck in a bad status for ALERT_MS, plus explosions. Tap one to fly there. */
export interface Alert { key: string; st: number; msg: string; t: number; boom?: boolean }
const BAD: number[] = [MS.noFuel, MS.full, MS.noWater, MS.noWaterIn, MS.dry, MS.noSteam, MS.minedOut, MS.noSun, MS.noPower, MS.noFlow, MS.noHeat, MS.coils, MS.hatchW, MS.tier];
const ALERT_MS = 3000;
/** First time each machine was seen in its current bad status (`key` → [status, ms]). */
const badSince = new Map<string, [number, number]>();

export function App({ game, renderer }: { game: Game; renderer: Renderer }) {
  const [view, setView] = useState<View>({ ...renderer.view });
  const [hover, setHover] = useState<string | null>(null);
  const [stats, setStats] = useState<SimStats>(game.sim.stats);
  const [menu, setMenu] = useState(false);
  const [saves, setSaves] = useState<store.SaveMeta[]>([]);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [act, setAct] = useState<Act>(renderer.act);
  const [inv, setInv] = useState({ inv: game.sim.inv, tools: game.sim.tools });
  const [bag, setBag] = useState(false);
  const [sel, setSel] = useState<SlotRef | null>(null);
  const [feed, setFeed] = useState<Feed[]>([]);
  const [dig, setDig] = useState<string | null>(null);
  const [book, setBook] = useState(false);
  const [look, setLook] = useState<Look | null>(null);
  const [buildId, setBuildId] = useState<string | null>(null);
  const [rot, setRot] = useState(0);
  const [baseKind, setBaseKind] = useState<BaseKind>('floor');
  const [mineTool, setMineTool] = useState<'dig' | 'area' | 'gather' | 'prospect'>('dig');
  /** Area dig: first corner, depth in layers. */
  const [digAnchor, setDigAnchor] = useState<{ x: number; y: number } | null>(null);
  const [digDepth, setDigDepth] = useState(1);
  const [journal, setJournal] = useState(false);
  const [, setVeinTick] = useState(0);
  const [machKey, setMachKey] = useState<string | null>(null);
  /** Open pipe/cable panel · channel for new pipes/cables. */
  const [conKey, setConKey] = useState<string | null>(null);
  const [ch, setCh] = useState(0);
  const [machView, setMachView] = useState<MachView | null>(null);
  const [qbook, setQbook] = useState(false);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [booms, setBooms] = useState<Alert[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [ovOpen, setOvOpen] = useState(false);
  const [bpTool, setBpTool] = useState<BpTool>('copy');
  const [bpAnchor, setBpAnchor] = useState<{ x: number; y: number } | null>(null);
  /** Planner (item to start from, '' = empty) · statistics panel (P5f). */
  const [planner, setPlanner] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [pinned, setPinned] = useState<string | null>(() => ls.get('track'));
  const [tmin, setTmin] = useState(() => ls.get('track:min') === '1');
  const [allUi, setAllUi] = useState(() => ls.get('ui:all') === '1');
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [floats, setFloats] = useState<Floater[]>([]);
  const [bump, setBump] = useState(0);
  const [qStart, setQStart] = useState<string | null>(null);
  const openMach = (k: string | null) => {
    setMachKey(k); setMachView(null); game.sim.watch(k); renderer.setSelected(k);
    if (k) { setJournal(false); setBook(false); setBag(false); setMenu(false); setPlanner(null); setStatsOpen(false); } else renderer.setGhosts({});
  };
  const flag = (id: (typeof UI_FLAGS)[number]) => { if (!sentFlags.has(id)) { sentFlags.add(id); game.sim.cmd({ k: 'flag', id }); } };
  const openLook = (l: Look) => { setLook(l); setBook(true); setBag(false); setMenu(false); setSel(null); };

  const refresh = () => store.list().then(setSaves).catch(() => setSaves([]));
  const push = (text: string, err?: boolean) => {
    const f = { id: feedId++, text, err };
    setFeed((l) => (l.some((x) => x.text === text) ? l : [...l.slice(-3), f]));
    setTimeout(() => setFeed((l) => l.filter((x) => x !== f)), 2200);
  };
  useEffect(() => {
    game.sim.onStats = (st) => {
      setStats(st); renderer.setDigJob(st.dj); renderer.setStatuses(game.showcase ? Object.fromEntries(Object.keys(renderer.entities).map((k) => [k, 1])) : st.ms); renderer.setPollution(st.pl); renderer.setPowerLoad(st.pn); renderer.setHaz(st.hz);
      const now = performance.now(), list: Alert[] = [];
      for (const [k, s] of Object.entries(st.ms ?? {})) {
        const ma = machineAt(renderer.entities, k);
        // A full boiler is just idling; a solar boiler waiting for sunshine at night is normal.
        const bad = BAD.includes(s) && !(ma?.def.run === 'boiler' && (s === MS.full || s === MS.noSun)) && !(ma?.def.ambient === 'sun' && s === MS.noSun);
        if (!bad) { badSince.delete(k); continue; }
        const b = badSince.get(k);
        if (!b || b[0] !== s) { badSince.set(k, [s, now]); continue; }
        if (now - b[1] < ALERT_MS) continue;
        const msg = `${ma?.st.name ?? 'Machine'}: ${MS_TEXT[s]}`;
        if (now - b[1] < ALERT_MS + 300) push(`⚠ ${msg}`, true);
        list.push({ key: k, st: s, msg, t: b[1] });
      }
      for (const k of badSince.keys()) if (!st.ms?.[k]) badSince.delete(k);
      setAlerts(list);
      if (st.q && lastQ) for (const [id, v] of Object.entries(st.q)) if (v === QDONE && !lastQ[id]) push(`✔ Quest complete: ${QUEST.get(id)?.title ?? id} 🎁`);
      if (st.q) lastQ = st.q;
      if (lastPaused === false && st.paused) flag('pause');
      lastPaused = st.paused;
    };
    game.sim.onMach = (mv) => {
      setMachView(mv);
      renderer.setGhosts(mv.m && renderer.entities[mv.key] ? Object.fromEntries(mv.miss) : {});
    };
    game.onChange = refresh;
    game.onToast = (msg, err) => { setToast({ msg, err }); setTimeout(() => setToast(null), 2500); };
    const prevWorld = game.onWorld;
    game.onWorld = (s) => { prevWorld?.(s); setInv({ inv: s.inv, tools: s.tools }); };
    game.sim.onAct = (r: ActResult) => {
      if (r.changes) renderer.applyChanges(r.changes);
      if (r.ents || r.base) renderer.applyBuild(r.ents, r.base);
      if (r.veins && Object.keys(r.veins).length) { renderer.applyVeins(r.veins); setTimeout(() => setVeinTick((t) => t + 1), 50); }
      setInv({ inv: game.sim.inv, tools: game.sim.tools });
      if (!r.sim) {
        setDig(r.progress && r.target ? `${r.target} ${r.progress[0]}/${r.progress[1]}` : null);
        renderer.digProg = r.progress && lastMine ? { ...lastMine, f: r.progress[0] / r.progress[1] } : null;
      }
      const reg = registry();
      // Pickups float up from the tile they came from and bump the bag button.
      const from = !r.sim ? lastMine : r.changes ? Object.keys(r.changes)[0]?.split(',').map(Number) : null;
      const at = from ? renderer.screenAt(Array.isArray(from) ? from[0] : from.x, Array.isArray(from) ? from[1] : from.y) : null;
      if (r.gained?.length) {
        setBump((b) => b + 1);
        if (at) {
          const fl = r.gained.slice(0, 4).map((g, i) => ({ id: feedId++, x: at[0], y: at[1] - i * 18, text: `+${g.n} ${reg.item(g.id)?.name ?? g.id}` }));
          setFloats((l) => [...l.slice(-12), ...fl]);
          setTimeout(() => setFloats((l) => l.filter((f) => !fl.includes(f))), 1200);
        }
      }
      for (const g of at ? [] : r.gained ?? []) push(`+${g.n} ${reg.item(g.id)?.name ?? g.id}`);
      if (r.msg) push(r.msg, !r.ok);
      if (r.sim && !r.ok && r.msg) {
        const key = Object.keys(r.ents ?? {})[0];
        if (key) setBooms((l) => [...l.slice(-4), { key, st: -1, msg: r.msg!, t: performance.now(), boom: true }]);
      }
    };
    renderer.onPan = () => flag('pan');
    renderer.onView = (v) => {
      setView(v);
      const p = lastView;
      lastView = { ...v };
      if (!p) return;
      if (v.mode !== p.mode) { if (v.mode === 'map') flag('map'); if (v.mode === 'globe') flag('globe'); return; }
      if (v.zoom !== p.zoom || v.mapZoom !== p.mapZoom) flag('zoom');
      if (v.rot !== p.rot) flag('rotate');
      if (v.level < p.level && v.level < 0) flag('level_down');
      if (v.level > p.level && v.level > 0) flag('level_up');
      if (v.veins && !p.veins) flag('overlay');
      if (v.pipes && !p.pipes) flag('pipe_overlay');
      if (v.poll && !p.poll) flag('poll_overlay');
      if (v.power && !p.power) flag('power_overlay');
    };
    renderer.onHover = setHover;
    refresh();
  }, [game, renderer]);

  const pickAct = (a: Act) => {
    renderer.act = a; setAct(a); setDig(null);
    // Mining works at the surface and below; building at the surface and above.
    if ((a === 'mine' && renderer.view.level > 0) || ((a === 'build' || a === 'base' || a === 'demolish' || a === 'blueprint') && renderer.view.level < 0)) renderer.setLevel(0);
    setBpAnchor(null); setDigAnchor(null);
  };

  // Tile clicks + ghost preview for the active mode.
  useEffect(() => {
    renderer.ghost = act === 'build' && buildId ? (isPlantItem(buildId) ? null : { kind: 'struct', id: buildId.replace('struct:', ''), r: rot })
      : act === 'base' ? { kind: 'base', part: baseKind } : act === 'demolish' ? { kind: 'demolish' }
      : act === 'blueprint' && bpTool === 'copy' && bpAnchor ? { kind: 'area', ax: bpAnchor.x, ay: bpAnchor.y }
      : act === 'mine' && (mineTool === 'area' || mineTool === 'gather') && digAnchor ? { kind: 'area', ax: digAnchor.x, ay: digAnchor.y }
      : act === 'blueprint' && typeof bpTool === 'number' && game.sim.bps[bpTool] ? bpGhost(game.sim.bps[bpTool], rot) : null;
    renderer.holdDig = act === 'mine' && mineTool === 'dig';
    renderer.mineLook = (x, y, z) => mineLook({ diffs: renderer.diffMap, ents: renderer.entities, base: renderer.baseMap, inv: game.sim.inv, tools: game.sim.tools }, renderer.world!, x, y, z);
    renderer.onTile = (x, y, level, fx, fy, block) => {
      const say = (m: string) => push(m, true);
      if (act === 'view') {
        // The visible block under the pointer first (e.g. the top of a tall multiblock seen from an upper level).
        const [bx, by, bb] = block?.split(',').map(Number) ?? [];
        const k = (block ? controllerAt(renderer.entities, renderer.width, bx, by, bb) : null)
          ?? (level >= 0 ? controllerInStorey(renderer.entities, renderer.width, x, y, level) : null);
        if (k) { setConKey(null); return openMach(k); }
        // Pipe / cable: the hit block, else the top conduit in the viewed storey.
        const ents = renderer.entities, xx = ((x % renderer.width) + renderer.width) % renderer.width;
        const ck = block && ents[block] && isConduit(ents[block].s) ? block
          : level >= 0 ? [2, 1, 0].map((i) => `${xx},${y},${level * STOREY + i}`).find((kk) => ents[kk] && isConduit(ents[kk].s)) : undefined;
        if (ck) { openMach(null); setConKey(ck); return; }
        // Planter (P5h): harvest a mature crop.
        const pk = level >= 0 ? topInStorey(ents, xx, y, level) : null;
        if (pk && ents[pk].s === 'planter') game.sim.cmd({ k: 'harvest', x, y, f: level });
        return;
      }
      if (act === 'mine' && mineTool === 'prospect') return game.sim.cmd({ k: 'prospect', x, y });
      if (act === 'mine' && level > 0) return say('Mining works at the surface and below');
      if (act === 'mine' && (mineTool === 'area' || mineTool === 'gather')) {
        if (!digAnchor) return setDigAnchor({ x, y });
        setDigAnchor(null);
        return game.sim.cmd({ k: 'areadig', x0: digAnchor.x, y0: digAnchor.y, x1: x, y1: y, z: -level, n: digDepth, g: mineTool === 'gather' });
      }
      if (act === 'mine') { lastMine = { x, y }; return game.sim.cmd({ k: 'mine', x, y, z: -level }); }
      if (level < 0) return say('Build at the surface or above');
      if (act === 'blueprint') {
        if (typeof bpTool === 'number') return game.sim.cmd({ k: 'bppaste', i: bpTool, x, y, f: level, r: rot });
        if (!bpAnchor) return setBpAnchor({ x, y });
        const name = prompt('Blueprint name', `Blueprint ${game.sim.bps.length + 1}`);
        setBpAnchor(null);
        if (name !== null) game.sim.cmd({ k: 'bpcopy', x0: bpAnchor.x, y0: bpAnchor.y, x1: x, y1: y, f: level, name });
        return;
      }
      if (act === 'build') return buildId ? game.sim.cmd({ k: 'place', id: buildId, x, y, f: level, r: rot, ch }) : say('Pick a structure to place');
      if (act === 'base') return game.sim.cmd({ k: 'base', kind: baseKind, x, y, f: level, side: nearSide(fx, fy) });
      if (act === 'demolish') {
        const edge = Math.min(fx, fy, 1 - fx, 1 - fy) < 0.22;
        game.sim.cmd({ k: 'demolish', x, y, f: level, side: edge ? nearSide(fx, fy) : undefined });
      }
    };
  }, [act, buildId, rot, baseKind, mineTool, bpTool, bpAnchor, digAnchor, digDepth, inv]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); game.togglePause(); }
      if (e.code === 'Escape') setMenu((m) => !m);
      if (e.code === 'KeyI' || e.code === 'Tab') { e.preventDefault(); setBag((b) => !b); setBook(false); setSel(null); }
      if (e.code === 'KeyC') { setBook((b) => !b); setBag(false); }
      if ((e.code === 'KeyR' || e.code === 'KeyU') && hoverItem) openLook({ id: hoverItem, tab: e.code === 'KeyR' ? 'recipes' : 'uses' });
      if (e.code === 'KeyV') pickAct('view');
      if (e.code === 'KeyX') pickAct('mine');
      if (e.code === 'KeyB') pickAct('build');
      if (e.code === 'KeyN') pickAct('base');
      if (e.code === 'KeyZ') pickAct('demolish');
      if (e.code === 'KeyY') pickAct('blueprint');
      if (e.code === 'KeyF') setRot((r) => (r + 1) % 4);
      if (e.code === 'KeyO') renderer.toggleVeins();
      if (e.code === 'KeyH') renderer.togglePipes();
      if (e.code === 'KeyK') renderer.togglePoll();
      if (e.code === 'KeyT') renderer.togglePower();
      if (e.code === 'KeyJ') setJournal((j) => !j);
      if (e.code === 'KeyL') setQbook((q) => !q);
      if (e.code === 'KeyP') { pickAct('mine'); setMineTool((m) => (m === 'prospect' ? 'dig' : 'prospect')); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [game]);

  useEffect(() => { if (bag) flag('bag'); }, [bag]);
  useEffect(() => { if (journal) flag('journal'); }, [journal]);
  useEffect(() => { if (machKey) flag('machine'); }, [machKey]);
  useEffect(() => { if (alertsOpen) flag('alerts'); }, [alertsOpen]);
  useEffect(() => { if (planner !== null) flag('planner'); }, [planner]);
  useEffect(() => { if (statsOpen) flag('stats'); }, [statsOpen]);
  const openPanel = (p: 'planner' | 'stats', on: boolean, id = '') => {
    setPlanner(p === 'planner' && on ? id : null); setStatsOpen(p === 'stats' && on);
    if (on) { setMenu(false); setJournal(false); setQbook(false); setBook(false); openMach(null); }
  };

  const allAlerts = [...booms, ...alerts];
  const goAlert = (a: Alert) => {
    const [x, y, b] = a.key.split(',').map(Number);
    renderer.flyTo(x, y); renderer.setLevel(Math.floor(b / STOREY));
    if (a.boom) setBooms((l) => l.filter((o) => o !== a)); else openMach(a.key);
    setAlertsOpen(false);
  };
  const pollHere = renderer.pollHere;
  useEffect(() => { if (look?.tab === 'uses') flag('uses'); }, [look]);

  const reg = registry();
  const pick = () => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = '.ifgsave';
    i.onchange = () => i.files?.[0] && game.importSave(i.files[0]);
    i.click();
  };
  const iso = view.mode === 'iso';

  // Buttons appear as quests need them; a freshly revealed one pulses until used.
  const qs = stats.q ?? {};
  const opened = (id: string | null) => allUi || !!game.showcase || !id || !!qs[id] || (QUEST.has(id) && unlocked(QUEST.get(id)!, qs));
  const gate = (g: Gate) => (g in GATES ? opened(GATES[g as keyof typeof GATES]) : opened(ACTS.find((a) => a[0] === g)?.[4] ?? null));
  const nw = (g: Gate) => (fresh.has(g) ? ' new' : '');
  const used = (g: Gate) => fresh.has(g) && setFresh((f) => { const n = new Set(f); n.delete(g); return n; });
  useEffect(() => {
    if (!stats.q) return;
    const now = Object.fromEntries([...Object.keys(GATES), ...ACTS.map((a) => a[0])].map((g) => [g, gate(g as Gate)]));
    const added = prevGates ? Object.keys(now).filter((g) => now[g] && !prevGates![g]) : [];
    prevGates = now;
    if (!added.length || allUi) return;
    setFresh((f) => new Set([...f, ...added]));
    push(`New: ${[...new Set(added.map((g) => GATE_NAME[g as Gate]))].join(', ')}`);
  }, [stats.q, allUi]);

  // Quest tracker + its world beacon.
  const built = useMemo(() => builtCounts(renderer.entities), [stats.q, inv]);
  const tr = trackedQuest(qs, pinned);
  const nt = tr && !tr.done ? nextTask(tr.quest, { ...inv, flags: stats.fl ?? {} }, built) : undefined;
  const [target, setTarget] = useState<{ x: number; y: number } | null>(null);
  const tgtKey = nt?.at && iso && view.level === 0 ? `${nt.at},${Math.round(view.x / 6)},${Math.round(view.y / 6)}` : '';
  useEffect(() => {
    const t = tgtKey && renderer.world ? findTarget(renderer.world, renderer.diffMap, nt!.at!, view.x, view.y) : null;
    setTarget(t); renderer.beacon = t;
  }, [tgtKey, inv]);
  const pin = (id: string) => { setPinned(id); ls.set('track', id); };
  const showTracker = iso && !menu && !qbook && planner === null && !statsOpen && !journal;

  return (
    <>
      <div class="rotate">⟲ Rotate your device to landscape</div>
      <div class="top">
        <button onClick={() => game.togglePause()} title="Space">{stats.paused ? '▶' : '❚❚'}</button>
        <span>{gameClock(stats.tick)}</span>
        <span>{weatherText(stats)}</span>
        {iso && pollHere >= 5 && <span class={pollHere >= SMOG ? 'err' : pollHere >= HAZE ? 'warn' : 'dim'} title={`Pollution here (haze ${HAZE}, blight ${BLIGHT}: trees wither, smog ${SMOG}: machines −25 % speed, acid rain ${ACID}: exposed machines and bare wire corrode in rain)`}>☁ {Math.round(pollHere)}{pollHere >= ACID ? ' acid' : pollHere >= SMOG ? ' smog' : pollHere >= BLIGHT ? ' blight' : pollHere >= HAZE ? ' haze' : ''}</span>}
        <span class="dim tps">{stats.paused ? 'Paused' : `${stats.tps} TPS · ${stats.mspt.toFixed(2)} ms`}</span>
        <span class="grow" />
        {iso && gate('cam') && <button class={nw('cam')} onClick={() => { used('cam'); renderer.rotate(-1); }} title="Q">⟲</button>}
        {iso && gate('cam') && <button class={nw('cam')} onClick={() => { used('cam'); renderer.rotate(1); }} title="E">⟳</button>}
        {(gate('maps') || !iso) && <>
          <button class={iso ? 'on' : ''} onClick={() => renderer.setMode('iso')} title="Local view">📍<span class="lbl"> Local</span></button>
          <button class={(view.mode === 'map' ? 'on' : '') + nw('maps')} onClick={() => { used('maps'); renderer.setMode('map'); }} title="Map (M)">🗺<span class="lbl"> Map</span></button>
          <button class={(view.mode === 'globe' ? 'on' : '') + nw('maps')} onClick={() => { used('maps'); renderer.setMode('globe'); }} title="Globe (G)">🌐<span class="lbl"> Globe</span></button>
        </>}
        <button class={qbook ? 'on' : ''} onClick={() => { setQStart(null); setQbook(!qbook); setMenu(false); }} title="Quest book (L)">📜<span class="lbl"> Quests</span>{claimable(stats.q) > 0 && <span class="badge">{claimable(stats.q)}</span>}</button>
        {gate('veins') && <button class={`wide ${journal ? 'on' : ''}${nw('veins')}`} onClick={() => { used('veins'); setJournal(!journal); setMenu(false); }} title="Veins (J) · overlay O">◎<span class="lbl"> Veins</span></button>}
        {gate('planner') && <button class={`wide ${planner !== null ? 'on' : ''}${nw('planner')}`} onClick={() => { used('planner'); openPanel('planner', planner === null); }} title="Planner / ratio calculator">📐</button>}
        {gate('stats') && <button class={`wide ${statsOpen ? 'on' : ''}${nw('stats')}`} onClick={() => { used('stats'); openPanel('stats', !statsOpen); }} title="Statistics">📈</button>}
        {gate('overlays') && <span class="popwrap">
          <button class={(ovOpen ? 'on' : '') + nw('overlays')} onClick={() => { used('overlays'); setOvOpen(!ovOpen); setAlertsOpen(false); }} title="Overlays: veins O · pipes H · pollution K · power T">🎛<span class="lbl"> Overlays</span></button>
          {ovOpen && (
            <div class="pop">
              <label><input type="checkbox" checked={view.veins} onChange={() => renderer.toggleVeins()} /> Veins (O)</label>
              <label><input type="checkbox" checked={!!view.pipes} onChange={() => renderer.togglePipes()} /> Pipes + cables (H)</label>
              <label><input type="checkbox" checked={!!view.poll} onChange={() => renderer.togglePoll()} /> Pollution (K)</label>
              <label><input type="checkbox" checked={!!view.power} onChange={() => renderer.togglePower()} /> Power load (T)</label>
            </div>
          )}
        </span>}
        {(gate('alerts') || allAlerts.length > 0) && <span class="popwrap">
          <button class={alertsOpen ? 'on' : allAlerts.length ? 'alert' : ''} onClick={() => { setAlertsOpen(!alertsOpen); setOvOpen(false); }} title="Alerts">⚠{allAlerts.length > 0 && <span class="badge">{allAlerts.length}</span>}</button>
          {alertsOpen && (
            <div class="pop alerts">
              {allAlerts.map((a) => (
                <button key={a.key + a.st} class={a.boom ? 'err' : ''} onClick={() => goAlert(a)} title="Fly there">{a.boom ? '💥' : '⚠'} {a.msg}</button>
              ))}
              {!allAlerts.length && <div class="dim">No alerts — machines that get stuck (no fuel, no water, no steam…) show up here.</div>}
            </div>
          )}
        </span>}
        <button onClick={() => { setMenu(!menu); setBook(false); setJournal(false); setQbook(false); }} title="Esc">☰</button>
      </div>
      {menu && (
        <div class="panel">
          <div class="menuonly">
            <h3>Tools</h3>
            <div class="row">
              <button onClick={() => { setMenu(false); setJournal(true); }}>◎ Veins</button>
              <button onClick={() => { setMenu(false); openPanel('planner', true); }}>📐 Planner</button>
              <button onClick={() => { setMenu(false); openPanel('stats', true); }}>📈 Stats</button>
            </div>
          </div>
          <h3>Save</h3>
          <div class="row">
            <button class="primary" onClick={() => game.saveManual()}>Save now</button>
            <button onClick={() => game.exportSave()}>Export</button>
            <button onClick={pick}>Import</button>
          </div>
          <h3>Saves & backups</h3>
          <ul class="saves">
            {saves.map((s) => (
              <li key={s.key}>
                <span>
                  {s.kind === 'manual' ? 'Manual' : 'Auto'} · {new Date(s.savedAt).toLocaleString()}
                  <br />
                  <span class="dim">{duration(s.tick)} played · {bytes(s.size)}</span>
                </span>
                <button onClick={() => game.loadKey(s.key)}>Load</button>
              </li>
            ))}
            {!saves.length && <li class="dim">No saves yet</li>}
          </ul>
          <h3>World</h3>
          <div class="row">
            <button onClick={() => confirm('Start a new world? Current world is backed up first.') && game.newGame()}>New world</button>
          </div>
          <h3>Interface</h3>
          <div class="row">
            <label><input type="checkbox" checked={allUi} onChange={() => { setAllUi(!allUi); ls.set('ui:all', allUi ? null : '1'); }} /> Show every button (else they appear as quests need them)</label>
          </div>
          <h3>Debug</h3>
          <div class="row">
            <label><input type="checkbox" checked={view.xray} onChange={() => renderer.toggleXray()} /> X-ray ores (dev)</label>
            <button onClick={() => game.sim.cmd({ k: 'devkit' })}>Dev kit: structures + materials</button>
            <button onClick={() => game.sim.cmd({ k: 'devpoll', x: Math.floor(view.x), y: Math.floor(view.y) })}>Dev: pollute here</button>
          </div>
          <h3>Content</h3>
          <div class="dim">{reg.items.length} items · {reg.fluids.length} fluids · {reg.recipes.length} recipes</div>
        </div>
      )}
      {iso && !menu && (
        <div class="modebar">
          {ACTS.filter(([a]) => gate(a)).map(([a, icon, lbl, name]) => (
            <button key={a} class={(act === a ? 'on' : '') + nw(a)} onClick={() => { used(a); pickAct(a); }} title={name}>{icon}<span class="ml">{lbl}</span></button>
          ))}
        </div>
      )}
      {iso && !menu && !book && !bag && !qbook && act === 'mine' && (
        <div class="buildbar">
          <button class={mineTool === 'dig' ? 'on' : ''} onClick={() => { setMineTool('dig'); setDigAnchor(null); }} title="Dig (tap or hold to mine; picks up ore samples)">⛏ <span class="lbl">dig</span></button>
          <button class={mineTool === 'area' ? 'on' : ''} onClick={() => { setMineTool('area'); setDigAnchor(null); }} title={`Area dig: tap two corners (up to ${AREA_MAX}×${AREA_MAX}); dug layer by layer at hand speed`}>⬚ <span class="lbl">area</span></button>
          <button class={mineTool === 'gather' ? 'on' : ''} onClick={() => { setMineTool('gather'); setDigAnchor(null); }} title={`Area gather: tap two corners (up to ${AREA_MAX}×${AREA_MAX}); fells trees (axe) or snaps twigs, taps rubber trees, picks plants and samples — the ground is left alone`}>🌿 <span class="lbl">gather</span></button>
          {mineTool === 'area' && <>
            <button onClick={() => setDigDepth((d) => Math.max(1, d - 1))} disabled={digDepth <= 1} title="Fewer layers">−</button>
            <span title="Layers deep">{digDepth}↓</span>
            <button onClick={() => setDigDepth((d) => Math.min(DEPTH_MAX, d + 1))} disabled={digDepth >= DEPTH_MAX} title="More layers">+</button>
          </>}
          <button class={mineTool === 'prospect' ? 'on' : ''} disabled={!inv.tools.some((t) => t?.id.startsWith('tool:prospector') || t?.id.startsWith('tool:scanner'))}
            onClick={() => { setMineTool('prospect'); setDigAnchor(null); }} title="Prospect (P) — needs a prospector's hammer or a handheld scanner">🔍 <span class="lbl">prospect</span></button>
          <span class="dim">{mineTool === 'prospect' ? (inv.tools.some((t) => t?.id.startsWith('tool:scanner')) ? 'Tap to scan veins within 32 tiles, to layer 16 (4 kJ; else the hammer)' : 'Tap to survey veins within 24 tiles, to layer 8') : mineTool === 'area' || mineTool === 'gather' ? (stats.dj ? 'An area job is running — tap it by the hotbar to cancel' : digAnchor ? 'Tap the opposite corner' : 'Tap the first corner') : '⛏ Mining — tap or hold: trees give sticks, ground gives dirt and flint, coloured pebbles are ore samples'}</span>
        </div>
      )}
      {iso && !menu && !book && !bag && !qbook && act === 'view' && !machKey && !conKey && (
        <div class="buildbar"><span>👁 <b>View</b></span><span class="dim">Tap a machine, pipe or planter to open it · ⛏ Mine to dig and gather</span></div>
      )}
      {iso && !menu && !book && !bag && !qbook && act === 'blueprint' && (
        <BlueprintBar bps={game.sim.bps} tool={bpTool} onTool={(t) => { setBpTool(t); setBpAnchor(null); }} anchor={!!bpAnchor} inv={inv.inv} rot={rot}
          onRot={() => setRot((r) => (r + 1) % 4)} onDel={(i) => { game.sim.cmd({ k: 'bpdel', i }); setBpTool('copy'); }} />
      )}
      {planner !== null && !menu && !book && !qbook && <Planner key={planner} start={planner || null} onCmd={(c) => game.sim.cmd(c)} onClose={() => setPlanner(null)} />}
      {statsOpen && !menu && !book && !qbook && <Stats sim={game.sim} onClose={() => setStatsOpen(false)} />}
      {journal && renderer.world && (
        <Veins gen={renderer.world} list={renderer.veinList} at={view} overlay={view.veins} onOverlay={() => renderer.toggleVeins()}
          onFly={(x, y) => { renderer.flyTo(x, y); setJournal(false); }} onClose={() => setJournal(false)} />
      )}
      {iso && !menu && !book && !bag && !qbook && (act === 'build' || act === 'base' || act === 'demolish') && (
        <BuildBar act={act} inv={inv.inv} buildId={buildId} onBuildId={setBuildId} rot={rot} onRot={() => setRot((r) => (r + 1) % 4)}
          baseKind={baseKind} onBaseKind={setBaseKind} ch={ch} onCh={setCh} onBook={() => { setLook(null); setBook(true); setBag(false); }} />
      )}
      {machKey && !book && !menu && !journal && !qbook && renderer.entities[machKey] && (
        <Machine ent={renderer.entities[machKey]} view={machView?.key === machKey ? machView : null} inv={inv} poll={pollAt(stats.pl, machKey)}
          onCmd={(c) => game.sim.cmd(c)} onLook={openLook} onClose={() => openMach(null)} />
      )}
      {conKey && !machKey && !book && !menu && !journal && !qbook && renderer.entities[conKey] && act === 'view' && (
        <Conduit k={conKey} ent={renderer.entities[conKey]} onCmd={(c) => game.sim.cmd(c)} onClose={() => setConKey(null)} />
      )}
      {iso && gate('zbar') && !menu && !book && !journal && !qbook && planner === null && !statsOpen && !(machKey && renderer.entities[machKey]) && !(conKey && act === 'view' && renderer.entities[conKey]) && (
        <div class="zbar">
          <span class="zlabel">{levelName(view.level)}</span>
          <button onClick={() => renderer.setLevel(view.level + 1)} title="] / PgUp">▲</button>
          <input type="range" min={LEVEL_MIN} max={LEVEL_MAX} step={1} value={view.level}
            onInput={(e) => renderer.setLevel(Number((e.target as HTMLInputElement).value))} />
          <button onClick={() => renderer.setLevel(view.level - 1)} title="[ / PgDn">▼</button>
          <button onClick={() => renderer.setLevel(0)} title="Surface">⌂</button>
        </div>
      )}
      <Inventory inv={inv.inv} tools={inv.tools} open={bag} sel={sel} onSel={setSel}
        onMove={(a, b) => game.sim.cmd({ k: 'move', a, b })} onTrash={(a) => game.sim.cmd({ k: 'trash', a })} onOpen={(id) => game.sim.cmd({ k: 'open', id })}
        onToggle={() => { setBag(!bag); setBook(false); setSel(null); }} onLook={openLook}
        recipesOpen={book} onRecipes={() => { setBook(!book); setBag(false); setMenu(false); }}
        showBag={gate('bag')} showBook={gate('book')} bump={bump} fresh={(g) => fresh.has(g)} onUsed={(g) => used(g)}
        cq={stats.cq ?? []} onCancel={(i) => game.sim.cmd({ k: 'cqcancel', i })} dj={stats.dj} onDigCancel={() => game.sim.cmd({ k: 'digcancel' })} />
      {qbook && !menu && (
        <Quests key={qStart ?? ''} start={qStart} tracked={tr?.quest.id ?? null} onTrack={pin} quests={stats.q ?? {}} flags={stats.fl ?? {}} inv={inv} ents={renderer.entities} onClaim={(id) => game.sim.cmd({ k: 'qclaim', id })}
          onLook={(l) => { setQbook(false); openLook(l); }} onClose={() => setQbook(false)} />
      )}
      {book && <Recipes inv={inv} look={look} onLook={setLook} onPlan={(id) => openPanel('planner', true, id)} onCraft={(recipe, n) => game.sim.cmd({ k: 'cqueue', recipe, n })} onClose={() => setBook(false)} onFlag={flag} />}
      {showTracker && (
        <Tracker q={qs} flags={stats.fl ?? {}} inv={inv} built={built} pinned={pinned} onPin={pin} onClaim={(id) => game.sim.cmd({ k: 'qclaim', id })}
          onOpen={(id) => { setQStart(id); setQbook(true); setMenu(false); }} min={tmin} onMin={() => { setTmin(!tmin); ls.set('track:min', tmin ? null : '1'); }} noTarget={!!nt?.at && view.level === 0 && !target} />
      )}
      {floats.map((f) => <div key={f.id} class="floater" style={{ left: `${f.x}px`, top: `${f.y}px` }}>{f.text}</div>)}
      <div class="feed">
        {dig && <div class="dig">⛏ {dig}</div>}
        {feed.map((f) => <div key={f.id} class={f.err ? 'err' : ''}>{f.text}</div>)}
      </div>
      {hover && <div class="hover">{hover}</div>}
      {toast && <div class={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
    </>
  );
}
