// 청소 이모 after /clear: hook fields, the reducer's cleaning signal, the visit plan, routes, speech, sprites.
import './home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initState, reduce, reduceAll, tick, clean, isClear, norm, T } from '../public/reducer.js';
import { SPOTS, SCENES, LINES, planCleaning, cleanerAt, Chatter, pathOf, MIN_SPOTS, MAX_SPOTS, TALK_MS } from '../public/cleaners.js';
import { ROOMS, BASKETS, ELEVATOR_SPOT, AISLE_TOP, AISLE_BOT } from '../public/world.js';
import { drawChar } from '../public/sprites.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, '..', '..', 'hooks', 'office-events.sh');
const pub = f => fs.readFileSync(path.join(here, '..', 'public', f), 'utf8');
const hasJq = spawnSync('jq', ['--version']).status === 0;
const T0 = Date.parse('2026-10-28T10:00:00Z');
const at = ms => new Date(T0 + ms).toISOString();
const ev = (o, ms) => ({ sid: 'S1', proj: 'shop-backend-app', ts: at(ms), ...o });

test('office-events.sh: SessionStart keeps source, SessionEnd keeps reason, nobody else gets them; still silent', { skip: !hasJq && 'jq not installed' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-hook-'));
  try {
    const run = o => { const r = spawnSync('bash', [HOOK], { input: JSON.stringify(o), env: { ...process.env, HOME: home } }); assert.equal(r.status, 0); assert.equal(r.stdout.length, 0); };
    run({ hook_event_name: 'SessionEnd', session_id: 'a', cwd: '/x/p', reason: 'clear' });
    run({ hook_event_name: 'SessionStart', session_id: 'b', cwd: '/x/p', source: 'clear' });
    run({ hook_event_name: 'SessionStart', session_id: 'c', cwd: '/x/p', source: { odd: 1 } });
    run({ hook_event_name: 'Notification', session_id: 'c', cwd: '/x/p', reason: 'clear', source: 'clear', message: 'm' });
    run({ hook_event_name: 'SessionEnd', session_id: 'c', cwd: '/x/p', reason: 'x'.repeat(100) });
    const rows = fs.readFileSync(path.join(home, '.claude', 'logs', 'office-events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows[0].reason, 'clear'); assert.equal('source' in rows[0], false);
    assert.equal(rows[1].source, 'clear'); assert.equal('reason' in rows[1], false);
    assert.equal('source' in rows[2], false, 'a non-string source is dropped');
    assert.equal('source' in rows[3] || 'reason' in rows[3], false, 'only SessionStart/SessionEnd carry them');
    assert.equal(rows[4].reason.length, 41, 'bounded (40 + …)');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('reducer: one /clear (SessionEnd reason + SessionStart source) = one cleaning signal for that project', () => {
  assert.equal(isClear({ ev: 'SessionEnd', reason: 'clear' }), true);
  assert.equal(isClear({ ev: 'SessionStart', source: 'clear' }), true);
  assert.equal(isClear({ ev: 'SessionStart', source: 'startup' }), false);
  assert.equal(isClear({ ev: 'SessionEnd', reason: 'logout' }), false);
  assert.equal(norm(ev({ ev: 'SessionStart', source: { x: 1 } }, 0)).source, undefined, 'non-string source dropped');
  const s0 = initState();
  const s = reduceAll(s0, [ev({ ev: 'SessionEnd', reason: 'clear' }, 0), ev({ ev: 'SessionStart', source: 'clear', sid: 'S2' }, 900)]);
  const c = s.cleaning['shop-backend-app'];
  assert.ok(c, 'cleaning raised');
  assert.equal(Object.keys(s.cleaning).length, 1);
  assert.equal(c.since, T0); assert.ok(c.n >= 1 && c.n <= 3);
  assert.ok(c.until - c.since >= 30000 && c.until - c.since <= 45000, `30–45 s (${c.until - c.since})`);
  assert.deepEqual(c.marks, [[c.since, c.until]], 'the second half of the same /clear is not a second trigger');
  assert.deepEqual(s0.cleaning, {}, 'pure: input untouched');
  assert.equal(reduceAll(initState(), [ev({ ev: 'SessionStart', source: 'startup' }, 0), ev({ ev: 'SessionEnd', reason: 'logout' }, 10)]).cleaning['shop-backend-app'], undefined);
  assert.match(s.ticker[0].text, /\/clear/);
});

test('reducer: /clear again while cleaning extends the time, never the people; later on it starts a new visit', () => {
  let s = reduce(initState(), ev({ ev: 'SessionStart', source: 'clear' }, 0));
  const first = s.cleaning['shop-backend-app'];
  s = reduce(s, ev({ ev: 'SessionEnd', reason: 'clear', sid: 'S2' }, 20000));
  const ext = s.cleaning['shop-backend-app'];
  assert.equal(ext.n, first.n, 'same number of cleaners (max 3)');
  assert.equal(ext.since, first.since);
  assert.ok(ext.until > first.until && ext.until >= T0 + 20000 + 30000, 'more time');
  assert.equal(ext.marks.length, 2); assert.deepEqual(ext.marks[1], [T0 + 20000, ext.until]);
  for (let i = 1; i <= 12; i++) s = reduce(s, ev({ ev: 'SessionStart', source: 'clear', sid: `X${i}` }, 20000 + i * 11000));
  assert.ok(s.cleaning['shop-backend-app'].marks.length <= T.CLEAN_MARKS, 'marks bounded');
  assert.equal(s.cleaning['shop-backend-app'].marks[0][0], T0, 'the first mark stays');
  // finished: tick drops it; a new /clear after that is a fresh visit
  const done = tick(s, s.cleaning['shop-backend-app'].until + T.CLEAN_GRACE_MS + 1);
  assert.equal(done.cleaning['shop-backend-app'], undefined);
});

test('reducer: replaying old logs spawns nobody (old lines and finished visits)', () => {
  // a log from this morning, replayed now
  const s = reduceAll(initState(), [ev({ ev: 'SessionEnd', reason: 'clear' }, 0), ev({ ev: 'SessionStart', source: 'clear' }, 500), ev({ ev: 'Stop' }, 3600000)]);
  assert.ok(s.cleaning['shop-backend-app'], 'recorded in event time');
  assert.deepEqual(tick(s, T0 + 3600000 + 1000).cleaning, {}, 'gone at the first tick with the wall clock');
  // a late line far behind the stream never starts a visit
  const late = reduceAll(initState(), [ev({ ev: 'Stop', sid: 'Z' }, 600000), ev({ ev: 'SessionStart', source: 'clear' }, 0)]);
  assert.equal(late.cleaning['shop-backend-app'], undefined);
  // clean(): the simulator's trigger is pure too
  const a = initState(), b = clean(a, 'web-ui', T0);
  assert.deepEqual(a.cleaning, {}); assert.ok(b.cleaning['web-ui']);
  assert.equal(clean(a, '', T0), a); assert.equal(clean(a, 'x', NaN), a);
});

const entry = (seed, extra = {}) => ({ proj: 'p', since: T0, until: T0 + 30000 + (seed % 15001), n: 1 + (seed % 3), seed, marks: [[T0, T0 + 30000 + (seed % 15001)]], lastAt: T0, ...extra });

test('plan: 1–3 cleaners from the lift, 2–3 distinct spots each, no scene twice in a row, out by the lift near `until`', () => {
  for (let seed = 1; seed < 400; seed += 7) {
    const e = entry(seed * 2654435761 >>> 0), p = planCleaning(e);
    assert.equal(p.cleaners.length, e.n);
    const used = new Set();
    for (const c of p.cleaners) {
      const scenes = c.legs.filter(l => l.kind === 'scene');
      assert.ok(scenes.length >= MIN_SPOTS && scenes.length <= MAX_SPOTS, `2–3 spots (${scenes.length})`);
      for (let i = 1; i < scenes.length; i++) assert.notEqual(scenes[i].spot.scene, scenes[i - 1].spot.scene, 'no scene twice in a row');
      for (const l of scenes) { assert.equal(used.has(l.spot.id), false, 'each spot once per floor'); used.add(l.spot.id); }
      assert.equal(c.legs[0].kind, 'walk'); assert.equal(c.legs[0].enter, true);
      assert.deepEqual(c.legs[0].pts[0], { x: ELEVATOR_SPOT.x, y: ELEVATOR_SPOT.y }, 'enters from the lift');
      const last = c.legs.at(-1);
      assert.equal(last.exit, true); assert.deepEqual(last.pts.at(-1), { x: ELEVATOR_SPOT.x, y: ELEVATOR_SPOT.y }, 'leaves by the lift');
      for (let i = 1; i < c.legs.length; i++) assert.equal(c.legs[i].t0, c.legs[i - 1].t1, 'no gaps inside one visit');
    }
    assert.ok(p.until <= e.until + T.CLEAN_GRACE_MS, 'everyone is out before the reducer drops the signal');
    const looks = new Set(p.cleaners.map(c => c.look)); assert.equal(looks.size, p.cleaners.length, 'different outfits');
  }
});

test('plan: an extension only changes what happens after it (cleaners already out come back from the lift)', () => {
  for (let seed = 3; seed < 200; seed += 11) {
    const e = entry(seed * 40503 >>> 0), base = planCleaning(e);
    const ext = { ...e, until: e.until + 30000, marks: [...e.marks, [T0 + 25000, e.until + 30000]] };
    const more = planCleaning(ext);
    assert.equal(more.cleaners.length, base.cleaners.length, 'no extra people');
    for (const [i, c] of base.cleaners.entries()) {
      const a = c.legs.filter(l => l.t1 <= T0 + 25000), b = more.cleaners[i].legs.slice(0, a.length);
      assert.deepEqual(b.map(l => [l.kind, l.t0, l.t1, l.spot?.id]), a.map(l => [l.kind, l.t0, l.t1, l.spot?.id]), 'past legs unchanged');
      assert.ok(more.cleaners[i].legs.filter(l => l.kind === 'scene').length >= c.legs.filter(l => l.kind === 'scene').length);
    }
    assert.ok(more.until > base.until, 'they stay longer');
  }
});

test('cleanerAt: off the floor before and after, at the lift on entry, at the spot while working', () => {
  const p = planCleaning(entry(12345)), c = p.cleaners[0];
  assert.equal(cleanerAt(c, T0), null, 'not yet');
  const s0 = cleanerAt(c, c.legs[0].t0);
  assert.ok(Math.abs(s0.x - ELEVATOR_SPOT.x) < 1 && Math.abs(s0.y - ELEVATOR_SPOT.y) < 1); assert.equal(s0.walking, true); assert.equal(s0.enter, true);
  const sc = c.legs[1], st = cleanerAt(c, sc.t0 + 100);
  assert.equal(st.scene, sc.spot.scene); assert.equal(st.walking, false); assert.equal(st.y, sc.spot.y);
  assert.equal(cleanerAt(c, sc.t0 + 100, { still: true }).x, sc.spot.x, 'reduced motion: no sweeping sway');
  const out = c.legs.at(-1);
  assert.equal(cleanerAt(c, out.t0 + 10).scene, 'leaving');
  assert.equal(cleanerAt(c, out.t1), null, 'gone into the lift');
  assert.equal(cleanerAt(c, out.t0 + 10, { still: true }).walking, false, 'reduced motion: no walk cycle');
});

/** Room rect containing a point (top/bottom rows only; the open floor and the lift return 'floor'). */
function roomAt(x, y) {
  for (const [k, r] of Object.entries(ROOMS)) {
    if (k === 'floor' || k === 'elevator') continue;
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h && (y < 120 || y > 240)) return k;
  }
  return y >= 120 && y <= 240 ? 'floor' : null;
}
test('routes: every walk stays on the floor plan and changes rooms only through a door', () => {
  const LIFT = { room: 'elevator', x: ELEVATOR_SPOT.x, y: ELEVATOR_SPOT.y, kind: 'stand' };
  const all = [LIFT, ...SPOTS];
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    const pts = pathOf(a, b);
    assert.deepEqual(pts.at(-1), { x: b.x, y: b.y });
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      assert.ok(p.x === q.x || p.y === q.y, `${a.id || 'lift'}→${b.id || 'lift'}: axis-aligned legs`);
      const n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y));
      let prev = roomAt(p.x, p.y);
      for (let k = 1; k <= n; k++) {
        const x = p.x + ((q.x - p.x) * k) / n, y = p.y + ((q.y - p.y) * k) / n, cur = roomAt(x, y);
        assert.ok(cur, `${a.id || 'lift'}→${b.id || 'lift'} leaves the building at ${x},${y}`);
        assert.notEqual(cur, 'ceo', 'never through the 대표실');
        if (cur !== prev) {
          const room = cur === 'floor' ? prev : cur;
          assert.ok(prev === 'floor' || cur === 'floor', `${a.id || 'lift'}→${b.id || 'lift'}: ${prev}→${cur} straight through a wall`);
          assert.ok(Math.abs(x - ROOMS[room].door.x) < 0.5, `${a.id || 'lift'}→${b.id || 'lift'}: into ${room} only through its door (x=${x})`);
        }
        prev = cur;
      }
    }
  }
});

test('spots: every scene has places, none in the 대표실, each basket has its trash spot right beside it', () => {
  for (const sc of SCENES) assert.ok(SPOTS.filter(s => s.scene === sc).length >= 3, sc);
  assert.equal(new Set(SPOTS.map(s => s.id)).size, SPOTS.length, 'unique ids');
  const ceo = ROOMS.ceo;
  for (const s of SPOTS) {
    assert.equal(s.x >= ceo.x && s.y >= ceo.y, false, `${s.id} not in the 대표실`);
    assert.equal(roomAt(s.x, s.y) === s.room || (s.room === 'floor' && roomAt(s.x, s.y) === 'floor'), true, `${s.id} is inside ${s.room}`);
    if (s.room === 'floor') assert.ok(s.y >= AISLE_TOP && s.y <= AISLE_BOT, `${s.id} between the aisles`);
  }
  for (const [i, b] of BASKETS.entries()) {
    const t = SPOTS.find(s => s.basket === i);
    assert.ok(t, `basket ${i} has a trash spot`);
    assert.ok(Math.abs(t.x - (b.x + 3)) <= 12 && t.y - (b.y + 7) >= -1 && t.y - (b.y + 7) <= 2, `trash spot ${t.id} stands beside its basket`);
    assert.equal(t.flip, t.x > b.x + 3, `${t.id} faces the basket`);
    assert.equal(roomAt(b.x, b.y), b.room === 'floor' ? 'floor' : b.room, `basket ${i} in ${b.room}`);
  }
});

function seq(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
test('chatter: one at a time, ~3 s, a roll every 8–12 s at 30–40 %, scene lines first, no immediate repeats', () => {
  const all = new Set(Object.values(LINES).flat());
  for (let seed = 1; seed < 30; seed++) {
    const ch = new Chatter({ rng: seq(seed) });
    const said = [], rolls = new Map();
    const origPick = ch.pick.bind(ch);
    ch.pick = (scene, id) => { const t = origPick(scene, id); said.push({ id, scene, t }); return t; };
    let prevNext = new Map();
    for (let now = 0; now < 600000; now += 250) {
      const scenes = ['broom', 'window', now > 500000 ? 'leaving' : 'trash'];
      const talk = ch.step(now, [0, 1, 2].map(i => ({ id: i, scene: scenes[i] })));
      if (talk) { assert.ok(now >= talk.since && now < talk.until); assert.equal(talk.until - talk.since, TALK_MS); }
      for (const [id, nx] of ch.next) {
        const p = prevNext.get(id);
        if (p != null && nx !== p && now < 500000) { const gap = nx - p; assert.ok(gap >= 8000 - 250 && gap <= 12000 + 250, `gap ${gap}`); rolls.set(id, (rolls.get(id) || 0) + 1); }
      }
      prevNext = new Map(ch.next);
    }
    // one talker at a time: talks never overlap
    const talks = said.length;
    assert.ok(talks > 0);
    for (let i = 1; i < said.length; i++) assert.notEqual(said[i].t, said[i - 1].t, 'no immediate repeat');
    for (const s of said) {
      assert.ok(all.has(s.t), 'a fixed line');
      assert.ok(LINES[s.scene]?.includes(s.t) || LINES.common.includes(s.t), `${s.t} fits ${s.scene} or common`);
      if (s.scene === 'leaving') assert.ok(LINES.leaving.includes(s.t));
    }
    const ratio = talks / [...rolls.values()].reduce((a, b) => a + b, 0);
    assert.ok(ratio > 0.12 && ratio < 0.5, `talk ratio ${ratio}`);
  }
  // never two at once
  const ch = new Chatter({ rng: () => 0 });     // every roll succeeds
  let talking = null;
  for (let now = 0; now < 60000; now += 100) {
    const t = ch.step(now, [{ id: 'a', scene: 'broom' }, { id: 'b', scene: 'duster' }]);
    if (t && talking && t.since !== talking.since) assert.ok(t.since >= talking.until, 'the next one waits until the bubble is gone');
    if (t) talking = t;
  }
});

test('sprites: every cleaner pose and prop stays inside the 24×32 frame', () => {
  const rects = [];
  const ctx = { set fillStyle(v) { this._f = v; }, get fillStyle() { return this._f; }, fillRect(x, y, w, h) { rects.push([x, y, w, h]); },
    getImageData: () => ({ data: new Uint8ClampedArray(24 * 32 * 4) }) };
  for (const look of ['cleaner1', 'cleaner2', 'cleaner3']) {
    for (const [pose, seat, nf] of [['walk', '', 4], ['stand', '', 1], ['sweep', '', 4], ['bag', '', 2], ['talk', '', 1], ['dust', 'standback', 2], ['wipe', 'standback', 4], ['tidy', 'standback', 2]]) {
      for (const prop of [null, 'broom', 'duster', 'spray', 'bag']) for (let f = 0; f < nf; f++) {
        rects.length = 0;
        drawChar(ctx, { look, pose, seat, frame: f, prop });
        assert.ok(rects.length > 30, `${look} ${pose} draws`);
        for (const [x, y, w, h] of rects) assert.ok(x >= 0 && y >= 0 && x + w <= 24 && y + h <= 32, `${look} ${pose}/${seat}/${prop} f${f}: ${x},${y} ${w}×${h} clipped`);
      }
    }
  }
});

test('DOM safety and wiring: bubble text via textContent, cleaners not clickable, tower marker, ?fx=clean only in the simulator', () => {
  const src = pub('cleaners.js');
  assert.match(src, /_bubble\.textContent = text/);
  assert.equal(/innerHTML\s*=\s*`/.test(src), false, 'no template innerHTML');
  const css = pub('style.css');
  assert.match(css, /\.cleaner \{[^}]*pointer-events: none/);
  assert.match(pub('building.js'), /toggle\('clean', !!i\.clean\)/);
  const app = pub('app.js');
  assert.match(app, /sim\.cleanings\(FX\.includes\('clean'\)/);
  assert.equal(app.split('sim.cleanings').length, 2, 'scheduled in one place (inside the SIM branch)');
  assert.ok(app.indexOf('sim.cleanings') > app.indexOf('if (SIM) {', app.indexOf("es.addEventListener('ready'")));
});
