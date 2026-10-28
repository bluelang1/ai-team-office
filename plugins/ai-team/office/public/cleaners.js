// AI Team Office — 청소 이모: after a /clear the reducer raises s.cleaning[proj] = {since, until, n, seed, marks}; this
// module plays it on that floor. 1–3 cleaners come out of the lift, each takes its own 2–3 spots (sweep the aisle, dust
// shelves and monitors, empty a wastebasket, tidy the 탕비실, wipe the glass) and walks back into the lift — ~30–45 s.
// A second /clear while they work only adds time (marks), never people. They are not agents: no name tag, no card,
// not counted, not clickable. Lines are a fixed list shown with textContent.
//
// Pure parts (SPOTS, planCleaning, cleanerAt, Chatter, LINES) are exported for tests. The whole visit is a function of
// the entry and the clock, so switching floors mid-clean shows the cleaners exactly where they are now.

import { route, chainOf, ELEVATOR_SPOT, BASKETS, ROOMS, W, paintBasket } from './world.js';
import { paint } from './sprites.js';

export const SCENES = ['broom', 'duster', 'trash', 'pantry', 'window'];
export const SPEED = 0.09;                 // world px per ms (a calm walk; office workers do 0.16)
export const ENTER_GAP = 1400;             // the next cleaner steps out of the lift this much later
export const DWELL = [6000, 9000];         // time at one spot
export const MIN_SPOTS = 2, MAX_SPOTS = 3;  // spots per visit; the first two happen even if they run a little past `until`
export const TALK_MS = 3000;
export const EMPTY_MS = 600000;            // an emptied basket stays empty for 10 min

// ---------- spots (world coords) ----------
// room + kind drive the aisle routing (world.js chainOf: on the open floor `standback` uses the top aisle, others the
// bottom one; in rooms everybody goes through the door). face: which way the cleaner looks while working.
const S = (id, scene, room, x, y, kind, face, extra = {}) => ({ id, scene, room, x, y, kind, face, ...extra });
const trashSpot = (i, x, y, flip) => S(`t-${BASKETS[i].room}-${i}`, 'trash', BASKETS[i].room, x, y, 'stand', 'front', { basket: i, flip });
export const SPOTS = [
  // broom: open floor, swept left and right
  S('b-aisle1', 'broom', 'floor', 100, 232, 'stand', 'front'), S('b-aisle2', 'broom', 'floor', 172, 232, 'stand', 'front'),
  S('b-aisle3', 'broom', 'floor', 318, 232, 'stand', 'front'), S('b-top1', 'broom', 'floor', 120, 155, 'standback', 'front'),
  S('b-top2', 'broom', 'floor', 292, 155, 'standback', 'front'), S('b-lib', 'broom', 'library', 61, 110, 'stand', 'front'),
  S('b-meet', 'broom', 'meeting', 140, 334, 'stand', 'front'), S('b-bench', 'broom', 'bench', 236, 293, 'stand', 'front'),
  S('b-server', 'broom', 'server', 40, 334, 'stand', 'front'), S('b-ext', 'broom', 'external', 340, 96, 'stand', 'front'),
  // duster: shelves, monitors, racks (seen from behind)
  S('d-shelf1', 'duster', 'library', 66, 82, 'standback', 'back'), S('d-shelf2', 'duster', 'library', 88, 82, 'standback', 'back'),
  S('d-desk6', 'duster', 'floor', 72, 214, 'stand', 'back'), S('d-desk4', 'duster', 'floor', 162, 214, 'stand', 'back'),
  S('d-single', 'duster', 'floor', 273, 216, 'stand', 'back'), S('d-bench', 'duster', 'bench', 243, 286, 'stand', 'back'),
  S('d-review', 'duster', 'review', 250, 102, 'stand', 'back'), S('d-rack', 'duster', 'server', 47, 318, 'stand', 'back'),
  // window: the phone booth, the glass by the 외근 counter, the meeting room's glass wall
  S('w-booth', 'window', 'external', 390, 104, 'stand', 'back'), S('w-nook', 'window', 'external', 373, 70, 'stand', 'back'),
  S('w-meet', 'window', 'meeting', 121, 268, 'stand', 'back'),
  // 탕비실: coffee machine, sink, microwave
  S('p-coffee', 'pantry', 'pantry', 144, 86, 'standback', 'back'), S('p-sink', 'pantry', 'pantry', 184, 84, 'stand', 'back'),
  S('p-micro', 'pantry', 'pantry', 166, 82, 'stand', 'back'),
  // trash: beside each wastebasket (world.js BASKETS); flip = the basket is on her left
  trashSpot(0, 26, 84, true), trashSpot(1, 196, 112, true), trashSpot(2, 283, 112, false), trashSpot(3, 322, 99, true),
  trashSpot(4, 32, 203, true), trashSpot(5, 203, 217, true), trashSpot(6, 179, 275, false), trashSpot(7, 215, 299, true),
];

export const LINES = {
  common: ['오늘 청소하기 힘드네…', '사무실 좀 깨끗이 쓰지~', { text: '아이고 허리야', pose: 'talk' }, '다들 일은 열심히 하네', '커피 한 잔 하고 싶다', '오늘은 일찍 끝내야지'],
  broom: ['먼지가 왜 이렇게 많아', '발 좀 들어 봐요~', '이게 다 코드 부스러기야?'],
  duster: ['모니터 위에 먼지 봐라', '키보드는 언제 닦은 거야'],
  trash: ['휴지통이 꽉 찼네', '커피 컵은 분리수거 좀 하지', '또 버그 잔뜩 버렸구먼'],
  pantry: ['컵을 또 그냥 두고 갔네', '누가 라면 국물 버렸어?', '믹스커피가 벌써 다 떨어졌네'],
  window: ['창문이 뿌옇네', '날씨는 좋구먼', '반짝반짝해야지'],
  leaving: ['다 했다, 가자~', '다음 층 가야지'],
};
/** A line is a string, or { text, pose } when she acts it out (pose 'talk' = hand on the lower back, front scenes only). */
export const lineText = l => (typeof l === 'string' ? l : l.text);
const linePose = l => (typeof l === 'string' ? null : l.pose || null);
const TOOL = { broom: 'broom', duster: 'duster', window: 'spray', pantry: 'spray', trash: 'bag' };

// ---------- plan (pure) ----------
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const LIFT = { room: 'elevator', x: ELEVATOR_SPOT.x, y: ELEVATOR_SPOT.y, kind: 'stand' };
/** Polyline from a spot (or the lift) to another, through the aisles and doors (world.js route). */
export function pathOf(from, to) {
  return [{ x: from.x, y: from.y }, ...route(from, chainOf(from.room, from), to.room, to)];
}
const lenOf = pts => { let d = 0; for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return d; };
const walkMs = pts => Math.max(400, Math.round(lenOf(pts) / SPEED));

/** Deal each cleaner an ordered list of spots: no spot twice on the floor, no scene twice in a row for one cleaner. */
function deal(n, spots, r) {
  const free = spots.slice(), seqs = Array.from({ length: n }, () => []);
  for (let round = 0; round < 8; round++) {
    const taken = new Set();                     // roughly the same moment: two cleaners rarely share a scene (and a room)
    for (const seq of seqs) {
      const prev = seq.at(-1)?.scene;
      let scenes = SCENES.filter(sc => sc !== prev && free.some(s => s.scene === sc));
      if (scenes.some(sc => !taken.has(sc))) scenes = scenes.filter(sc => !taken.has(sc));
      if (!scenes.length) continue;
      const sc = scenes[Math.floor(r() * scenes.length) % scenes.length];
      const cand = free.filter(s => s.scene === sc), pick = cand[Math.floor(r() * cand.length) % cand.length];
      free.splice(free.indexOf(pick), 1); seq.push(pick); taken.add(sc);
    }
  }
  return seqs;
}

/** The whole visit for one cleaning entry: { n, until, cleaners: [{ i, look, legs: [{kind: walk|scene, t0, t1, pts|spot, enter?, exit?}] }] }.
 *  Each cleaner goes to the next spot only while it still fits (walk + dwell + walk back to the lift) before the
 *  `until` known at that moment (marks: [[at, until]]), so a later /clear only changes what happens after it. */
export function planCleaning(entry, spots = SPOTS) {
  const r = rng(entry.seed ^ 0x9e3779b9), n = Math.max(1, Math.min(3, entry.n | 0 || 1));
  const marks = (Array.isArray(entry.marks) && entry.marks.length ? entry.marks : [[entry.since, entry.until]]).slice().sort((a, b) => a[0] - b[0]);
  const untilAt = t => { let u = marks[0][1]; for (const [at, un] of marks) if (at <= t) u = Math.max(u, un); return u; };
  const capAt = t => MAX_SPOTS + 2 * (marks.filter(([at]) => at <= t).length - 1);     // each extra /clear: up to 2 more spots
  const seqs = deal(n, spots, r), look0 = (entry.seed >>> 3) % 3;
  const cleaners = seqs.map((seq, i) => {
    const dwell = seq.map(() => DWELL[0] + Math.floor(r() * (DWELL[1] - DWELL[0])));
    const legs = [];
    let t = entry.since + 600 + i * ENTER_GAP, pos = LIFT, j = 0, inside = false;
    for (let guard = 0; guard < 64; guard++) {
      const s = seq[j], td = t;
      if (s) {
        const go = pathOf(pos, s), w = walkMs(go), back = walkMs(pathOf(s, LIFT));
        if (j < MIN_SPOTS || (j < capAt(t) && t + w + dwell[j] + back <= untilAt(t) - i * 300)) {
          legs.push({ kind: 'walk', t0: t, t1: t + w, pts: go, enter: !inside }); t += w;
          legs.push({ kind: 'scene', t0: t, t1: t + dwell[j], spot: s }); t += dwell[j];
          pos = s; inside = true; j++;
          continue;
        }
      }
      if (inside) { const back = pathOf(pos, LIFT), b = walkMs(back); legs.push({ kind: 'walk', t0: t, t1: t + b, pts: back, exit: true }); t += b; pos = LIFT; inside = false; }
      const later = marks.find(([at]) => at > td);                                // a later /clear calls her back in
      if (!later || !seq[j]) break;
      t = Math.max(t, later[0]) + 800;
    }
    return { i, look: `cleaner${((look0 + i) % 3) + 1}`, legs };
  });
  return { n, until: Math.max(...cleaners.map(c => c.legs.at(-1)?.t1 ?? 0)), cleaners };
}

/** Where cleaner `c` is at time t (pure). null = not on the floor (not in yet, between visits, or gone).
 *  { x, y, walking, left, scene (spot scene | 'leaving' | null), spot, mt, dur, carry, enter, exit } */
export function cleanerAt(c, t, { still = false } = {}) {
  const k = c.legs.findIndex(l => t >= l.t0 && t < l.t1);
  if (k < 0) return null;
  const leg = c.legs[k];
  if (leg.kind === 'walk') {
    const pts = leg.pts, total = lenOf(pts);
    let want = still ? total : total * Math.min(1, (t - leg.t0) / (leg.t1 - leg.t0)), x = pts[0].x, y = pts[0].y, left = false;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], d = Math.hypot(b.x - a.x, b.y - a.y);
      if (Math.abs(b.x - a.x) > 0.5) left = b.x < a.x;
      if (want <= d) { const f = d ? want / d : 1; x = a.x + (b.x - a.x) * f; y = a.y + (b.y - a.y) * f; want = 0; break; }
      want -= d; x = b.x; y = b.y;
    }
    let did = false;
    for (let i = 0; i < k; i++) if (c.legs[i].spot?.scene === 'trash') { did = true; break; }
    const next = c.legs[k + 1]?.spot;
    const carry = leg.exit ? (did ? 'bag' : TOOL[c.legs[k - 1]?.spot?.scene] || null) : TOOL[next?.scene] || null;
    return { x, y, walking: !still, left, scene: leg.exit ? 'leaving' : null, spot: null, mt: t - leg.t0, dur: leg.t1 - leg.t0, carry, enter: !!leg.enter, exit: !!leg.exit };
  }
  const s = leg.spot, mt = t - leg.t0;
  let x = s.x, left = !!s.flip;
  if (s.scene === 'broom' && !still) { const ph = (mt / 900) * Math.PI; x += Math.sin(ph) * 4; left = Math.cos(ph) < 0; }
  return { x, y: s.y, walking: false, left, scene: s.scene, spot: s, mt, dur: leg.t1 - leg.t0, carry: null, enter: false, exit: false };
}

// ---------- speech (pure, rng injected) ----------
/** Each cleaner gets a roll every 8–12 s with her own 30–40 % chance; only one talks at a time, for TALK_MS; the line
 *  matches her scene 70 % of the time (always when leaving), never the line just said by anyone or by her last time.
 *  `quiet` cleaners (a worker's bubble is next to her) keep their schedule but do not start talking.
 *  rolls/talks count the rolls that could have started a line (nobody talking, not quiet) and the lines started. */
export class Chatter {
  constructor({ rng: rnd = Math.random } = {}) {
    this.rng = rnd; this.next = new Map(); this.chance = new Map(); this.scene = new Map(); this.last = new Map(); this.recent = []; this.talk = null;
    this.rolls = 0; this.talks = 0;
  }
  between(a, b) { return a + this.rng() * (b - a); }
  /** who: [{ id, scene, quiet? }] on the floor now. Returns { id, text, pose, since, until } of the one talking, or null. */
  step(now, who) {
    if (this.talk && (now >= this.talk.until || !who.some(w => w.id === this.talk.id))) this.talk = null;
    for (const w of who) {
      if (!this.next.has(w.id)) { this.next.set(w.id, now + this.between(2000, 12000)); this.chance.set(w.id, this.between(0.3, 0.4)); }
      if (w.scene === 'leaving' && this.scene.get(w.id) !== 'leaving') this.next.set(w.id, now);   // one roll as she heads out
      this.scene.set(w.id, w.scene);
      if (now < this.next.get(w.id)) continue;
      this.next.set(w.id, now + this.between(8000, 12000));
      if (this.talk || w.quiet) continue;
      this.rolls++;
      if (this.rng() >= this.chance.get(w.id)) continue;
      const line = this.pick(w.scene, w.id);
      this.talks++;
      this.talk = { id: w.id, text: lineText(line), pose: linePose(line), since: now, until: now + TALK_MS };
    }
    if (this.next.size > who.length) for (const id of this.next.keys()) if (!who.some(w => w.id === id)) { this.next.delete(id); this.chance.delete(id); this.scene.delete(id); }
    return this.talk;
  }
  pick(scene, id) {
    const own = LINES[scene];
    const pool = own && scene !== 'common' && (scene === 'leaving' || this.rng() < 0.7) ? own : LINES.common;
    let ok = pool.filter(l => lineText(l) !== this.recent[0] && lineText(l) !== this.last.get(id) && !this.recent.includes(lineText(l)));
    if (!ok.length) ok = pool.filter(l => lineText(l) !== this.recent[0]);
    if (!ok.length) ok = pool;
    const line = ok[Math.floor(this.rng() * ok.length) % ok.length], text = lineText(line);
    this.recent.unshift(text); if (this.recent.length > 3) this.recent.length = 3;
    this.last.set(id, text);
    return line;
  }
  reset() { this.next.clear(); this.chance.clear(); this.scene.clear(); this.talk = null; }
}

/** Baskets a visit empties: [{ basket, at }] (halfway through each trash scene). Pure. */
export function emptiedBy(plan) {
  const out = [];
  for (const c of plan.cleaners) for (const l of c.legs) if (l.kind === 'scene' && l.spot.scene === 'trash') out.push({ basket: l.spot.basket, at: l.t0 + (l.t1 - l.t0) / 2 });
  return out;
}

// ---------- DOM + fx ----------
const POSE = { broom: ['sweep', '', 170, 4], duster: ['dust', 'standback', 260, 2], window: ['wipe', 'standback', 200, 4], trash: ['bag', '', 520, 2], pantry: ['tidy', 'standback', 420, 2] };
const inCeo = (x, y) => { const c = ROOMS.ceo; return x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h; };

export class Cleaners {
  /** host: the #sprites layer (z-order with the office people by feet y). reduced(): prefers-reduced-motion.
   *  busyNear(x, y): is a worker's speech bubble showing near this world point? (her bubble then waits) */
  constructor({ host, reduced = () => false, busyNear = () => false, rng: rnd = Math.random }) {
    this.host = host; this.reduced = reduced; this.busyNear = busyNear; this.chat = new Chatter({ rng: rnd });
    this.els = new Map(); this.key = null; this.entry = undefined; this.planKey = ''; this.plan = null; this.plans = new Map();
    this.trash = [];                 // [{ basket, at }] of this floor's visits (current + past), rebuilt when the entry changes
    this.emptied = [];               // basket indices empty right now on this floor (reused array)
    this.emptyMask = 0; this.states = []; this.who = []; this.lift = false; this.fxDirty = false;
  }
  clear() { for (const el of this.els.values()) el.remove(); this.els.clear(); this.chat.reset(); this.states.length = 0; }
  planOf(v) {
    // marks are append-only (reducer), so their count and the last until identify the plan without serialising them
    const m = v.marks || [], k = `${v.since}|${v.seed}|${v.n}|${m.length}|${m.length ? m[m.length - 1][1] : v.until}`;
    let p = this.plans.get(k);
    if (!p) { p = planCleaning(v); this.plans.set(k, p); }
    return [k, p];
  }
  /** entry: the reducer's s.cleaning row for the shown floor (or null); key: that floor; S: world scale; now: Date.now().
   *  Returns true only while someone walks or sweeps (smooth motion); other scenes step their frames on the
   *  frame loop's 120 ms timer. */
  update(entry, key, S, now) {
    const still = this.reduced();
    if (key !== this.key) { this.clear(); this.key = key; this.entry = undefined; this.fxDirty = true; }
    if (entry !== this.entry) {                                    // new reducer state: re-key the plans (not every frame)
      this.entry = entry;
      const keep = new Map();
      this.trash = [];
      for (const v of entry ? [...(entry.past || []), entry] : []) {
        const [k, p] = this.planOf(v);
        keep.set(k, p);
        for (const e of emptiedBy(p)) this.trash.push(e);
        if (v === entry) { this.planKey = k; this.plan = p; }
      }
      if (!entry) { this.planKey = ''; this.plan = null; }
      this.plans = keep;
    }
    // baskets emptied halfway through a trash scene stay empty EMPTY_MS (derived from the plans, so also on floors nobody watched)
    let mask = 0;
    this.emptied.length = 0;
    for (const e of this.trash) if (now >= e.at && now < e.at + EMPTY_MS && !(mask & (1 << e.basket))) { mask |= 1 << e.basket; this.emptied.push(e.basket); }
    if (mask !== this.emptyMask) { this.emptyMask = mask; this.fxDirty = true; }

    const states = this.states, who = this.who;
    states.length = 0; who.length = 0;
    if (this.plan) for (const c of this.plan.cleaners) {
      const st = cleanerAt(c, now, { still });
      states.push({ c, st });
      if (st) who.push({ id: c.i, scene: st.scene, quiet: this.busyNear(st.x, st.y) });
    }
    const talk = this.chat.step(now, who);
    let lift = false, moving = false;
    for (let n = 0; n < states.length; n++) {
      const { c, st } = states[n];
      let el = this.els.get(c.i);
      if (!st) { if (el) { el.remove(); this.els.delete(c.i); } continue; }
      if (!el) {
        el = document.createElement('div');
        el.className = 'cleaner'; el.setAttribute('aria-hidden', 'true');
        el.innerHTML = '<div class="above"><div class="bubble"></div></div><canvas width="24" height="32"></canvas>';
        el._cv = el.querySelector('canvas'); el._bubble = el.querySelector('.bubble');
        this.host.append(el); this.els.set(c.i, el);
      }
      if ((st.enter && st.mt < 1500) || (st.exit && st.dur - st.mt < 1500)) lift = true;
      if (!still && (st.walking || st.scene === 'broom')) moving = true;
      const mine = talk && talk.id === c.i && !who.find(w => w.id === c.i).quiet;    // a worker started talking next to her: hold it
      const text = mine ? talk.text : '';
      if (el._bubble.textContent !== text) el._bubble.textContent = text;
      // sprite frame
      let pose, seat = '', frame = 0, prop = null;
      if (st.walking || st.scene === 'leaving' || !st.scene) { pose = still ? 'stand' : 'walk'; frame = still ? 0 : Math.floor(now / 150) % 4; prop = st.carry; }
      else {
        const P = POSE[st.scene];
        pose = P[0]; seat = P[1]; frame = still ? 0 : Math.floor(now / P[2]) % P[3];
        if (mine && talk.pose && !seat) { pose = talk.pose; frame = 0; }
      }
      paint(el._cv, { look: c.look, model: null, anim: still ? 0 : 1, pose, seat, frame, prop });
      let cls = 'cleaner';
      if (st.left && !seat) cls += ' face-left';
      if (st.x < 34) cls += ' edge-l'; else if (st.x > W - 34) cls += ' edge-r';
      if (seat) cls += ' back';
      if (el._cls !== cls) { el._cls = cls; el.className = cls; }
      const tf = `translate3d(${Math.round((st.x - 12) * S)}px, ${Math.round((st.y - 32) * S)}px, 0)`;
      if (el._tf !== tf) { el._tf = tf; el.style.transform = tf; }
      const z = String(Math.round(st.y));
      if (el._z !== z) { el._z = z; el.style.zIndex = z; }
    }
    if (this.els.size > who.length) for (const [i, el] of this.els) if (!who.some(w => w.id === i)) { el.remove(); this.els.delete(i); }
    this.lift = lift;
    return moving;
  }
  /** Is anyone cleaning this floor right now (for the tower marker)? (the entry itself stays 10 min longer for the baskets) */
  static active(entry, now) { return !!entry && now < entry.until; }
  /** Particles + emptied baskets on the fx canvas (world coords), after world.js drawFx cleared it. */
  drawFx(canvas, now, dark) {
    for (const i of this.emptied) { const b = BASKETS[i]; if (b) paintBasket(canvas, b, dark); }
    if (this.reduced()) return;
    const c = canvas.getContext('2d');
    for (const { st } of this.states) {
      if (!st || st.walking || inCeo(st.x, st.y)) continue;
      const x = Math.round(st.x), y = Math.round(st.y);
      if (st.scene === 'broom') {                                  // dust puffs rising from the bristles
        const bx = st.left ? x + 8 : x - 8;
        for (let k = 0; k < 4; k++) {
          const p = ((now / 760) + k / 4) % 1;
          c.globalAlpha = 0.85 * (1 - p);
          c.fillStyle = dark ? '#a39880' : '#cbbd9f';
          c.fillRect(Math.round(bx + (k - 1.5) * 3 + (st.left ? -p * 2 : p * 2)), Math.round(y - 1 - p * 6), k % 2 ? 1 : 2, 1);
        }
      } else if (st.scene === 'window') {                          // twinkles on the glass beside the rag
        const on = Math.floor(now / 320) % 2;
        for (const [sx, sy, big] of on ? [[x + 11, y - 30, 1], [x - 9, y - 24, 0]] : [[x + 10, y - 22, 0], [x - 8, y - 31, 1]]) {
          c.globalAlpha = 0.95; c.fillStyle = '#ffffff';
          c.fillRect(sx, sy, 1, 1); c.fillRect(sx - 1, sy, 3, 1); c.fillRect(sx, sy - 1, 1, 3);
          if (big) { c.globalAlpha = 0.6; c.fillStyle = '#fff3b0'; c.fillRect(sx - 2, sy, 1, 1); c.fillRect(sx + 2, sy, 1, 1); c.fillRect(sx, sy - 2, 1, 1); c.fillRect(sx, sy + 2, 1, 1); }
        }
      } else if (st.scene === 'duster') {                          // a few motes drifting down from the feathers
        for (let k = 0; k < 3; k++) {
          const p = ((now / 1100) + k / 3) % 1;
          c.globalAlpha = 0.7 * (1 - p); c.fillStyle = dark ? '#b8b0a0' : '#9c9282';
          c.fillRect(Math.round(x + 4 + k * 2 - p), Math.round(y - 30 + p * 10), 1, 1);
        }
      }
    }
    c.globalAlpha = 1;
  }
}
