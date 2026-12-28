/* smoke.js — headless test suite: runs the real game and checks it still works.
 *
 *   node tests/smoke.js
 *
 * The game is loaded via plain <script> tags (each file sets window.LG and
 * reads the bare global LG, which only works when window and the global
 * scope are the same object). Node's `vm` module reproduces that;
 * require() does not. Script order is read directly out of index.html
 * rather than hardcoded, so it can't drift from what a browser loads.
 *
 * No API calls are made -- everything asserted here is behavior with no
 * API key present. */
const vm = require('vm'), fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
let failures = 0, checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) { failures++; console.log('FAILED: ' + what); }
}
function section(name) { console.log('\n-- ' + name); }

/* ------------------------------------------------------------ a fake browser */
const ctx2d = new Proxy({}, {
  get(t, k) {
    if (k in t) return t[k];
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'createRadialGradient' || k === 'createLinearGradient')
      return () => ({ addColorStop() {} });
    return () => {};
  },
  set(t, k, v) { t[k] = v; return true; }
});

function elem(id) {
  const e = {
    id, textContent: '', innerHTML: '', value: '', checked: false,
    disabled: false, title: '', className: '', dataset: {},
    /* A minimal CSSStyleDeclaration stand-in, covering both ways the
       game uses style: setting named properties directly (style.display
       = …) and setting custom properties (used to publish visible
       viewport height). */
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    children: [],
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
      /* The real DOM API's toggle() accepts a second argument forcing
         which state to set, and the game relies on that —
         classList.toggle('cramped', tooShort). A stub that always
         flips regardless of the argument would turn a call meant to
         keep "cramped" set into one that clears it. */
      toggle(c, on) {
        const want = on === undefined ? !this._s.has(c) : !!on;
        if (want) this._s.add(c); else this._s.delete(c);
        return want;
      }
    },
    appendChild(c) { this.children.push(c); return c; },
    querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect() { return { width: 900, height: 640, left: 0, top: 0 }; },
    getContext() { return ctx2d; },
    focus() {}
  };
  e.parentElement = e;
  return e;
}

/* Builds a fresh fake-browser sandbox. Implemented as a function
   (rather than one shared global) so tests can simulate closing and
   reopening the tab -- a fresh sandbox carries over nothing except
   whatever was actually written to `store` (localStorage). */
function makeSandbox(store) {
const els = {};
const sandbox = {
  console,
  Math, Date, JSON, Intl, Promise, Set, Map, Array, Object, String, Number,
  RegExp, Error, parseInt, parseFloat, isFinite, isNaN, Uint8Array, Proxy,
  setTimeout, clearTimeout, setInterval, clearInterval,
  devicePixelRatio: 1,
  innerHeight: 900, innerWidth: 1440,   // a desktop window, until a test says otherwise
  performance: { now: () => Date.now() },
  location: { protocol: 'file:', origin: 'null' },
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  },
  // The game loop is driven manually via _debugTick below -- frames never fire on their own in this sandbox.
  requestAnimationFrame: () => 0,
  addEventListener() {}, removeEventListener() {},
  fetch: () => Promise.reject(new Error('no server in the smoke test')),
  document: {
    getElementById: id => els[id] || (els[id] = elem(id)),
    querySelector: () => null,
    querySelectorAll: () => ({ forEach() {}, length: 0 }),
    createElement: tag => elem(tag),
    addEventListener() {},
    documentElement: elem('html'),   // where --vv-h and --vv-top are published
    activeElement: null,
    body: elem('body')
  }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
return sandbox;
}

const store = {};
const sandbox = makeSandbox(store);

/* ------------------------------------------------------------------- loading */
section('loading, in index.html order');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const files = [];
html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => { files.push(src); return m; });
ok(files.length > 5, 'index.html lists its scripts');
for (const f of files) {
  const p = path.join(ROOT, f);
  try { vm.runInContext(fs.readFileSync(p, 'utf8'), sandbox, { filename: f }); }
  catch (e) { ok(false, f + ' threw on load: ' + e.message); }
}
console.log('   ' + files.length + ' files: ' + files.map(f => path.basename(f)).join(' '));

const LG = sandbox.LG;
const realConverse = LG.llm.converse;

/* Starts the game exactly as index.html does. No API key is set, so no request is ever sent. */
sandbox.LG.game.init();
if (LG.actors.thoughts !== undefined) LG.actors.thoughts = false;   // no narration in a test

/* `node tests/smoke.js --prompts` prints every villager's system prompt
   for one fixed village and exits. Diffing this output between two
   checkouts is the reliable way to confirm a refactor left the model
   seeing the exact same prompt text. */
if (process.argv.indexOf('--prompts') !== -1) {
  LG.game.newVillage('elder-birch-quiet', true);
  LG.time.start(10, 0.4);
  LG.time.setWeather('clear', 999);                 // weather is rolled, so pin it
  LG.village.npcs.forEach(n => {
    console.log('\n########## ' + n.def.name + '\n');
    console.log(LG.dialogue._debugPrompt(n, null));
  });
  process.exit(0);
}
ok(!!LG.view, 'LG.view exists');
const npcs = LG.village.npcs, plan = LG.village.plan;
ok(npcs.length > 0, 'the village has villagers');
ok(!!plan && plan.links.length > 0, 'an errand chain was built');

/* ------------------------------------------------------------------ the view */
section('one villager, assembled once');
for (const n of npcs) {
  const v = LG.view.of(n, 'player');
  ok(v.name === n.def.name && v.job === n.def.job && !!v.persona,
     v.name + ': identity');
  ok(typeof v.goal === 'string' && v.goal.length > 0, v.name + ': has something to be about');
  ok(Array.isArray(v.knows) && v.knows.every(f => f.id && f.text && f.plain),
     v.name + ': knows is [{id, text, plain}]');
  ok(typeof v.here === 'string' && v.here.length > 0, v.name + ': knows where they are');
  ok(v.trade && typeof v.trade.open === 'boolean' && Array.isArray(v.trade.till),
     v.name + ': has a trade and a till');
}

section('a villager reads their own opinion in the first person');
let opinionsChecked = 0;
for (const id of Object.keys(plan.facts)) {
  const f = plan.facts[id];
  if (f.type !== 'opinion') continue;
  for (const n of npcs) {
    if (n.facts.indexOf(id) === -1) continue;
    if (f.text.indexOf(n.def.name + ' thinks ') !== 0) continue;   // not the one thinking it
    opinionsChecked++;
    const entry = LG.view.of(n).knows.find(k => k.id === id);
    ok(entry && entry.text.indexOf('You think ') === 0,
       n.def.name + ' says "You think" about her own opinion');
    ok(entry && entry.plain === f.text,
       n.def.name + ': the plain wording is kept for anyone reading from outside');
    const prompt = LG.dialogue._debugPrompt(n, null);
    ok(prompt.indexOf(n.def.name + ' thinks ') === -1,
       n.def.name + ' is not told about herself in the third person');
  }
}
ok(opinionsChecked > 0, 'the village has opinions to check at all');

section('the three callers get the amounts they asked for');
for (const n of npcs) {
  const i = LG.view.of(n, 'intent'), c = LG.view.of(n, 'chat'), p = LG.view.of(n, 'player');
  ok(i.knows.filter(f => !f.gossip).length <= LG.view.TRIM.intent.knows, n.def.name + ': intent knows trimmed');
  ok(i.memory.length <= LG.view.TRIM.intent.memory, n.def.name + ': intent memory trimmed');
  ok(i.folk.length <= LG.view.TRIM.intent.folk, n.def.name + ': intent folk trimmed');
  ok(c.knows.filter(f => !f.gossip).length <= LG.view.TRIM.chat.knows, n.def.name + ': chat knows trimmed');
  ok(c.knows.filter(f => f.gossip).length ===
     p.knows.filter(f => f.gossip).length,
     n.def.name + ': however much of the errand they know, all their gossip is to hand');
  ok(c.memory.length <= LG.view.TRIM.chat.memory, n.def.name + ': chat memory trimmed');
  ok(p.knows.length === n.facts.length,
     n.def.name + ': the player-facing prompt lists every fact, so every tag is nameable');
}

section('what has happened between two villagers');
for (let i = 0; i < 60; i++) {
  const level = ['beginner', 'intermediate', 'advanced'][i % 3];
  const p = LG.chain.generate({ level, seed: 'ties-' + i });
  const ties = Object.keys(p.facts).map(id => p.facts[id]).filter(f => f.type === 'tie');
  ok(ties.length === 5, p.seed + ': has its ties');
  ties.forEach(f => {
    ok(!/[{}]|undefined/.test(f.text + Object.values(f.own).join()), p.seed + ': every name is filled in');
    ok(!/Petra/.test(f.text), p.seed + ': the child is in none of them');
    ok(p.npcFacts.petra.indexOf(f.id) !== -1, p.seed + ': and has heard all of them');
    // Whoever is in one either holds it in their own words or doesn't know.
    LG.NPCS.filter(n => f.text.indexOf(n.name) !== -1).forEach(n =>
      ok(!!f.holders[n.id] === !!f.own[n.id], p.seed + ': ' + n.name + ' holds it as their own or not at all'));
  });
  p.links.forEach(lk => ok(/up to you/.test(p.roles[lk.npcId].trade.hint),
     p.seed + ': whoever holds a thing decides about it'));
}
for (const n of npcs) {
  const goals = [LG.chain.plainGoal(n.def.id), (plan.roles[n.def.id] || {}).goal];
  ok(!goals.some(g => /you are (worried|happy)|more than anything|perfectly polite|you ask everyone|take it and/i.test(g)),
     n.def.name + ': is told their circumstances, not how to feel or act');
}
for (const t of LG.TIES) {
  const hit = Object.keys(LG.ITEMS).map(k => LG.ITEMS[k].en)
    .find(en => new RegExp('\\b' + en + 's?\\b', 'i').test(t.text));
  ok(!hit, 'no tie mentions an item (' + hit + '): ' + t.text);
}

section('the phrases on offer');
{
  const was = LG.config.settings.level, tray = sandbox.document.getElementById('dlgPhrases');
  const offered = level => {
    LG.config.settings.level = level; tray.children.length = 0;
    LG.dialogue.open(npcs[0]); LG.dialogue.close();
    return tray.children.length;
  };
  ok(offered('beginner') === LG.PHRASES.length, 'a beginner gets the whole phrasebook');
  ok(offered('intermediate') === LG.PHRASES.filter(p => p.basic).length, 'above that, only what keeps a conversation going');
  LG.config.settings.level = was;
}

section('the prompt the player meets');
for (const n of npcs) {
  const prompt = LG.dialogue._debugPrompt(n, null);
  for (const head of ['# Your character', '# What you know', '# Where you are right now',
                      '# The player', '# Your language', '# Reply format']) {
    ok(prompt.indexOf(head) !== -1, n.def.name + ': prompt has ' + head);
  }
  ok(prompt.indexOf('You are ' + LG.view.where(n) + '.') !== -1,
     n.def.name + ': is told where they are standing');
  ok(!/\bundefined\b/.test(prompt), n.def.name + ': no undefined in the prompt');
  ok(!/\b1 coins\b|\b\d+ coin\b(?!s)/.test(prompt.replace(/\b1 coin\b/g, '')),
     n.def.name + ': coins are pluralised');
  n.facts.forEach(id => ok(prompt.indexOf('[' + id + ']') !== -1,
     n.def.name + ': fact ' + id + ' is tagged in the prompt'));
}

section('what brought them here is spent when they get here');
const someone = npcs[0];
someone.wentAfter = npcs[1].def.id;
ok(LG.view.of(someone).errand.after === npcs[1].def.id, 'the errand is readable');
LG.view.arrived(someone);
ok(LG.view.of(someone).errand.after === null, 'and cleared once they have arrived');

/* ------------------------------------------------------------------ the world */
section('the village runs');
const before = npcs.map(n => n.tx + ',' + n.ty);
for (let i = 0; i < 3000; i++) LG.game._debugTick(1 / 30);
const stuck = npcs.filter((n, i) => (n.tx + ',' + n.ty) === before[i]);
ok(stuck.length < npcs.length / 2, 'the village moves without a key');
/* Known pre-existing issue: roughly 1 in 8 villages has a villager who
   can't move at all. `wander` (npc.js) only steps to a neighboring tile
   that's both walkable and inside the villager's own patch, so a
   villager whose patch is entirely boxed in by trees/walls has no legal
   move and just stands still -- the same underlying geometry issue that
   used to strand Ilya in the woods, just not covered by the 8-try
   pathfinding retry that fixed that case. Logged rather than asserted,
   since it isn't something any particular change here is responsible
   for fixing -- measured at 8/60 villages before this refactor, 7/60
   after. */
if (stuck.length) {
  console.log('   KNOWN ISSUE: penned in by their own patch — ' +
              stuck.map(n => n.def.name + ' (' + LG.view.where(n) + ')').join(', '));
}
for (const n of npcs) {
  ok(LG.world.isWalkable(n.tx, n.ty), n.def.name + ' is standing somewhere walkable');
  ok(typeof LG.view.where(n) === 'string', n.def.name + ' can still say where they are');
}

/* A walk cut short -- two villagers stopping to chat, the player talking
   to them, a reload -- clears the route but leaves `patch` set to where
   they were headed. Regression test for villagers left standing in the
   street for good: picking that same building again read as "already
   there", so they never set off. */
section('a walk cut short is taken up again');
{
  const A = LG.actors, W = LG.world, n = npcs[0];
  const keep = ['px', 'py', 'tx', 'ty', 'patch', 'route', 'thought', 'routeCool',
                'wantsGo', 'frozen', 'lived'].map(k => [k, n[k]]);
  const far = b => Math.abs(b.doorX - n.tx) + Math.abs(b.doorY - n.ty);
  const b = W.buildings.slice().sort((p, q) => far(q) - far(p))[0];
  const choose = () => { n.routeCool = 0; n.wantsGo = b.inside; A.routine(n, 0.1, LG.GREEN, null); };
  const walkOn = until => { for (let i = 0; i < 20000 && n.route && n.route.length > until; i++) A.walk(n, 0.05, 34); };

  n.frozen = false; n.route = null;
  choose();
  const half = n.route ? n.route.length >> 1 : 0;
  ok(half > 2, n.def.name + ' sets off for the ' + b.label);
  walkOn(half);
  n.route = null;                                    // as meet() does
  ok(W.buildingUnder(n) !== b, 'and is stopped in the street, not yet inside');
  choose();
  ok(!!(n.route && n.route.length), 'choosing the ' + b.label + ' again sets them walking');
  walkOn(0);
  ok(W.buildingUnder(n) === b, 'and they end up inside it');
  choose();
  ok(!(n.route && n.route.length), 'once inside, choosing it again keeps them where they are');

  keep.forEach(([k, v]) => { n[k] = v; });
}

/* Everyone has a bed. One at their bed at night sleeps there, and at
   night they tend to go to it. */
section('a bed for everyone, and sleep at night');
{
  const W = LG.world, T = W.TILE;
  const beds = npcs.map(n => n.bed);
  ok(beds.every(Boolean), 'every villager has a bed');
  ok(new Set(beds.map(b => b && b.x + ',' + b.y)).size === npcs.length, 'and nobody shares one');
  const from = W.nearestOpen(LG.START.x, LG.START.y), open = W._flood(from.x, from.y);
  for (const n of npcs) {
    const b = n.bed;
    if (!b) continue;
    const room = W.buildingAt(b.x, b.y);
    ok(room && room.label === b.label, n.def.name + '’s bed is inside the ' + b.label);
    // The bed covers its own tile and most of the one below it.
    const clash = room && room.furniture.find(f => f.type !== 'bed' &&
      f.y >= b.y && f.y <= b.y + 1 && b.x >= f.x && b.x < f.x + (f.w || 1));
    ok(!clash, n.def.name + '’s bed has room to stand' + (clash ? ' (under a ' + clash.type + ')' : ''));
    ok(open.has(b.y * W.W + b.x), n.def.name + ' can get to their bed');
  }

  const day = LG.time.day, frac = LG.time.frac, weather = LG.time.weather,
        left = LG.time.weatherLeft, snow = LG.time.snow;
  const at = f => { LG.time.start(day, f); LG.time.setWeather(weather, left); LG.time.setSnow(snow); };

  // Their bed is somewhere they can choose, and every place says whether it has a roof.
  for (const v of npcs) {
    const places = LG.game._placesFor(v);
    ok(places.some(p => p.name === 'your bed' && p.rect === v.bed.rect), v.def.name + ' can choose their bed');
    ok(places.every(p => p.after || p.name === 'your bed' || /(indoors|out in the open)$/.test(p.note)),
       v.def.name + '’s places each say whether they are indoors');
  }
  const boris = npcs.find(v => v.def.id === 'boris');
  const said = name => (LG.game._placesFor(boris).find(p => p.name === name) || {}).note || '';
  ok(/out in the open$/.test(said('the mine')), 'the mine is out in the open');
  ok(/out in the open$/.test(said('home')) && said('home').indexOf('your own place') === -1,
     'and so is Boris’s home patch, which is not called a house');
  ok(/indoors$/.test(said('Bakery')), 'the Bakery is indoors');

  // Sleep is where they are, not where they're sent.
  const n = npcs[0], A = LG.actors;
  const keep = ['px', 'py', 'tx', 'ty', 'route', 'routeCool', 'thought', 'wantsGo', 'asleep', 'chatting', 'frozen']
    .map(k => [k, n[k]]);
  const put = (x, y) => { n.tx = x; n.ty = y; n.px = x * T + T / 2; n.py = y * T + T / 2;
                          n.route = null; n.asleep = false; n.chatting = false; n.frozen = false; };
  const spare = W.nearestOpen(n.bed.x + 1, n.bed.y + 1);
  at(0.5); put(n.bed.x, n.bed.y); A.routine(n, 0.1, LG.GREEN, null);
  ok(!n.asleep, 'by day, standing at their bed, ' + n.def.name + ' stays up');
  at(0.9); put(spare.x, spare.y); A.routine(n, 0.1, LG.GREEN, () => true);
  ok(!n.asleep, 'at night, away from their bed, they are not asleep on their feet');
  put(n.bed.x, n.bed.y); A.routine(n, 0.1, LG.GREEN, () => true);
  ok(n.asleep, 'at night, at their bed, they lie down');
  ok(!n.deciding, 'and a sleeper is not asked where to go');
  keep.forEach(([k, v]) => { n[k] = v; });

  // With no model the dice lean towards bed at night, so most of the village ends up there.
  at(0.86);
  for (let i = 0; i < 30 * 200; i++) LG.game._debugTick(1 / 30);
  ok(LG.time.isNight(), 'still night after two hundred seconds');
  const abed = npcs.filter(n => n.asleep);
  ok(abed.length >= npcs.length * 0.6, 'most of the village has gone to bed (' + abed.length + ' of ' + npcs.length + ')');
  ok(abed.every(n => n.tx === n.bed.x && n.ty === n.bed.y), 'each in their own bed');
  ok(abed.every(n => W.buildingUnder(n) === W.buildingAt(n.bed.x, n.bed.y)), 'and indoors, under the roof');
  const still = abed.map(n => n.px + ',' + n.py);
  for (let i = 0; i < 300; i++) LG.game._debugTick(1 / 30);
  ok(abed.every((n, i) => n.px + ',' + n.py === still[i]), 'and a sleeper stays put');

  at(0.3);
  LG.game._debugTick(1 / 30);
  ok(npcs.every(n => !n.asleep), 'in the morning everyone is up');
  at(frac);
}

/* "Open" isn't the same as "reachable" -- a forest is where that gap
   matters most, since chain.js can leave the errand's terminal item in
   any glade, and a glade sealed off by trees would make the errand
   unwinnable. Verifies every location the game can point the player to
   is actually reachable via flood fill from the platform (the player's
   actual starting tile), rather than assuming it. */
section('everywhere the errand can send you can be got to');
const start = LG.world.nearestOpen(LG.START.x, LG.START.y);
const reachable = LG.world._flood(start.x, start.y);
const canGet = (x, y) => reachable.has(y * LG.world.W + x);

ok(LG.world.get(start.x, start.y) === LG.world.T.PLATFORM,
   'the traveller gets off the train onto the platform');

for (const p of LG.PLACES) {
  let found = false;
  for (let y = p.rect.y; y < p.rect.y + p.rect.h && !found; y++)
    for (let x = p.rect.x; x < p.rect.x + p.rect.w; x++)
      if (canGet(x, y)) { found = true; break; }
  ok(found, 'you can walk to "' + p.en + '"');
}
for (const b of LG.world.buildings) {
  ok(canGet(b.doorX, b.doorY), 'the door of the ' + b.label + ' can be reached');
  ok(canGet(b.inside.x, b.inside.y), 'and you can get inside the ' + b.label);
}
for (const n of npcs) ok(canGet(n.tx, n.ty), n.def.name + ' is somewhere you can walk to');

/* Confirms the forest generator actually produces forest-like density
   -- too sparse and the glades would sit in an open field; too dense and
   the hand-cut tracks would be the only open ground. This pins tree
   cover between those extremes. */
let trees = 0, north = 0;
for (let y = 2; y < LG.NORTH_WOODS; y++) for (let x = 2; x < LG.world.W - 2; x++) {
  north++;
  if (LG.world.get(x, y) === LG.world.T.TREE) trees++;
}
const cover = trees / north;
ok(cover > 0.40 && cover < 0.75,
   'the forest is a forest: ' + Math.round(cover * 100) + '% tree cover north of the village');
console.log('   ' + trees + ' trees over ' + north + ' tiles of forest');

/* Every named place must be a large enough walkable area for a
   villager to stand in and an animal to wander around -- this is what
   world.js clears the glades outright to guarantee. */
for (const p of LG.PLACES) {
  let open = 0;
  for (let y = p.rect.y; y < p.rect.y + p.rect.h; y++)
    for (let x = p.rect.x; x < p.rect.x + p.rect.w; x++)
      if (LG.world.isWalkable(x, y)) open++;
  ok(open >= 2, '"' + p.en + '" has room to stand in (' + open + ' tiles)');
}

/* The map renderer is a switch statement over tile types and another
   over prop types -- an unhandled case in either would only surface as
   a runtime error when a player happens to walk far enough to see it.
   Renders the entire map, in every language, with and without snow,
   with a viewport wide enough that nothing gets culled from the draw call. */
section('the whole map draws');
{
  const cam = { x: 0, y: 0 };
  const fullW = LG.world.W * LG.world.TILE, fullH = LG.world.H * LG.world.TILE;
  let drew = 0;
  for (const lang of Object.keys(LG.LANGUAGES)) {
    for (const snow of [0, 0.8]) {
      LG.time.setSnow(snow);
      LG.world.drawGround(ctx2d, cam, fullW, fullH);
      LG.world.drawBuildings(ctx2d, LG.world.buildings[0], cam, fullW, fullH);
      LG.world.drawSigns(ctx2d, cam, fullW, fullH, lang);
      LG.world.drawAnimated(ctx2d, cam, fullW, fullH);
      drew++;
    }
  }
  LG.time.setSnow(0);
  ok(drew === Object.keys(LG.LANGUAGES).length * 2, 'drew the map ' + drew + ' times without throwing');

  // Confirms every tile type present on the map was actually exercised by the drawTile() calls above.
  const present = new Set();
  for (let y = 0; y < LG.world.H; y++) for (let x = 0; x < LG.world.W; x++)
    present.add(LG.world.get(x, y));
  ok(present.has(LG.world.T.PLATFORM), 'the platform is on the map');
  ok(present.has(LG.world.T.RAIL), 'so is the line');
  ok(present.has(LG.world.T.TREE) && present.has(LG.world.T.WATER),
     'and the ordinary ground it used to have');

  // A sign is the village's name for the place and nothing else: no English line under it.
  const written = [];
  ctx2d.fillText = t => { written.push(t); };
  LG.world.drawSigns(ctx2d, cam, fullW, fullH, 'ru');
  delete ctx2d.fillText;
  const english = LG.world._signs().map(s => LG.placeName(s.key, 'en'))
    .filter(en => LG.world._signs().every(s => LG.placeName(s.key, 'ru') !== en));
  ok(written.length === LG.world._signBoxes().length && written.every(t => english.indexOf(t) === -1),
     'every sign has one line on it, in the village’s language');
  const helpText = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(!/sign[^<]*<\/b>[^.]*English/.test(helpText), 'and the help panel does not promise English on them');

  /* Sign boards are sized by measureText, unlike everything else here
     which is sized by the tile grid — making a board the one element
     that could end up positioned between device pixels (and stay
     there, blurred, since draw()'s camera-snapping doesn't correct it
     back onto the grid). Forces a deliberately awkward text width at
     pixel ratios real screens actually report, and checks all four
     board edges still land on whole device pixels. */
  const measured = ctx2d.measureText;
  ctx2d.measureText = () => ({ width: 37.3183 });
  for (const dpr of [1, 1.25, 1.5, 2, 2.625, 3]) {
    LG.world.drawSigns(ctx2d, cam, fullW, fullH, 'ja', dpr);
    const boxes = LG.world._signBoxes();
    const adrift = boxes.filter(b => [b.x, b.y, b.x + b.w, b.y + b.h]
      .some(v => Math.abs(v * dpr - Math.round(v * dpr)) > 1e-6));
    ok(boxes.length > 0 && adrift.length === 0,
       'at dpr ' + dpr + ', every nameboard edge is on a whole device pixel' +
       (adrift.length ? ' (' + adrift.length + ' of ' + boxes.length + ' adrift)' : ''));
  }
  ctx2d.measureText = measured;
}

/* The Firefox flashing bug (see world.js's disc-sprite comments) is
   triggered by the number of filled *curves* the rasterizer processes
   per frame, not the number of fill() calls they're batched into —
   which is what an earlier fix attempt counted, and why it didn't
   actually help. Trees and fog are stamped from a pre-rendered sprite
   instead of drawn as live curves; this counts curves directly, so a
   well-intentioned refactor that reintroduces live curve drawing gets caught. */
section('the woods and the fog are stamped, not drawn');
{
  const cam = { x: 0, y: 0 };
  const fullW = LG.world.W * LG.world.TILE, fullH = LG.world.H * LG.world.TILE;
  /* Sprites are rendered onto their own offscreen canvas, which in this
     sandbox is the same stubbed context -- so sprite-creation curves get
     counted here too. That's expected: each sprite is only rendered
     once (then reused per instance), not once per tree, which is the point. */
  function curves(draw) {
    let n = 0;
    ctx2d.arc = () => { n++; };
    ctx2d.ellipse = () => { n++; };
    draw();
    delete ctx2d.arc; delete ctx2d.ellipse;
    return n;
  }

  const drawn = curves(() => LG.world.drawGround(ctx2d, cam, fullW, fullH));
  const stamped = curves(() => LG.world.drawGround(ctx2d, cam, fullW, fullH, 2));
  ok(drawn > 200, 'the map has round things enough for this to matter (' + drawn + ' curves)');
  console.log('   ' + drawn + ' curves drawn by hand, ' + stamped + ' when stamped');
  ok(stamped * 5 < drawn,
     'given a pixel ratio the ground costs ' + stamped + ' curves, not ' + drawn);

  const wasWeather = LG.time.weather;
  LG.time.setWeather('fog', 999);
  for (let i = 0; i < 60; i++) LG.sky.step(1 / 60, 900, 640);
  const fogDrawn = curves(() => LG.sky.draw(ctx2d, 900, 640, null));
  const fogSprites = curves(() => LG.sky.draw(ctx2d, 900, 640, null, 2));   // renders the sprites, once
  const fogStamped = curves(() => LG.sky.draw(ctx2d, 900, 640, null, 2));
  ok(fogDrawn >= 20, 'fog is a screenful of big ellipses (' + fogDrawn + ')');
  ok(fogSprites <= 9, 'a sprite per step of size, at most nine (' + fogSprites + ')');
  ok(fogStamped === 0, 'and stamped from them once it has a pixel ratio (' + fogStamped + ' curves)');
  console.log('   fog: ' + fogDrawn + ' ellipses a frame, ' + fogStamped + ' when stamped');

  LG.time.setWeather('blizzard', 999);
  for (let i = 0; i < 60; i++) LG.sky.step(1 / 60, 900, 640);
  const flakesDrawn = curves(() => LG.sky.draw(ctx2d, 900, 640, null));
  curves(() => LG.sky.draw(ctx2d, 900, 640, null, 2));          // renders the sprites, once
  const flakesStamped = curves(() => LG.sky.draw(ctx2d, 900, 640, null, 2));
  ok(flakesDrawn >= 300, 'a blizzard is hundreds of flakes (' + flakesDrawn + ')');
  ok(flakesStamped === 0, 'stamped from sprites once it has a pixel ratio (' + flakesStamped + ' curves)');
  LG.time.setWeather(wasWeather || 'clear', 999);
}

section('the weather falls over the roofs, and stays out of the room you are in');
{
  const cam = { x: 0, y: 0 }, T = LG.world.TILE;
  const fullW = LG.world.W * T, fullH = LG.world.H * T;
  ok(LG.world.roofRects(cam, fullW, fullH, 1, null).length === 0,
     'outside, nothing is cut out of the falling snow');
  const hall = LG.world.buildings[0];
  const r = LG.world.roofRects(cam, fullW, fullH, 1, hall);
  ok(r.length === 1 && r[0].x <= hall.x * T && r[0].x + r[0].w >= (hall.x + hall.w) * T &&
     r[0].y <= hall.y * T && r[0].y + r[0].h >= (hall.y + hall.h) * T,
     'inside, the building you are in is, eaves and all, and no other');
}

section('a speech bubble wraps in Chinese and Japanese too');
{
  let measured = 0;
  const wide = { measureText: t => { measured++; return { width: Array.from(t).length * 13 }; } };
  const ja = '村の人はみんな、パン屋のミラさんが「今日は特別なパンがある」と言っていました。';
  const lines = LG.actors._wrap(wide, ja);
  ok(lines.length > 1, 'a long Japanese line takes more than one line (' + lines.length + ')');
  ok(lines.every(l => Array.from(l).length * 13 <= 190), 'and none is wider than the bubble');
  ok(lines.join('') === ja, 'without losing or reordering anything');
  ok(lines.every(l => !/^[、。」』）]/.test(l)), 'no line starts with closing punctuation');
  ok(lines.every(l => !/[「『（]$/.test(l)), 'or ends on an opening bracket');
  const zh = '面包师米拉说今天有特别的面包，你要不要去看看？她的店就在广场旁边。';
  ok(LG.actors._wrap(wide, zh).length > 1, 'Chinese wraps the same way');
  const en = 'The quick brown fox jumps over the lazy dog and keeps on running far away';
  const enLines = LG.actors._wrap(wide, en);
  ok(enLines.length > 1 && enLines.join(' ') === en, 'and English still breaks between words');

  const talker = { px: 100, py: 100, bubble: ja, bubbleT: 3 };
  const g = Object.assign(Object.create(ctx2d), wide);
  LG.actors.drawBubble(g, talker, 'serif', 1);
  measured = 0;
  LG.actors.drawBubble(g, talker, 'serif', 1);
  ok(measured === 0, 'a bubble is wrapped once per line said, not measured again every frame');
}

section('every building says what it is, in the language you are learning');
const signs = LG.world._signs();
for (const b of LG.world.buildings) {
  ok(signs.some(s => s.key === b.label), 'the ' + b.label + ' has a sign outside it');
}
for (const key of ['Noticeboard', 'Station']) {
  ok(signs.some(s => s.key === key), key + ' has a sign');
}
/* A sign with no translation would silently fall back to English --
   defeating the whole point that the map should be in the village's
   language. */
for (const s of signs) {
  const p = LG.PLACENAMES[s.key];
  ok(p, s.key + ' has a name to put on its sign');
  if (p) for (const lang of Object.keys(LG.LANGUAGES)) {
    ok(p[lang], '"' + s.key + '" is written in ' + lang);
  }
}

section('trading still squares up');
LG.time.start(LG.time.day, 0.5);                       // set to midday, so shops are open
/* Tracks which items the errand chain needs, so tests avoid trading
   away one of them (which the villager would correctly refuse anyway). */
const chainItem = {};
plan.links.forEach(lk => { chainItem[lk.wants] = chainItem[lk.gives] = true; });
chainItem[plan.terminal.item] = chainItem[plan.prize] = true;

/* Deliberately picks a non-chain item -- a villager correctly refusing
   to buy back an item the traveller is carrying for someone else is
   tested separately. */
const shop = npcs.find(n => (n.def.sells || []).some(w => !chainItem[w.i]));
if (shop) {
  const ware = shop.def.sells.find(w => !chainItem[w.i]);
  LG.ledger.state.inv.coins = 20;
  const sold = LG.trade.commerce(shop, 'sell', ware.i, ware.p);
  ok(sold, shop.def.name + ' sold a ' + LG.ITEMS[ware.i].en);
  ok(LG.ledger.count(ware.i) === 1, 'and the traveller is holding it');
  ok(LG.trade.commerce(shop, 'buy', ware.i, ware.p), 'and took it back when asked');
  // The reply schema says "no price given" with null, which is not the same as a price of nothing.
  shop.turns = (shop.turns || 0) + 5;
  const purse = LG.ledger.count('coins');
  ok(LG.trade.commerce(shop, 'sell', ware.i, null), 'a sale with no price named still goes through');
  ok(purse - LG.ledger.count('coins') === ware.p, 'at the usual price');
}

/* A count of nothing moves nothing; left out, it means one. */
{
  const L = LG.ledger, c0 = L.count('coins'), r0 = L.count('rope');
  L.give('coins', 0); L.take('rope', 0);
  ok(L.count('coins') === c0 && L.count('rope') === r0, 'giving or taking 0 of something changes nothing');
  L.give('rope'); ok(L.count('rope') === r0 + 1, 'and with no count, one');
  L.take('rope'); ok(L.count('rope') === r0, 'either way');
}

/* A price that rounds to nothing pays nothing. A plain 0 is refused as
   no deal at all (see commerce), but the reply schema's price is any
   number, and a refund at 0.4 rounds to 0 coins — which used to pay a
   coin, because the ledger read a count of 0 as 1. */
if (shop) {
  const ware = shop.def.sells.find(w => !chainItem[w.i]);
  LG.ledger.state.inv.coins = 20;
  shop.turns = (shop.turns || 0) + 5;
  LG.trade.commerce(shop, 'sell', ware.i, ware.p);
  const purse = LG.ledger.count('coins');
  const held = LG.ledger.count(ware.i);
  ok(LG.trade.commerce(shop, 'buy', ware.i, 0.4), shop.def.name + ' takes the ' + LG.ITEMS[ware.i].en + ' back for 0.4 of a coin');
  ok(LG.ledger.count('coins') === purse && LG.ledger.count(ware.i) === held - 1,
     'which rounds to nothing, and nothing is what the traveller is paid');
}

/* What a villager buys they hold, know they hold, and can say so. */
const buyer = npcs.find(n => (n.def.buys || []).some(w => !chainItem[w.i]));
if (buyer) {
  const want = buyer.def.buys.find(w => !chainItem[w.i]);
  LG.ledger.give(want.i, 1);
  const bought = LG.trade.commerce(buyer, 'buy', want.i, want.p);
  ok(bought, buyer.def.name + ' bought a ' + LG.ITEMS[want.i].en + ' off the traveller');
  ok((buyer.stock[want.i] || 0) === 1, 'and is holding it now');
  const v = LG.view.of(buyer, 'player');
  ok(v.trade.stock.some(it => it.id === want.i),
     'and the view says so, so the villager can say so');
  ok(LG.dialogue._debugPrompt(buyer, null).indexOf('In your hands right now') !== -1,
     'and it reaches the prompt');
  ok(LG.dialogue._debugPrompt(buyer, null).indexOf('# The till') !== -1,
     'and the till records what actually happened');
}

/* -------------------------------------------------------- using your own things */
section('eating, drinking and wearing what is in your pockets');
{
  const L = LG.ledger, usable = u => Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].use === u && !chainItem[k]);
  const food = usable('eat')[0], drink = usable('drink')[0];
  // Wearing never uses anything up, so the errand's own hat is as good as any.
  const [hat, crown] = Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].slot === 'head');
  ok(food && drink && hat && crown, 'there is something to eat, to drink, and two things for your head');

  const f0 = L.count(food);
  L.give(food, 2);
  ok(LG.pockets.use(food) && L.count(food) === f0 + 1, 'eating something uses one up');
  L.take(drink, L.count(drink));
  L.give(drink, 1);
  ok(LG.pockets.use(drink) && L.count(drink) === 0, 'and so does drinking');
  ok(!LG.pockets.use(drink), 'and you cannot drink what you no longer have');
  ok(!LG.pockets.use('coins') && !LG.pockets.use('rope'), 'coins and rope are not for eating');

  L.give(hat, 1); L.give(crown, 1);
  ok(LG.pockets.use(hat) && L.state.worn[hat] && L.count(hat) === 1, 'putting on a hat keeps it, worn');
  const villager = npcs.find(n => n.def.id !== 'petra') || npcs[0];
  const said = LG.itemSaid(hat, LG.config.settings.lang, true);
  const prompt = LG.dialogue._debugPrompt(villager, null);
  ok(prompt.indexOf('They are wearing: ' + said) !== -1, 'villagers can see it on you');
  ok(L.inventoryList().indexOf(said) === -1, 'and it is not also in your pockets');
  ok(LG.pockets.use(crown) && L.state.worn[crown] && !L.state.worn[hat],
     'putting on a crown takes the hat off — one thing on your head at a time');
  ok(LG.pockets.use(crown) && !L.state.worn[crown] && L.count(crown) === 1, 'and clicking again takes it off');
  LG.pockets.use(hat);
  L.take(hat, 1);
  ok(!L.state.worn[hat], 'handing over what you are wearing takes it off');

  /* The errand's own items are never used up: there is no second goal item. */
  const lk = plan.links.find(l => l.wants !== 'coins' && LG.ITEMS[l.wants].tags.indexOf('beast') === -1);
  if (lk) {
    const was = LG.ITEMS[lk.wants].use;
    LG.ITEMS[lk.wants].use = 'eat';
    // Starting from none: the crown put on above may be the very thing the errand wants.
    const n0 = L.count(lk.wants);
    L.take(lk.wants, n0);
    L.give(lk.wants, lk.wantsCount || 1);
    ok(!LG.pockets.use(lk.wants) && L.count(lk.wants) === (lk.wantsCount || 1),
       'you will not eat something the errand still needs');
    L.give(lk.wants, 1);
    ok(LG.pockets.use(lk.wants), 'though a spare is fair game');
    L.take(lk.wants, L.count(lk.wants));
    L.give(lk.wants, n0);
    if (was) LG.ITEMS[lk.wants].use = was; else delete LG.ITEMS[lk.wants].use;
  }
  L.take(food, L.count(food) - f0); L.take(crown, 1);

  /* "(worn)" agrees with the thing worn wherever the language needs it to. */
  const wearable = Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].use === 'wear');
  ['ru', 'fr', 'es', 'pl', 'ar'].forEach(lang => {
    ok(wearable.every(k => LG.ITEMS[k].g && LG.WORN[lang][LG.ITEMS[k].g[lang]]),
       'every wearable has a form of "(worn)" in ' + lang);
  });
  ok(LG.wornMark('hat', 'ru') === '(надета)' && LG.wornMark('trousers', 'fr') === '(porté)' &&
     LG.wornMark('boots', 'es') === '(puestas)' && LG.wornMark('dress', 'pl') === '(założona)' &&
     LG.wornMark('hat', 'ar') === '(مرتداة)' && LG.wornMark('coat', 'ar') === '(مرتدى)',
     'and it is the right one');
  ok(Object.keys(LG.LANGUAGES).every(lang => typeof LG.wornMark('hat', lang) === 'string'),
     'and every language has one');
}

/* -------------------------------------------------------- the oven */
section('cooking at an oven');
{
  const L = LG.ledger, W = LG.world;
  const farm = W.ovens().find(o => o.building.label === 'Farmhouse');
  ok(!!farm, 'there is an oven in the farmhouse');
  ok(farm && W.isWalkable(farm.x, farm.y + 1) && W.buildingAt(farm.x, farm.y + 1) === farm.building,
     'with floor in front of it, inside, to stand on');
  ok(LG.RECIPES.every(r => LG.ITEMS[r.makes] && Object.keys(r.needs).every(k => LG.ITEMS[k])),
     'every recipe is made of real things');
  ok(LG.RECIPES.every(r => ['eat', 'drink'].indexOf(LG.ITEMS[r.makes].use) !== -1),
     'and makes something you can eat or drink');
  const cooked = ['roast', 'fried_egg', 'popcorn', 'fried_bacon', 'sandwich', 'grilled_fish',
                  'fried_mushrooms', 'baked_potato', 'jar', 'jug', 'cup', 'mug', 'bowl'];
  ok(cooked.every(k => LG.ITEMS[k].tags.length === 0),
     'oven-only dishes have no tags, so the errand generator never picks them');
  ok(cooked.every(k => Object.keys(LG.LANGUAGES).every(l => l === 'en' || LG.ITEMS[k][l])),
     'and each has a name in every language');

  const r = LG.RECIPES.find(x => Object.keys(x.needs).length === 2 &&
                                 Object.keys(x.needs).every(k => !chainItem[k]) && !chainItem[x.makes]);
  const [a, b] = Object.keys(r.needs);
  const before = { a: L.count(a), b: L.count(b), out: L.count(r.makes) };
  L.give(a, 1);
  ok(!LG.pockets.canCook(r) && !LG.pockets.cook(r) && L.count(a) === before.a + 1, 'half a recipe cooks nothing');
  L.give(b, 1);
  ok(LG.pockets.cook(r) && L.count(a) === before.a && L.count(b) === before.b &&
     L.count(r.makes) === before.out + 1, 'the whole recipe turns into ' + LG.ITEMS[r.makes].full);
  L.take(r.makes, 1);

  /* Nothing the errand is still waiting on goes in the pot. */
  const lk = plan.links.find(l => l.wants !== 'coins' && LG.ITEMS[l.wants].tags.indexOf('beast') === -1);
  if (lk) {
    const fake = { needs: { [lk.wants]: 1 }, makes: 'popcorn' };
    const n0 = L.count(lk.wants);
    L.give(lk.wants, lk.wantsCount || 1);
    ok(!LG.pockets.cook(fake), 'the errand\'s own things are not for cooking');
    L.take(lk.wants, L.count(lk.wants) - n0);
  }

  /* Tea needs the teapot but doesn't use it up. (Not in a village whose
     errand wants the herbs: those rightly stay out of the pot.) */
  const tea = LG.RECIPES.find(x => x.makes === 'tea');
  if (!chainItem.herbs) {
  const pot0 = L.count('teapot'), herbs0 = L.count('herbs'), tea0 = L.count('tea');
  L.take('teapot', pot0);
  L.give('herbs', 1);
  ok(!LG.pockets.cook(tea), 'no tea without a teapot');
  L.give('teapot', 1);
  ok(LG.pockets.cook(tea) && L.count('teapot') === 1 && L.count('herbs') === herbs0 && L.count('tea') === tea0 + 1,
     'with one, the herbs make tea and the teapot is still there');
  L.take('tea', 1); L.take('teapot', 1); L.give('teapot', pot0);
  }
}

section('pockets.js: the oven, and the Pockets box it describes');
{
  const P = LG.pockets, W = LG.world, me = LG.village.player;
  const was = { x: me.px, y: me.py };
  const at = (x, y) => { me.px = x; me.py = y; me.tx = (x / 32) | 0; me.ty = (y / 32) | 0; };
  const farm = W.ovens().find(o => o.building.label === 'Farmhouse');
  at((farm.x + 1) * 32, (farm.y + 1) * 32 + 8);
  ok(P.atOven(), 'standing in front of the farmhouse oven, you are at an oven');
  ok(P.ovenOnTile(farm.x, farm.y), 'and can tap it');
  at(LG.BOARD_SPOT.x * 32, LG.BOARD_SPOT.y * 32);
  ok(!P.atOven() && !P.ovenOnTile(farm.x, farm.y), 'from out on the green you are not, and cannot see it to tap');

  // The ledger draws the pill; what it says and does comes from pockets.js.
  const els = { get inv() { return sandbox.document.getElementById('inv'); } };
  LG.ledger.give('hat', 1);
  LG.ledger.render();
  const inv = els.inv.innerHTML;
  ok(/data-use="hat"[^>]*title="Put on the hat"/.test(inv), 'a hat in your pockets is a button saying it can be put on');
  LG.pockets.use('hat');
  ok(/title="Take off the hat"/.test(els.inv.innerHTML) && els.inv.innerHTML.indexOf(LG.wornMark('hat', LG.config.settings.lang)) !== -1,
     'and once on, says it comes off, with "(worn)" in the village\'s language');
  ok(!/data-use="rope"/.test((LG.ledger.give('rope', 1), els.inv.innerHTML)), 'rope is a plain pill');
  LG.pockets.use('hat'); LG.ledger.take('hat', 1); LG.ledger.take('rope', 1);

  /* A recipe whose only ingredient you hold is one the errand needs isn't listed; a spare one is. */
  const lk = plan.links.find(l => l.wants !== 'coins' && LG.ITEMS[l.wants].tags.indexOf('beast') === -1);
  if (lk) {
    const list = () => sandbox.document.getElementById('ovenList').innerHTML;
    const n0 = LG.ledger.count(lk.wants), mine = LG.RECIPES.length;
    LG.RECIPES.push({ needs: { [lk.wants]: 1 }, makes: 'popcorn' });
    LG.ledger.take(lk.wants, n0);
    LG.ledger.give(lk.wants, lk.wantsCount || 1);
    at((farm.x + 1) * 32, (farm.y + 1) * 32 + 8);
    P.openOven();
    ok(list().indexOf('data-recipe="' + mine + '"') === -1,
       'a recipe whose only ingredient is one the errand needs is not on the oven\'s list');
    LG.ledger.give(lk.wants, 1);
    P.openOven();
    ok(list().indexOf('data-recipe="' + mine + '"') !== -1, 'with a spare, it is');
    LG.RECIPES.pop();
    LG.ledger.take(lk.wants, LG.ledger.count(lk.wants));
    LG.ledger.give(lk.wants, n0);
  }
  at(was.x, was.y);
}

section('a drink or two');
{
  const L = LG.ledger, P = LG.pockets;
  /* An earlier section may have drunk something strong (the first drink
     the errand doesn't want can be wine), and the errand may want the wine
     or beer, which can't then be drunk: so start sober, with spares. */
  L.state.tipsy = 0;
  ok(P.tipsy() === 0, 'sober to start with');
  L.give('milk', 5); P.use('milk');
  ok(P.tipsy() === 0, 'milk doesn\'t go to your head');
  L.give('wine', 5); L.give('beer', 5);
  P.use('wine');
  ok(Math.abs(P.tipsy() - 1) < 1e-6, 'a bottle of wine is an hour of wobbling');
  P.use('beer');
  ok(Math.abs(P.tipsy() - 2) < 1e-6, 'and a beer after it, another hour on top');
  const saved = LG.save.snapshot();
  if (saved) ok(saved.tipsy === L.state.tipsy, 'a save remembers it');
  LG.time.tick(1.5 * 12 * 60 / 24);       // an hour and a half of village time, in real seconds
  ok(Math.abs(P.tipsy() - 0.5) < 1e-3, 'it wears off as the village clock runs');
  LG.time.tick(12 * 60 / 24);
  ok(P.tipsy() === 0, 'and is gone once the hours are up');
  ['milk', 'wine', 'beer'].forEach(k => L.take(k, 4));
  ['jug', 'bottle', 'mug'].forEach(k => L.take(k, 1));
}

section('toys: the die, the ball and the kite');
{
  const L = LG.ledger, T = LG.toys, W = LG.world, me = LG.village.player, TILE = 32;
  const was = { x: me.px, y: me.py, dir: me.dir };
  const at = (x, y) => { me.px = x; me.py = y; me.tx = Math.floor(x / TILE); me.ty = Math.floor(y / TILE); };
  const frame = (vx, vy) => { me.vx = vx; me.vy = vy; T.update(1 / 60); };

  // The die, numbered as the village writes numbers.
  ok(LG.numeral(17, 'ar') === '١٧' && LG.numeral(20, 'ar') === '٢٠', 'Arabic numbers are Eastern Arabic digits');
  ok(LG.numeral(20, 'zh') === '二十' && LG.numeral(11, 'ja') === '十一' && LG.numeral(7, 'zh') === '七',
     'Chinese and Japanese ones are Chinese numerals');
  ok(LG.numeral(17, 'tok') === 'luka luka luka tu' && LG.numeral(20, 'tok') === 'mute' && LG.numeral(1, 'tok') === 'wan',
     'toki pona counts in its own words');
  ok(LG.numeral(17, 'ru') === '17' && LG.numeral(17, 'fr') === '17', 'and the rest use digits');
  L.give('dice', 1);
  ok(LG.pockets.use('dice') && sandbox.document.getElementById('dice').classList.contains('open'), 'rolling the dice opens the die');
  const rolls = new Set();
  for (let i = 0; i < 400; i++) { const n = T.roll(true); ok(n >= 1 && n <= 20 && n === (n | 0), 'a roll is a whole number from 1 to 20'); rolls.add(n); }
  ok(rolls.size === 20, 'and every face comes up');
  const lang = LG.config.settings.lang;
  ok(T._face(17).indexOf(LG.text.escapeHTML(LG.numeral(17, lang).split(' ')[0])) !== -1, 'the face shows the number in the village\'s numerals');
  ok(L.count('dice') === 1, 'and rolling keeps the dice');
  sandbox.document.getElementById('dice').classList.remove('open');
  L.take('dice', 1);

  /* The ball. Somewhere open on the green with a wall of water, a fence or a
     building a few tiles to the right: a row of five open tiles and then a solid one. */
  let spot = null;
  for (let y = 2; y < W.H - 2 && !spot; y++) for (let x = 2; x < W.W - 8 && !spot; x++) {
    const open = i => !W.isSolid(x + i, y) && !W.isSolid(x + i, y - 1) && !W.isSolid(x + i, y + 1) &&
                      !W.buildingUnder({ tx: x + i, ty: y, px: (x + i) * TILE, py: y * TILE });
    if ([0, 1, 2, 3, 4].every(open) && W.isSolid(x + 5, y) && W.isSolid(x + 5, y - 1) && W.isSolid(x + 5, y + 1)) spot = { x, y };
  }
  ok(spot, 'there is somewhere to kick a ball against a wall');
  if (spot) {
    const B = T._ball, wallX = (spot.x + 5) * TILE;
    L.give('ball', 1);
    at(spot.x * TILE + 16, spot.y * TILE + 4); me.dir = 'right';
    ok(LG.pockets.use('ball') && L.state.out.ball && L.count('ball') === 1, 'playing with the ball puts it down and keeps it yours');
    ok(!T._blocked(B.px, B.py) && B.px > me.px, 'in front of you, clear of any wall');
    ok(/title="Pick up the ball"/.test(sandbox.document.getElementById('inv').innerHTML), 'its pill now picks it up');

    // Walking into it kicks it the way you're walking, once (after a moment: not as it's put down).
    for (let i = 0; i < 15; i++) frame(0, 0);
    at(B.px - 12, B.py - 8);
    frame(132, 0);
    const v1 = B.vx;
    ok(v1 > 300 && Math.abs(B.vy) < 1e-9, 'walking into the ball kicks it the way you are walking');
    frame(132, 0); frame(132, 0);
    ok(B.vx <= v1, 'and walking on into it straight away does not kick it again');
    me.vx = me.vy = 0;

    // It flies at the wall, bounces off softly, and never goes into it or shakes.
    let inside = false, maxX = 0, turned = 0, lastSign = 1;
    for (let i = 0; i < 600; i++) {
      T.update(1 / 60);
      if (T._blocked(B.px, B.py) || B.px + 6 > wallX) inside = true;
      maxX = Math.max(maxX, B.px);
      const sg = Math.sign(B.vx);
      if (sg && sg !== lastSign) { turned++; lastSign = sg; }
    }
    ok(!inside, 'a kicked ball never goes into the wall');
    ok(turned <= 1, 'it bounces off the wall at most once, and does not rattle against it');
    ok(B.vx === 0 && B.vy === 0, 'and comes to rest');

    // Pinned against the wall, walking into it over and over doesn't make it judder.
    B.px = wallX - 6.5; B.py = spot.y * TILE + 16; B.vx = B.vy = 0; B.cool = 0;
    ok(!T._blocked(B.px, B.py), '(the ball is right up against the wall)');
    let moved = 0;
    for (let i = 0; i < 240; i++) {
      at(B.px - 12, B.py - 8);
      const x0 = B.px;
      frame(210, 0);
      moved = Math.max(moved, Math.abs(B.px - x0), Math.abs(B.vx));
    }
    ok(moved === 0 && !T._blocked(B.px, B.py), 'a ball against a wall stays put however often you walk into it');
    // Walking into it slantwise slides it along the wall instead.
    at(B.px - 9, B.py - 8 - 5);
    frame(150, 150);
    ok(B.vx === 0 && B.vy > 0, 'and a kick at a slant slides it along the wall');
    for (let i = 0; i < 300; i++) T.update(1 / 60);
    ok(!T._blocked(B.px, B.py), 'without going into anything');

    // Picking it up: only from beside it.
    at(B.px - 200, B.py);
    ok(!LG.pockets.use('ball') && L.state.out.ball, 'you can\'t pick the ball up from across the green');
    at(B.px, B.py - 8);
    ok(T.nearBall(me) && LG.pockets.use('ball') && !L.state.out.ball && L.count('ball') === 1, 'but can from beside it');
    LG.pockets.use('ball');
    L.take('ball', 1);
    ok(!L.state.out.ball, 'handing the ball over takes it out of play');
  }

  // The kite: only in a wind, only outside, and it follows you.
  const sky = { w: LG.time.weather, left: LG.time.weatherLeft };
  L.give('kite', 1);
  const outside = spot ? { x: spot.x * TILE + 16, y: spot.y * TILE + 16 } : { x: was.x, y: was.y };
  at(outside.x, outside.y);
  LG.time.setWeather('clear', 1);
  ok(!T.windy() && !LG.pockets.use('kite') && !L.state.out.kite, 'no kite flies on a still day');
  LG.time.setWeather('wind', 1);
  const room = W.buildings[0];
  at((room.x + 2) * TILE, (room.y + 2) * TILE);
  if (W.buildingUnder(me)) ok(!LG.pockets.use('kite') && !L.state.out.kite, 'nor indoors');
  at(outside.x, outside.y);
  ok(T.windy() && LG.pockets.use('kite') && L.state.out.kite && L.count('kite') === 1, 'but in a high wind it goes up');
  for (let i = 0; i < 240; i++) T.update(1 / 60);
  ok(T._kite.y < me.py - 60 && T._kite.x > me.px, 'and hangs downwind, above you');
  at(outside.x - 64, outside.y);
  for (let i = 0; i < 240; i++) T.update(1 / 60);
  ok(T._kite.x > me.px && T._kite.x < me.px + 120, 'and follows you when you move');
  LG.time.setWeather('clear', 1);
  T.update(1 / 60);
  ok(!L.state.out.kite && L.count('kite') === 1, 'when the wind drops it comes down, back to your pockets');
  L.take('kite', 1);
  LG.time.setWeather(sky.w, sky.left);
  at(was.x, was.y); me.dir = was.dir; me.vx = me.vy = 0;
}

section('lights');
{
  const L = LG.ledger;
  ['candle', 'lantern'].forEach(k => L.take(k, L.count(k)));
  ok(LG.pockets.glow() === 0, 'nothing lit, no light');
  L.give('candle', 1); L.give('lantern', 1);
  ok(LG.pockets.use('candle') && L.state.lit.candle && L.count('candle') === 1, 'lighting a candle keeps it, lit');
  ok(LG.pockets.glow() === LG.ITEMS.candle.glow, 'and it lights the dark around you');
  LG.pockets.use('lantern');
  ok(LG.pockets.glow() === LG.ITEMS.lantern.glow && LG.ITEMS.lantern.glow > LG.ITEMS.candle.glow,
     'a lantern as well reaches further than the candle alone');
  const said = LG.itemSaid('lantern', LG.config.settings.lang, true);
  ok(LG.dialogue._debugPrompt(npcs[0], null).indexOf('They are carrying, lit: ') !== -1,
     'villagers can see you have a light burning');
  ok(LG.pockets.use('lantern') && !L.state.lit.lantern && LG.pockets.glow() === LG.ITEMS.candle.glow, 'and it can be put out');
  L.take('candle', 1);
  ok(!L.state.lit.candle && LG.pockets.glow() === 0, 'handing over a lit candle puts it out of your hands');
  L.take('lantern', 1);

  const lights = Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].use === 'light');
  ok(lights.length === 3 && lights.every(k => LG.ITEMS[k].glow > 0), 'three lights, each with a reach');
  ok(LG.world.lamps().length >= 1 && LG.world.lamps().every(l => l.r > 0), 'and the street lamp has one too');
  ['ru', 'fr', 'es', 'pl', 'ar'].forEach(lang => {
    ok(lights.every(k => LG.LIT[lang][LG.ITEMS[k].g[lang]]), 'every light has a form of "(lit)" in ' + lang);
  });
  ok(LG.litMark('lantern', 'ru') === '(зажжён)' && LG.litMark('candle', 'ru') === '(зажжена)' &&
     LG.litMark('candle', 'ar') === '(مضاءة)' && LG.litMark('lantern', 'ar') === '(مضاء)',
     'and it agrees with the light');

  /* Drawing the night with a light in hand works even with no real canvas to cut it from. */
  let threw = null;
  try { LG.sky.draw(ctx2d, 800, 600, [], 1, [{ x: 400, y: 300, r: 160 }, { x: 500, y: 300, r: 144 }]); } catch (e) { threw = e; }
  ok(!threw, 'the sky draws with a light in it' + (threw ? ': ' + threw.message : ''));
}

section('instruments');
{
  const L = LG.ledger;
  const played = Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].use === 'play');
  ok(['drum', 'violin', 'guitar', 'bell'].every(k => played.indexOf(k) !== -1), 'the drum, violin, guitar and bell can be played');
  const bad = played.filter(k => !LG.sound.known(LG.ITEMS[k].gm, LG.ITEMS[k].note));
  ok(!bad.length, 'each names a real soundfont instrument and note' + (bad.length ? ': not ' + bad.join(', ') : ''));
  ok(LG.sound.INSTRUMENTS.length === 128 && !LG.sound.known('violn', 'A4') && !LG.sound.known('violin', 'H4'),
     'and a misspelt instrument or note is caught');
  ok(!LG.sound.play('violin', 'A4'), 'with no Web Audio, playing is quietly nothing');
  ok(/^https:\/\/cdn\.jsdelivr\.net\/gh\/gleitz\/midi-js-soundfonts@[0-9a-f]{40}\/FluidR3_GM\/violin-mp3\/A4\.mp3$/
       .test(LG.sound.url('violin', 'A4')), 'notes come from the soundfont, pinned to one commit');

  /* Balancing: a quiet held note and a loud short one come out at the same loudness, and nothing clips. */
  const fake = (len, at) => ({ length: len, numberOfChannels: 1, sampleRate: 1000,
                               getChannelData: () => Float32Array.from({ length: len }, (_, i) => at(i)) });
  const held = fake(3000, i => 0.05 * Math.sin(i)), hit = fake(3000, i => i < 100 ? 0.4 * Math.sin(i) * (1 - i / 100) : 0);
  const loudness = (b, g) => { const d = b.getChannelData(0); let m = 0;
    for (let i = 0; i + 400 <= d.length; i += 50) { let s = 0; for (let j = i; j < i + 400; j++) s += d[j] * d[j]; m = Math.max(m, s / 400); }
    return Math.sqrt(m) * g; };
  const gh = LG.sound.balance(held), gk = LG.sound.balance(hit);
  ok(Math.abs(loudness(held, gh) - loudness(hit, gk)) < 0.005,
     'a quiet held note and a short loud one are brought to the same loudness');
  ok(gh * 0.05 <= 0.9 + 1e-9 && gk * 0.4 <= 0.9 + 1e-9, 'without either clipping');

  // Someone right beside you hears it; someone across the map doesn't.
  const near = npcs[0], far = npcs[1], me = LG.village.player;
  const at = { nx: near.px, ny: near.py, fx: far.px, fy: far.py };
  near.px = me.px + 32; near.py = me.py;
  far.px = me.px + 32 * 40; far.py = me.py;
  const n0 = L.count('violin');
  L.give('violin', 1);
  const heard = n => (n.memory || []).some(m => m.text.indexOf('play a violin') !== -1);
  ok(LG.pockets.use('violin') && L.count('violin') === n0 + 1, 'playing the violin keeps it');
  ok(heard(near) && !heard(far), 'a villager beside you hears it, and one far off does not');
  L.give('bell', 1);
  LG.pockets.use('bell');
  ok((near.memory || []).some(m => m.text.indexOf('ring a bell') !== -1), 'a bell is rung, not played');
  L.take('violin', 1); L.take('bell', 1);
  near.px = at.nx; near.py = at.ny; far.px = at.fx; far.py = at.fy;
}

section('fishing at the pond');
{
  const L = LG.ledger, F = LG.fishing, W = LG.world, me = LG.village.player;
  const was = { x: me.px, y: me.py };
  const at = (x, y) => { me.px = x; me.py = y; me.tx = (x / 32) | 0; me.ty = (y / 32) | 0; };
  const caught = LG.CATCHES.map(c => c.id);
  ok(caught.length >= 18 && caught.every(k => LG.ITEMS[k]), 'many kinds of thing bite, each a real item');
  ok(['robot_fish', 'shrimp', 'copepod'].every(k => caught.indexOf(k) !== -1),
     'among them a robot fish, shrimp and a copepod');
  ok(['saury', 'sea_slug', 'squid', 'pufferfish'].every(k => !LG.ITEMS[k]), 'and nothing out of the sea');
  ok(caught.every(k => LG.ITEMS[k].tags.join() === 'catch'),
     'tagged only as a catch, so the errand generator never picks one');
  ok(caught.every(k => Object.keys(LG.LANGUAGES).every(l => l === 'en' || LG.ITEMS[k][l])),
     'and each has a name in every language');
  ok(['cast', 'reelIn', 'tooSoon', 'gotAway', 'landed'].every(k =>
       Object.keys(LG.LANGUAGES).every(l => LG.TXN[k][l])), 'what happens at the water is told in every language');
  ok(['day', 'night'].every(h => LG.CATCHES.some(c => c.when === h)) &&
     LG.CATCHES.every(c => c.weight > 0 && c.bite > 0), 'some bite by day, some by night, and each lets go in time');

  // Stand on the bank, just above the pond's top edge.
  let bank = null;
  for (let y = 60; y < 80 && !bank; y++) for (let x = 4; x < 21 && !bank; x++)
    if (W.get(x, y) === W.T.WATER && W.isWalkable(x, y - 1) && !W.buildingAt(x, y - 1)) bank = { x, y: y - 1 };
  ok(!!bank, 'the pond has a bank to stand on');
  at((bank.x + 0.5) * 32, (bank.y + 0.5) * 32);
  const rods = L.count('fishing_rod');
  L.take('fishing_rod', rods);
  ok(F.stopped() === 'rod' && !F.cast(), 'no casting without a rod');
  L.give('fishing_rod', 1);
  ok(F.canCast() && F.cast() && F.out() && F.phase === 'wait', 'with one, you cast and wait');
  ok(!F.canCast(), 'and you cannot cast a second line');
  ok(F.pull() && !F.out(), 'pulling back before anything bites comes up empty');
  ok(!caught.some(k => L.count(k) > 0), 'with nothing in your pockets for it');

  const before = caught.reduce((n, k) => n + L.count(k), 0);
  F.cast(); F._debugNibbles(1);
  F._debugSkip(); F.tick(0.01);
  ok(F.phase === 'nibble', 'a nibble shakes the float first');
  F._debugSkip(); F.tick(0.01);
  ok(F.phase === 'wait', 'then it settles again');
  F._debugSkip(); F.tick(0.01);
  ok(F.phase === 'bite', 'until something takes the bait');
  const near = npcs[0], np = { x: near.px, y: near.py };
  near.px = me.px + 64; near.py = me.py;
  ok(F.pull() && caught.reduce((n, k) => n + L.count(k), 0) === before + 1, 'pulling back while it is under lands it');
  ok((near.memory || []).some(m => /pull .* out of the water/.test(m.text)) || !!W.buildingUnder(near),
     'and a villager standing by saw it');
  near.px = np.x; near.py = np.y;

  F.cast(); F._debugNibbles(0); F._debugSkip(); F.tick(0.01);
  ok(F.phase === 'bite', 'another bite');
  F.tick(0.01, true); F._debugSkip(); F.tick(5, true);
  ok(F.phase === 'bite', 'which waits while a panel is open');
  F._debugSkip(); F.tick(0.01);
  ok(!F.out(), 'but left under too long, it gets away');

  F.cast();
  at(me.px + 20, me.py);
  F.tick(0.01);
  ok(!F.out(), 'walking off reels the line in');

  /* What bites depends on the hour. */
  const pool = night => { const was = LG.time.isNight; LG.time.isNight = () => night;
    const seen = new Set(); for (let i = 0; i < 400; i++) seen.add(F.pick().id);
    LG.time.isNight = was; return seen; };
  const day = pool(false), dark = pool(true);
  ok(!day.has('eel') && !day.has('knifefish') && dark.has('eel'), 'eels come out at night');
  ok(!dark.has('trout') && day.has('trout'), 'and the trout keep to the day');

  /* The season shifts the odds, but never shuts anything out. */
  const c = id => LG.CATCHES.find(x => x.id === id);
  ok(F.odds(c('tilapia'), 'summer', 'day') > 10 * F.odds(c('tilapia'), 'winter', 'day'),
     'tilapia bite far better in summer than in winter');
  ok(F.odds(c('eel'), 'autumn', 'night') > F.odds(c('eel'), 'summer', 'night'), 'the eels run in autumn');
  ok(F.odds(c('pike'), 'winter', 'day') > F.odds(c('pike'), 'summer', 'day'), 'and pike feed through the cold');
  ok(F.odds(c('robot_fish'), 'winter', 'day') === c('robot_fish').weight, 'a catch with no seasons is the same all year');
  ok(LG.CATCHES.every(x => !x.seasons || Object.keys(x.seasons).every(k =>
       LG.time.SEASONS.some(z => z.id === k) && x.seasons[k] > 0)),
     'every season named is a real one, and none takes a catch to nothing');
  const inWinter = () => { const was = [LG.time.season, LG.time.isNight];
    LG.time.season = () => ({ id: 'winter' }); LG.time.isNight = () => false;
    const seen = new Set(); for (let i = 0; i < 4000; i++) seen.add(F.pick().id);
    [LG.time.season, LG.time.isNight] = was; return seen; };
  ok(inWinter().has('tilapia'), 'so a tilapia can still turn up in winter, now and then');

  ok(LG.RECIPES.some(r => r.needs.tilapia && r.makes === 'grilled_fish'), 'a tilapia grills');
  const yuri = LG.NPCS.find(d => d.id === 'yuri');
  ok(yuri.sells.some(w => w.i === 'fishing_rod') && yuri.buysTags.indexOf('catch') !== -1,
     'the fisherman sells rods and buys what you catch');
  caught.forEach(k => L.take(k, L.count(k)));
  L.take('fishing_rod', L.count('fishing_rod')); L.give('fishing_rod', rods);
  at(was.x, was.y);
}

section('eating out of a container leaves the container');
{
  const L = LG.ledger;
  const contained = /\b(jar|jug|cup|mug|bowl|bottle|plate) of\b/;
  const eaten = Object.keys(LG.ITEMS).filter(k => LG.ITEMS[k].use === 'eat' || LG.ITEMS[k].use === 'drink');
  const missing = eaten.filter(k => contained.test(LG.ITEMS[k].full) && !LG.ITEMS[k].leaves);
  ok(!missing.length, 'everything served in something says what it leaves' +
     (missing.length ? ': not ' + missing.join(', ') : ''));
  ok(eaten.every(k => !LG.ITEMS[k].leaves || (LG.ITEMS[LG.ITEMS[k].leaves] && !LG.ITEMS[LG.ITEMS[k].leaves].use)),
     'and what it leaves is a real, empty thing');
  // Never one the errand wants: that would rightly be refused.
  eaten.filter(k => LG.ITEMS[k].leaves && !chainItem[k]).slice(0, 4).forEach(k => {
    const box = LG.ITEMS[k].leaves, had = L.count(box), n0 = L.count(k);
    L.give(k, 1);
    ok(LG.pockets.use(k) && L.count(k) === n0 && L.count(box) === had + 1,
       LG.ITEMS[k].full + ' leaves ' + LG.ITEMS[box].full.replace(/^an? (empty )?/, 'the '));
    L.take(box, 1);
  });
}

/* -------------------------------------------------------- one sale, rung twice
   Regression test for a real bug found in a session log: a villager
   flagged a sale as complete on the turn they merely agreed to a price,
   then flagged it again on the next turn when the player naturally held
   out payment in response -- resulting in double the goods and double
   the payment. A repeat on the immediately following turn should be
   treated as one sale counted twice; a repeat later should be treated
   as a genuine second purchase. */
section('the same sale does not go through twice');
{
  LG.time.start(LG.time.day, 0.5);
  const who = npcs.find(n => (n.def.sells || []).some(w => !chainItem[w.i]));
  ok(!!who, 'somebody in the village keeps a stall');
  if (who) {
    const ware = who.def.sells.find(w => !chainItem[w.i]);
    who.till = []; who.sold = {}; who.stock = {};
    LG.ledger.state.inv.coins = 20;
    const held = () => LG.ledger.count(ware.i);
    const purse = () => LG.ledger.count('coins');

    who.turns = 1;
    ok(LG.trade.commerce(who, 'sell', ware.i, ware.p), 'the sale goes through');
    const after = purse(), got = held();

    who.turns = 2;                                   // the very next turn
    ok(LG.trade.commerce(who, 'sell', ware.i, ware.p) === false,
       'and the same one on the next turn is refused');
    ok(purse() === after && held() === got, 'nothing was taken and nothing handed over');
    ok(who.till[who.till.length - 1].failed, 'and the refusal is in the till where they can read it');

    who.turns = 9;                                   // later, on purpose
    ok(LG.trade.commerce(who, 'sell', ware.i, ware.p), 'wanting another one later still works');
    ok(held() === got + 1, 'and they have two of them now');

    /* Verifies the villager's held-stock summary includes the count --
       without it, the till could log two sales while the stock summary
       named only one object, i.e. under-reporting the total held. */
    const v = LG.view.of(who, 'player');
    const entry = v.trade.sold.find(it => it.id === ware.i);
    ok(entry && entry.n === 2, 'the returnable record counts them');
    ok(LG.dialogue._debugPrompt(who, null).indexOf('2 \u00d7 ' + LG.ITEMS[ware.i].en) !== -1,
       'and the prompt says two, not one');

    ok(LG.trade.commerce(who, 'buy', ware.i, ware.p), 'one of them can be handed back');
    ok(held() === got, 'and only one went back');
    ok(LG.view.of(who, 'player').trade.sold.find(it => it.id === ware.i).n === 1,
       'leaving one still returnable');
  }
}

/* ------------------------------------------------------------- a spent errand
   A completed trade has to stop being reflected as the villager's
   active goal. Previously, only the "deal" block (rendered solely into
   the player-facing prompt) updated on trade completion -- the calls
   that decide where a villager walks and what they say to other
   villagers kept using the stale pre-trade goal and stale facts, even
   after the trade completed. */
section('a finished errand stops being what they want');
{
  const lk = plan.links[plan.links.length - 1];       // deepest link -- completing it doesn't disturb any other link's chain
  const who = npcs.find(n => n.def.id === lk.npcId);
  ok(!!who, 'the deepest link belongs to somebody in the village');
  if (who) {
    const role = plan.roles[who.def.id];
    const before = LG.view.of(who, 'player').goal;
    const mine = who.facts.filter(id => {
      const f = plan.facts[id];
      return f && f.link === role.link && f.type !== 'opinion';
    });
    ok(mine.length > 0, who.def.name + ' holds the facts of their own link');

    LG.ledger.give(lk.wants, lk.wantsCount || 1);
    LG.game.doTrade(who, role.trade);

    const after = LG.view.of(who, 'player').goal;
    ok(who.tradeDone, 'the trade completed');
    ok(after !== before, 'and what they are about has changed with it');
    ok(after.indexOf('Your own work') === 0,
       'they are a villager with a job again, not one still wanting it');
    ok(mine.every(id => who.facts.indexOf(id) === -1),
       'the facts of the spent link are gone from what they know');
    ok(who.memory.some(m => m.text.indexOf('That is done with') !== -1),
       'and they remember doing it, so it is theirs to pass on');

    /* Confirms the updated goal reaches the two calls (chat, intent)
       that previously had no way to see it. */
    ok(LG.view.of(who, 'chat').goal === after, 'the chatter call sees it too');
    ok(LG.view.of(who, 'intent').goal === after, 'and so does the one that walks them about');
  }
}

/* ------------------------------------------------------------ the reply schema
   The prompt's field list and the JSON Schema are both derived from one
   shared array, so what's worth checking is that they stay consistent:
   every field named in the prompt must also be enforced by the schema.
   Also checks the schema-support gate: a model that hasn't been probed
   must read as "unsupported," since sending a schema to a provider that
   can't accept one fails the whole request rather than being silently
   ignored. */
section('the prompt and the schema are the same list');
{
  const n = npcs[0];
  const built = LG.dialogue._debugReply(n, null);
  ok(typeof built.text === 'string' && built.text.length > 0, 'a prompt came back');
  ok(LG.dialogue._debugPrompt(n, null) === built.text,
     'and the string-returning wrapper is the same text');

  const sc = built.schema;
  ok(sc && sc.type === 'object', 'a schema came back');
  ok(sc.additionalProperties === false, 'closed to fields nobody asked for');

  // Parses out the field names actually shown in the "# Reply format" block.
  const block = built.text.split('# Reply format')[1].split('}')[0];
  const shown = [];
  block.replace(/^ {2}"([a-z]+)":/gm, (m, k) => { shown.push(k); return m; });
  ok(shown.length >= 6, 'the reply block names its fields');
  ok(shown.every(k => k in sc.properties), 'every field shown is a field typed');
  ok(shown.every(k => sc.required.indexOf(k) !== -1), 'and every one is required');
  ok(Object.keys(sc.properties).every(k => shown.indexOf(k) !== -1),
     'and nothing is typed that the villager was never shown');

  ok(sc.properties.understood.enum.join() === 'full,partial,none', 'understood is an enum');
  ok(sc.properties.action.enum.indexOf('none') !== -1, 'action can always be none');
  const nullable = k => [].concat(sc.properties[k].type).indexOf('null') !== -1;
  ok(nullable('remember'), 'the optional fields are nullable rather than absent');
  ok(!nullable('say') && !nullable('translation'), 'and the ones that always come are not');
}

section('a model nobody has looked up gets no schema');
{
  ok(LG.llm.schemaOK({ model: 'nobody/never-heard-of-it' }) === false,
     'unknown reads as no');
  ok(LG.llm.schemaOK({ model: 'deepseek/deepseek-v4.1-flash' }) === false,
     'and so does a real model that has not been probed in this session');
}

/* The system prompt goes out cut where buildReply's core and stable half
   end, with a cache breakpoint at each cut -- and the blocks put back
   together are exactly the prompt the villager was always shown. fetch
   is swapped for one that records each request body, so nothing leaves
   the sandbox. */
async function promptCached() {
  section('the part of the prompt that stays put is marked for caching');

  const n = npcs[0];
  const built = LG.dialogue._debugReply(n, null);
  const sent = [];
  const realFetch = sandbox.fetch, audit = LG.llm.audit;
  sandbox.fetch = async (url, init) => {
    // no body: a lookup. Per-provider listings say which providers take a schema...
    if ((!init || !init.body) && url.indexOf('/endpoints') !== -1)
      return { ok: true, json: async () => ({ data: { endpoints: [
        { supported_parameters: ['structured_outputs'],
          pricing: { prompt: '0.0000001', completion: '0.0000004' } }] } }) };
    // ...and the model list gives the price cap
    if (!init || !init.body) return { ok: true, json: async () => ({ data: [
      { id: 'deepseek/deepseek-v4.1-flash', supported_parameters: ['structured_outputs'] }] }) };
    sent.push({ url: url, body: JSON.parse(init.body) });
    const reply = '{"say": "Hm."}';
    return { ok: true, status: 200, json: async () => ({
      choices: [{ message: { content: reply }, finish_reason: 'stop' }] }) };
  };
  LG.llm.audit = false;
  const msgs = [{ role: 'user', content: 'hello' }];
  const opts = { cachePrefixes: [built.core, built.stable], session: 'npc-' + n.id };
  const model = { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash' };
  try {
    await LG.llm.probe(model);
    await LG.llm.speak(model, built.text, msgs, null, opts);
    await LG.llm.speak(model, built.text, msgs, null);
    await LG.llm.gloss(model, 'Hm.', { langName: 'Japanese' });
    const me = { name: 'Ana', job: 'baker', persona: 'Brisk.' };
    const them = { name: 'Bo', job: 'smith', persona: 'Slow.' };
    const chat = { me: me, them: them, held: ['the well is dry'], langName: 'Japanese',
                   session: 'chat-ana' };
    // the real one: villagersTalking() below stubs LG.llm.converse for good
    await realConverse(model, Object.assign({}, chat, { transcript: [], when: 'Morning.' }));
    await realConverse(model, Object.assign({}, chat, { when: '', closing: true,
      transcript: [{ who: 'Ana', say: 'Hm.' }, { who: 'Bo', say: 'Mm.' }] }));
  } finally {
    sandbox.fetch = realFetch;
    LG.llm.audit = audit;
  }

  const api = sent.filter(r => r.url.indexOf('openrouter.ai/api/v1/chat') !== -1);
  ok(api.length === 5, 'five requests went out');
  if (api.length !== 5) return;
  const o = api[0].body, plain = api[1].body;

  ok(built.stable.indexOf(built.core) === 0 && built.core.length < built.stable.length &&
     built.text.indexOf(built.stable) === 0 && built.stable.length < built.text.length,
     'the core leads the stable half, which leads the prompt');
  ok(built.core.indexOf('# Reply format') === -1 &&
     built.stable.slice(built.core.length).indexOf('# Reply format') !== -1,
     'and the cut between core and stable is the reply format');
  const marked = b => !!b.cache_control && b.cache_control.type === 'ephemeral';
  const sys = o.messages[0];
  ok(sys.role === 'system' && Array.isArray(sys.content) && sys.content.length === 3,
     'the system prompt goes as three blocks in the system message');
  ok(sys.content[0].text === built.core && marked(sys.content[0]),
     'the first is the core, marked for caching');
  ok(sys.content[0].text + sys.content[1].text === built.stable && marked(sys.content[1]),
     'the second runs on to the end of the stable half, also marked');
  ok(!sys.content[2].cache_control, 'the part that changes turn to turn is not');
  ok(sys.content.map(b => b.text).join('') === built.text,
     'and together they are the prompt, byte for byte');
  ok(o.session_id === 'npc-' + n.id, 'and the conversation carries a session id');

  ok(plain.messages[0].content === built.text && !('session_id' in plain),
     'with no prefix given, the system prompt goes as a plain string');

  ok(api[2].body.session_id === 'helper-gloss',
     'a helper call with no session of its own gets one for its kind of job');
  const t0 = api[3].body, t2 = api[4].body;
  ok(t0.session_id === 'chat-ana' && t2.session_id === 'chat-ana',
     'a villager-to-villager turn carries the speaker\u2019s session');
  const p0 = t0.messages[1].content, p2 = t2.messages[1].content;
  const lead = p0.slice(0, p0.indexOf('Morning.'));
  ok(lead.length > 0 && p2.indexOf(lead) === 0 && lead.indexOf('Reply with only a JSON object') !== -1,
     'and the same speaker\u2019s turns share everything up to the time, instructions included');

  const fmt = b => b.response_format && b.response_format.json_schema;
  ok(!fmt(o) && !(o.provider && o.provider.require_parameters),
     'a call that asks for no schema sends none');
  const g = fmt(api[2].body), c = fmt(t0);
  ok(g && g.strict && g.schema.required.join() === 'translation' &&
     g.schema.additionalProperties === false,
     'a helper call on a model that takes a schema sends a strict one');
  ok(c && c.schema.required.join() === 'say,translation' &&
     /in Japanese/.test(c.schema.properties.say.description),
     'and each field says what goes in it, not just its type');
  ok(api[2].body.provider.require_parameters === true && t0.provider.require_parameters === true,
     'and the request only goes to a provider that will honour it');

  /* No provider OpenRouter may use takes the schema after all: the call
     still goes through, without one, and the model stops getting one. */
  const fussy = { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash',
                  helper: 'x/fussy' };
  const tries = [];
  sandbox.fetch = async (url, init) => {
    if (!init || !init.body)
      return { ok: true, json: async () => ({ data: { endpoints: [
        { supported_parameters: ['structured_outputs'], pricing: { prompt: '0', completion: '0' } }] } }) };
    const body = JSON.parse(init.body);
    tries.push(body);
    if (body.response_format)
      return { ok: false, status: 404, text: async () => 'No endpoints found' };
    return { ok: true, status: 200, json: async () => ({
      choices: [{ message: { content: '{"translation": "Hm."}' }, finish_reason: 'stop' }] }) };
  };
  LG.llm.audit = false;
  let got;
  try {
    await LG.llm.probe(fussy);
    ok(LG.llm.schemaOK({ model: 'x/fussy', fast: true }),
       'a model whose providers take a schema reads as taking one');
    got = await LG.llm.gloss(fussy, 'Hm.', { langName: 'Japanese' });
  } finally {
    sandbox.fetch = realFetch;
    LG.llm.audit = audit;
  }
  ok(tries.length === 2 && tries[0].response_format && !tries[1].response_format,
     'turned away with a schema, the call is asked again without one');
  ok(got && got.translation === 'Hm.', 'and its answer comes back as usual');
  ok(!LG.llm.schemaOK({ model: 'x/fussy', fast: true }),
     'and that model gets no schema from then on');
}

/* ---------------------------------------------------------- old providers
   Anthropic and Logfare were once providers, each with its own stored
   key; a browser that last saved with one must not carry that key or
   its model ids over to OpenRouter, but keeps an OpenRouter key it had.
   Run in fresh sandboxes so the settings panel's saves can't disturb
   the main village. */
async function oldProviders() {
  section('settings saved under a provider that is gone');
  const load = stored => {
    const kept = { 'lg-settings': JSON.stringify(stored) };
    const sb = makeSandbox(kept);
    for (const f of files) {
      vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
    }
    sb.LG.game.init();
    sb.LG.actors.thoughts = false;
    return { sb, kept, set: sb.LG.config.settings };
  };
  const MAIN = LG.llm.MODELS[0].id;

  let g = load({ provider: 'anthropic', apiKey: 'sk-ant-not-real',
                 model: 'claude-sonnet-5', helper: 'claude-haiku-4-5',
                 showTranslation: true, npcChatter: false,
                 voiceQuality: 'any', voiceSpeed: 'fast' });
  ok(g.set.apiKey === '', 'an Anthropic key is dropped, not sent to OpenRouter');
  ok(g.set.model === MAIN && g.set.helper === '', 'and the models are the defaults');
  ok(['provider', 'keys', 'showTranslation', 'npcChatter', 'voiceQuality', 'voiceSpeed'].every(k => !(k in g.set)),
     'and the settings that are no longer choices are dropped, not carried along');

  g = load({ provider: 'logfare', apiKey: 'lf-not-real', model: 'logfare/auto', helper: 'logfare/auto',
             keys: { openrouter: '', logfare: 'lf-not-real' } });
  ok(g.set.apiKey === '' && g.set.model === MAIN && g.set.helper === '', 'the same goes for Logfare');

  g = load({ provider: 'logfare', apiKey: 'lf-not-real', model: 'logfare/auto', helper: '',
             keys: { openrouter: 'or-not-real', logfare: 'lf-not-real' } });
  ok(g.set.apiKey === 'or-not-real' && g.set.model === MAIN,
     'but an OpenRouter key stored alongside is picked up');

  g = load({ provider: 'openrouter', apiKey: 'or-not-real', model: 'some/model', helper: 'some/helper',
             keys: { openrouter: 'or-not-real', logfare: 'lf-not-real' } });
  ok(g.set.apiKey === 'or-not-real' && g.set.model === 'some/model' && g.set.helper === 'some/helper',
     'and an OpenRouter setup is left as it was');

  const el = id => g.sb.document.getElementById(id);
  g.sb.LG.llm.validate = async () => true;           // nothing is sent
  g.sb.LG.settingsPanel.open(false);
  ok(el('setKey').value === 'or-not-real', 'its key is in the settings panel');
  el('setKey').value = 'or-new';
  const seedBefore = g.sb.LG.village.plan.seed;
  await el('setSave').onclick({ type: 'click' });    // a real click hands the handler its event
  ok(g.sb.LG.village.plan.seed === seedBefore, 'and Save keeps the village you are in');
  const stored = JSON.parse(g.kept['lg-settings']);
  ok(g.set.apiKey === 'or-new' && stored.apiKey === 'or-new' && !('keys' in stored) && !('provider' in stored),
     'saving stores the new key, and nothing of the old providers');
}

/* Under the log server, .env decides the models on every load: left
   blank there, they are the defaults, whatever this browser last used.
   Each case is a fresh sandbox served over http, whose fetch plays the
   log server's /env. */
async function envDecidesTheModels() {
  section('under the log server, .env decides the models');
  const MAIN = LG.llm.MODELS[0].id, HELPER = LG.llm.HELPERS[0].id;
  async function load(stored, env) {
    const kept = { 'lg-settings': JSON.stringify(stored) };
    const sb = makeSandbox(kept);
    sb.location = { protocol: 'http:', origin: 'http://localhost:8787' };
    sb.fetch = async url => {
      if (url !== '/env') throw new Error('no network in the smoke test');
      return { ok: true, json: async () => Object.assign({
        openrouterKey: '', ttsKey: '',
        model: '', helper: '', lang: '', level: '' }, env) };
    };
    for (const f of files) {
      vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
    }
    sb.LG.game.init();
    sb.LG.actors.thoughts = false;
    await new Promise(r => setTimeout(r, 0));          // /env has answered
    return { sb, set: sb.LG.config.settings, kept };
  }
  const stale = { model: 'old/main', helper: 'old/helper' };
  const keyed = Object.assign({ apiKey: 'or-stored' }, stale);

  let g = await load(keyed, { openrouterKey: 'or-env' });
  ok(g.set.model === MAIN && g.set.helper === '',
     'blank in .env, a browser that last used other models is back on the defaults');
  ok(g.sb.LG.llm.helperModel(g.sb.LG.config.llm()) === HELPER, 'the helper being the default one');
  ok(JSON.parse(g.kept['lg-settings']).model === MAIN, 'and that is what it now has stored');

  g = await load(keyed, { openrouterKey: 'or-env', model: 'env/main', helper: 'env/helper' });
  ok(g.set.model === 'env/main' && g.set.helper === 'env/helper', 'set in .env, they are the ones used');

  g = await load(stale, {});
  const el = id => g.sb.document.getElementById(id);
  ok(el('settings').classList.contains('open') && el('setModel').value === MAIN && el('setHelper').value === HELPER,
     'with no key anywhere, the front door offers the defaults too');
}

/* One click listener for every blurred gloss, wherever it was rendered,
   rather than handlers re-attached each time a box is redrawn. */
function glossesClearWhenClicked() {
  section('a blurred gloss clears when clicked, wherever it is');
  const s6 = makeSandbox({});
  const clicks = [];
  s6.document.addEventListener = (type, fn) => { if (type === 'click') clicks.push(fn); };
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s6, { filename: f });
  }
  s6.LG.game.init();
  s6.LG.actors.thoughts = false;
  const blurred = s6.document.createElement('span');
  blurred.classList.add('hidden-tr');
  const click = target => clicks.forEach(fn => fn({ target: target }));
  click({ closest: sel => sel === '.hidden-tr' ? blurred : null });
  ok(clicks.length === 1 && !blurred.classList.contains('hidden-tr'), 'one listener on the page clears it');
  blurred.classList.add('hidden-tr');
  click({ closest: () => null });
  ok(blurred.classList.contains('hidden-tr'), 'and a click anywhere else leaves it be');
}

/* ---------------------------------------------------------- The decision model, always
   Every movement decision goes to the decision model's decisions endpoint,
   with nothing to switch on first. Its own sandbox, since villagersTalking
   has already stubbed out LG.llm.intent in the main one. */
async function decisionModelPicksThePlace() {
  section('the decision model decides where a villager goes');
  const s4 = makeSandbox({});
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s4, { filename: f });
  }
  const sent = [];
  let answers = { go: { choice: 'the bakery' } };
  s4.fetch = async (url, init) => {
    // no body: OpenRouter's model list, looked up for its price cap
    if (!init || !init.body) return { ok: true, json: async () => ({ data: [] }) };
    const body = JSON.parse(init.body);
    sent.push({ url: url, body: body });
    if (url.indexOf('/alpha/decisions') !== -1)
      return { ok: true, status: 200, json: async () => ({
        model: body.model, answers: answers }) };
    return { ok: true, status: 200, json: async () => ({
      choices: [{ message: { content: '{"go": "the bakery", "why": "hungry"}' },
                  finish_reason: 'stop' }] }) };
  };
  s4.LG.llm.audit = false;
  const opts = { me: { name: 'Petra', job: 'the baker', persona: 'Brisk.' }, here: 'at home',
                 places: [{ name: 'the bakery' }, { name: 'the village green' }] };

  const onOR = await s4.LG.llm.intent(
    { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash' }, opts);
  const decided = sent.filter(r => r.url.indexOf('/alpha/decisions') !== -1);
  const chat = sent.filter(r => r.url.indexOf('/chat/completions') !== -1);
  ok(decided.length === 1 && decided[0].body.model === '~liquid/d1-ultra-latest' && chat.length === 0,
     'with no setting turned on, the call goes to the decision model and not the helper model');
  ok(!!onOR && onOR.go === 'the bakery' && !onOR.why, 'and comes back as a place, with no reason');

  section('each call is logged as what it is for, and who it is about');
  const L = s4.LG.llm;
  const or = { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash' };
  const logged = async (what, run, kind, who) => {
    await run();
    const e = L.transcript[L.transcript.length - 1];
    ok(e.kind === kind && e.who === who,
       what + ' is logged as ' + kind + ', about ' + who + ' (got ' + e.kind + ', ' + e.who + ')');
  };
  const deal = { npcName: 'Mira', wants: 'a pie', gives: 'a shell' };
  const facts = [{ id: 'f0', text: 'Mira has a shell.' }];
  await logged('a trade check', () => L.confirmTrade(or, 'Da.', 'Yes.', deal), 'trade', 'Mira');
  await logged('a fact check', () => L.judge(or, 'Da.', 'Yes.', facts, 'Mira'), 'notebook', 'Mira');
  await logged('a movement decision', () => L.intent(or, opts), 'intent', 'Petra');

  section('and what it answers is what counts');
  answers = { deal: { choice: 'yes' }, f0: { choice: 'yes' }, f1: { choice: 'no' } };
  ok(await L.confirmTrade(or, 'Da.', 'Yes.', deal) === true, 'a yes is a deal');
  const told = await L.judge(or, 'Da.', 'Yes.', facts.concat({ id: 'f1', text: 'Mira has a hat.' }), 'Mira');
  ok(told.join() === 'f0', 'and only the facts it says yes to are confirmed');
  answers = { deal: { choice: 'no' } };
  ok(await L.confirmTrade(or, 'Da.', 'Yes.', deal) === false, 'a no is not');
  await logged('a line to the traveller',
    () => L.speak(or, 'You are Mira.', [{ role: 'user', content: 'hi' }], null, { who: 'Mira' }), 'villager', 'Mira');
  await logged('a gloss', () => L.gloss(or, 'Da.', { who: 'Mira' }), 'gloss', 'Mira');
  await logged('furigana', () => L.furigana(or, '村', 0, 'Mira'), 'furigana', 'Mira');
  await logged('a revision', () => L.revise(or, { who: 'Mira', held: ['a line'], fresh: 'news' }), 'revise', 'Mira');
  await logged('a line between villagers',
    () => L.converse(or, { me: opts.me, them: { name: 'Olo', job: 'the fisher' }, langName: 'Russian' }),
    'chatter', 'Petra');
  await logged('what two villagers took away',
    () => L.recall(or, { transcript: [], a: { name: 'Mira', facts: [] }, b: { name: 'Olo', facts: [] } }),
    'recall', 'Mira & Olo');
  await logged('a notice', () => L.notice(or, { me: opts.me, langName: 'Russian' }), 'notice', 'Petra');
  ok(L.transcript.filter(e => e.model === '~liquid/d1-ultra-latest').every(e => e.system === null),
     'and a decision model call, which takes no system prompt, is logged without an invented one');
}

/* ------------------------------------------------------- what they believe now
   Every entry a villager holds has a timestamp and source, and when
   something new supersedes one of them, that entry gets rewritten
   rather than just left contradictory or deleted -- e.g. "X is looking
   for shoes" becomes "X was looking for shoes and has them now," which
   is still worth being able to say. A chain fact's id is preserved
   through this rewriting, since the notebook is built on those ids. */
section('everything they hold says when it arrived and who from');
{
  const n = npcs.find(x => x.facts.length > 0) || npcs[0];
  LG.actors.remember(n, 'the traveller is looking for a saw', 'the traveller');
  const v = LG.view.of(n, 'player');
  const lines = LG.view.held(v), entries = LG.view.heldEntries(v);
  ok(lines.length === entries.length, 'the lines and the things they name line up');
  ok(lines.every(l => /^\([^)]+\) /.test(l)), 'every line opens with where it came from');
  ok(lines.some(l => l.indexOf('from the traveller') !== -1), 'a source is named when there is one');
  ok(lines.some(l => l.indexOf('(a while now)') !== -1),
     'and what they have always had says so rather than inventing a time');

  const prompt = LG.dialogue._debugPrompt(n, null);
  ok(prompt.indexOf('# What you have picked up lately') === -1,
     'there is no second-class list of things they merely heard');
  ok(prompt.indexOf('Everything you have picked up, with when you came by it and who from.') !== -1,
     'and the one list says what it is');
}

/* ----------------------------------------------------- the notebook and truth
   A note records only that the player was told something -- whether
   it's still actionable is read live from game state (via factSpent),
   never cached on the note itself, so there's no way to write a note
   that incorrectly claims to be a live lead for something already
   resolved. This used to be possible: a villager could restate an
   already-fulfilled want and it would be recorded as a fresh lead,
   because the note-writing path only checked one of the ways a fact
   could be resolved. */
section('a spent lead cannot be written as a live one');
{
  const g = LG.game;
  const ownFacts = n => (n.facts || []).filter(id => {
    const f = plan.facts[id];
    return f && f.link === (plan.roles[n.def.id] || {}).link && f.type !== 'opinion';
  });
  // A previous section already completed one link's trade, so pick a villager whose trade is still outstanding.
  const who = npcs.find(n => !n.tradeDone && (plan.roles[n.def.id] || {}).trade &&
                             ownFacts(n).length > 0);
  ok(!!who, 'somebody still has a deal of their own outstanding');
  if (who) {
    const lk = plan.links[plan.roles[who.def.id].link];
    const id = ownFacts(who)[0];

    ok(LG.village.factSpent(id) === false, 'before the deal, the fact is live');
    LG.ledger.state.notes = [];
    LG.ledger.learn(id, null, 'told about it');
    ok(LG.ledger.hasNote(id), 'and a note can be taken about it');
    ok(LG.village.factSpent(id) === false, 'which reads as live');

    LG.ledger.give(lk.wants, lk.wantsCount || 1);
    g.doTrade(who, plan.roles[who.def.id].trade);

    ok(LG.village.factSpent(id) === true, 'once the deal is done the fact is spent');
    ok(LG.ledger.hasNote(id), 'and the note is still there — a line that vanishes reads as a bug');

    /* Core assertion: writing the same note again after the fact is
       spent cannot produce a live lead -- there's no `learn` argument
       that can override this. */
    LG.ledger.state.notes = [];
    LG.ledger.learn(id, null, 'told about it again, too late');
    ok(LG.ledger.hasNote(id), 'you can still be told, and it is still recorded');
    ok(LG.village.factSpent(id) === true, 'but it is spent the moment it is written');
    ok(LG.ledger.state.notes.every(n => !('done' in n)),
       'and the note carries no doneness of its own to disagree with the world');
  }
}

section('an opinion is never spent');
{
  const op = Object.keys(plan.facts).find(id => plan.facts[id].type === 'opinion');
  ok(!!op, 'the village has opinions');
  if (op) ok(LG.village.factSpent(op) === false, 'and no amount of trading settles one');
}

section('gossip is kept apart from the errand');
{
  const g = LG.game;
  const op = Object.keys(plan.facts).find(id => plan.facts[id].type === 'opinion');
  const holder = npcs.find(n => op && n.facts.indexOf(op) !== -1);
  ok(!!holder, 'somebody in earshot actually holds the opinion');
  if (op && holder) {
    LG.ledger.state.notes = [];
    LG.ledger.learn(op, holder, 'told about it');
    ok(!LG.ledger.hasNote(op) && LG.ledger.state.notes.length === 0, 'gossip is not one of the errand\'s notes');
    ok(LG.ledger.hasHeard(op) && LG.ledger.state.gossip.length === 1, 'it goes in a list of its own');
    LG.ledger.learn(op, holder, 'told about it again');
    ok(LG.ledger.state.gossip.length === 1, 'once');
    const back = LG.save.snapshot();
    ok(back.gossip.length === 1 && back.gossip[0].id === op, 'and the save carries it');
  }
}

/* ------------------------------------------------------------------- saving
   Verifies a village survives being serialized and restored -- not that
   localStorage itself works, but that everything the player has done
   round-trips correctly through the save format. These are the same
   bytes the log server writes to saves/village.json, so round-tripping
   through a JSON string exercises exactly what that file contains. */
section('a village, written down and read back');
{
  const g = LG.game;
  LG.config.settings.apiKey = 'sk-not-a-real-key';        // must not reach the file
  LG.config.settings.ttsKey = 'sk_not-a-real-voice-key';
  LG.ledger.state.deeds.push('Gave Mira a pie, got a shell.');
  LG.ledger.give('scarf', 1); LG.pockets.use('scarf');   // something worn, to come back worn
  LG.ledger.give('oil_lamp', 1); LG.pockets.use('oil_lamp');   // and something lit, to come back lit
  LG.ledger.give('coins', 7);
  const someFact = Object.keys(plan.facts)[0];
  const holder = npcs.find(n => n.facts.indexOf(someFact) !== -1);
  if (holder) {
    LG.ledger.learn(someFact, holder);
    LG.actors.remember(holder, 'the traveller cannot say much yet', 'the traveller');
  }
  npcs[0].coins = 41;
  npcs[0].stock.apple = 2;
  /* Petra only greets the player once, at village creation -- by this
     point in the test she's long since said hello and gone back to her
     usual routine, so her chase state should be cleared. A different
     villager is set up mid-chase instead, to cover the case of someone
     genuinely still on their way to find the player, and both states
     need to round-trip through save/restore correctly. */
  const petra = npcs.find(n => n.def.id === 'petra');
  if (petra) {
    petra.followingPlayer = false; petra.wentAfter = null; petra.why = '';
  }
  const chaser = npcs.find(n => n.def.id !== 'petra');
  if (chaser) {
    chaser.followingPlayer = true; chaser.wentAfter = 'player';
    chaser.why = 'wants to know what the traveller made of the bread';
  }
  /* The one piece of world state that changes during play: the
     chain's terminal item gets collected. */
  if (LG.village.beast) { LG.village.beast.caught = true; LG.village.beast.following = true; }
  else if (LG.village.worldItem) { LG.village.worldItem.taken = true; }

  const before = {
    seed: plan.seed, day: LG.time.day, frac: LG.time.frac,
    weather: LG.time.weather, snow: LG.time.snow,
    worn: JSON.stringify(LG.ledger.state.worn), lit: JSON.stringify(LG.ledger.state.lit),
    inv: JSON.stringify(LG.ledger.state.inv), notes: JSON.stringify(LG.ledger.state.notes),
    deeds: JSON.stringify(LG.ledger.state.deeds),
    px: Math.round(LG.village.player.px * 10) / 10,
    facts: npcs.map(n => n.facts.join(',')).join('|'),
    memory: npcs.map(n => JSON.stringify(n.memory)).join('|'),
    till: npcs.map(n => JSON.stringify(n.till || [])).join('|'),
    where: npcs.map(n => n.tx + ',' + n.ty).join('|')
  };

  const shot = LG.save.snapshot();
  ok(shot && shot.v === LG.save.VERSION && shot.game === 'little-village',
     'a snapshot is a versioned little-village save');
  ok(LG.save.check(shot) === null, 'and it is one this version will take back');
  ok(shot.village.seed === plan.seed && shot.village.level === LG.config.settings.level &&
     shot.village.lang === LG.config.settings.lang,
     'it carries the seed, the difficulty and the language the village was built from');
  ok(Object.keys(shot.villagers).length === npcs.length, 'and every villager');

  const text = JSON.stringify(shot);
  ok(text.indexOf('sk-not-a-real-key') === -1 && text.indexOf('sk_not-a-real-voice-key') === -1,
     'no API keys go into a file that gets written to disk');
  console.log('   ' + Math.round(text.length / 1024) + 'kB of village, ' +
              Object.keys(shot.villagers).length + ' villagers, ' +
              shot.notes.length + ' notes');

  // Switches to a completely different village first, so a restore that silently did nothing would be caught.
  g.newVillage('quite-another-village', true);
  ok(LG.village.plan.seed !== before.seed, 'a different village, to lose the first one in');

  // Round-trips through a JSON string, not a live object reference -- exercising exactly what the file on disk contains.
  const why = LG.save.restore(JSON.parse(text));
  ok(why === null, 'the save loads' + (why ? ': ' + why : ''));

  const after = LG.village;
  ok(LG.village.plan.seed === before.seed, 'the same village came back');
  ok(JSON.stringify(after.plan) === JSON.stringify(shot.village.plan),
     'and the errand is the one that was saved');
  ok(LG.time.day === before.day && Math.abs(LG.time.frac - before.frac) < 1e-9,
     'on the same day, at the same hour');
  ok(LG.time.weather === before.weather && Math.abs(LG.time.snow - before.snow) < 1e-9,
     'under the same sky, with the same snow lying');
  ok(JSON.stringify(LG.ledger.state.inv) === before.inv, 'with the same pockets');
  ok(JSON.stringify(LG.ledger.state.worn) === before.worn, 'wearing the same things');
  ok(JSON.stringify(LG.ledger.state.lit) === before.lit && LG.ledger.state.lit.oil_lamp, 'with the same lamp lit');
  ok(JSON.stringify(LG.ledger.state.notes) === before.notes, 'the same notebook');
  ok(JSON.stringify(LG.ledger.state.deeds) === before.deeds, 'and the same deeds behind you');
  ok(Math.round(LG.village.player.px * 10) / 10 === before.px, 'standing where you were');

  const back = LG.village.npcs;
  ok(back.length === npcs.length, 'the same cast');
  ok(back.map(n => n.facts.join(',')).join('|') === before.facts,
     'everyone knows what they knew');
  ok(back.map(n => JSON.stringify(n.memory)).join('|') === before.memory,
     'and remembers what they had picked up, with when and from whom');
  ok(back.map(n => JSON.stringify(n.till || [])).join('|') === before.till,
     'the tills square up');
  ok(back.map(n => n.tx + ',' + n.ty).join('|') === before.where,
     'and everybody is standing where they were left');
  ok(back[0].coins === 41 && back[0].stock.apple === 2, 'purses and stock come back');
  ok(LG.village.beast ? (LG.village.beast.caught && LG.village.beast.following)
                 : (LG.village.worldItem && LG.village.worldItem.taken),
     'and the thing at the end of the chain is still collected, not lying there again');
  ok(back.every(n => !n.route && !n.frozen && !n.chatting),
     'nobody comes back mid-errand, mid-freeze or mid-conversation');
  /* Verifies Petra's train-greeting behavior only applies to genuinely
     new villages (which she always greets), not to restoring a save --
     reopening a village played for days shouldn't be treated as a fresh
     arrival. */
  const petraBack = back.find(n => n.def.id === 'petra');
  ok(petraBack && !petraBack.followingPlayer && !petraBack.wentAfter && !petraBack.why,
     'Petra does not come running to greet you off a train you got off days ago');
  const chaserBack = chaser && back.find(n => n.id === chaser.id);
  ok(!chaser || (chaserBack && chaserBack.followingPlayer &&
                 chaserBack.wentAfter === 'player' && chaserBack.why === chaser.why),
     'and somebody who really was on their way over is still coming, and still knows why');
  ok(!chaserBack || !chaserBack.followFor,
     'with the chase timed from now rather than from before the reload');
  ok(back.every(n => LG.world.isWalkable(n.tx, n.ty)),
     'and everybody comes back somewhere they can stand');
  ok(back.every(n => n.patch && typeof n.patch.x === 'number'),
     'their patch is a rectangle again, not four loose numbers');

  const known = [back[0].def.home, back[0].work, back[0].shelter, LG.GREEN]
    .concat(LG.world.buildings.map(b => b.inside));
  ok(!known.some(r => r && r.x === back[0].patch.x && r.y === back[0].patch.y &&
                      r.w === back[0].patch.w && r.h === back[0].patch.h) ||
     known.indexOf(back[0].patch) !== -1,
     'a patch that is one of the real rectangles comes back as that rectangle');

  /* Tests loading a save from before chase state (chasing/after/why)
     existed as a field — it should be treated as nobody chasing, not
     misread as some default chase state. */
  {
    const older = JSON.parse(text);
    Object.keys(older.villagers).forEach(id => {
      delete older.villagers[id].chasing;
      delete older.villagers[id].after;
      delete older.villagers[id].why;
    });
    ok(LG.save.restore(older) === null, 'a save from before chases were written down loads');
    ok(LG.village.npcs.every(n => !n.followingPlayer && !n.wentAfter),
     'and nobody in it is chasing the traveller');
    ok(LG.save.restore(JSON.parse(text)) === null, 'and the newer save loads again after it');
  }

  /* The generator draws from these lists, so a seed alone would build a
     different village once any of them grew. The save carries its plan. */
  section('content added since a village was saved does not lose it');
  {
    const hold = Object.keys(LG.ITEMS).find(k => LG.ITEMS[k].tags.indexOf('hold') !== -1);
    LG.ITEMS.teacup = Object.assign({}, LG.ITEMS[hold], { en: 'teacup', full: 'a teacup' });
    LG.OPINIONS.push('whistles too much');
    LG.BEAST_NAMES.push('Dora');
    const why = LG.save.restore(JSON.parse(text));
    ok(why === null, 'a new item, opinion and beast name later, the save still loads' + (why ? ': ' + why : ''));
    ok(JSON.stringify(LG.village.plan) === JSON.stringify(shot.village.plan), 'as the same errand');
    delete LG.ITEMS.teacup; LG.OPINIONS.pop(); LG.BEAST_NAMES.pop();

    const moved = JSON.parse(text);
    const place = LG.PLACES.find(p => p.id === moved.village.plan.terminal.placeId);
    moved.village.plan.terminal.rect = { x: 0, y: 0, w: 1, h: 1 };
    ok(LG.save.restore(moved) === null && LG.village.plan.terminal.rect === place.rect,
       'and where its errand ends is read off today\'s map, not the file');

    const fewer = JSON.parse(text);
    const bystander = LG.NPCS.find(n => !fewer.village.plan.links.some(lk => lk.npcId === n.id));
    delete fewer.village.plan.roles[bystander.id];
    delete fewer.village.plan.npcFacts[bystander.id];
    ok(LG.save.restore(fewer) === null, 'a villager who moved in since the save is no reason to refuse it');
    ok(/^Your own work/.test(LG.village.plan.roles[bystander.id].goal),
       'and they get on with their own work, having no part in the errand');
    ok(LG.save.restore(JSON.parse(text)) === null, 'the save loads as it was afterwards');
  }

  section('a save this version cannot use is refused, out loud');
  ok(typeof LG.save.check({}) === 'string', 'something that is not a village');
  ok(typeof LG.save.check(Object.assign({}, shot, { v: shot.v + 1 })) === 'string',
     'a save from a later version');
  ok(typeof LG.save.check(Object.assign({}, shot, { village: Object.assign({}, shot.village, { level: 'impossible' }) })) === 'string',
     'a difficulty this version does not have');
  const tampered = JSON.parse(text);
  tampered.village.plan.prize = 'unobtainium';
  const standing = LG.village.plan.seed;
  const refused = LG.save.restore(tampered);
  ok(typeof refused === 'string' && refused.indexOf('unobtainium') !== -1,
     'and a village whose errand needs something this version does not have');
  ok(LG.village.plan.seed === standing,
     'and being refused leaves the village you were in standing');
  const planless = JSON.parse(text);
  delete planless.village.plan;
  ok(typeof LG.save.restore(planless) === 'string', 'and a current save with no errand in it');
  ok(LG.save.restore(JSON.parse(text)) === null, 'the good save still loads afterwards');

  /* A version-1 save is from the map before the forest and station
     were added -- every coordinate in it means somewhere 40 tiles
     further north than it should be. Rather than hand-building one by
     loading old game code (heavy, and not representative of a real v1
     save's actual shape), this constructs one the way `restore` itself
     would validate it: generating a plan under the old LG.PLACES order
     and its digest, then manually shifting a couple of coordinates to
     stand in for what an old save's stored numbers would have been. */
  section('a version-1 save is migrated, not refused');
  {
    // A requested seed isn't always the seed a village ends up using --
    // an unsolvable draw gets retried with a suffixed seed (see
    // chain.js), so what a save records is whatever `plan.seed` actually
    // came back as, same as `snapshot` reads from the live plan rather
    // than from the original request.
    const v1Plan = LG.saveMigrate.withPlaces(LG.saveMigrate.PLACES_V1_IDS, () =>
      LG.chain.generate({ level: 'beginner', seed: 'migration-check-' + plan.seed }));
    const v1Digest = LG.saveMigrate.digestOf(v1Plan);

    const mira = LG.NPCS.find(n => n.id === 'mira');
    const oldHome = { x: mira.home.x, y: mira.home.y - 40, w: mira.home.w, h: mira.home.h };

    const v1save = {
      v: 1, game: 'little-village', saved: new Date().toISOString(),
      village: { seed: v1Plan.seed, level: 'beginner', lang: 'en', digest: v1Digest },
      time: { day: 3, frac: 0.4, weather: 'clear', hold: 0, snow: 0 },
      player: { x: 200, y: 300, dir: 'down' },
      inventory: { coins: 7 },
      notes: [], deeds: [], board: [], won: false,
      terminal: null,
      villagers: {
        mira: { x: 400, y: 400, tx: 12, ty: 12, dir: 'down', facts: [], memory: [],
                factAt: {}, factNote: {}, coins: 5, stock: {}, sold: {}, till: [],
                history: [], met: false, traded: false, patch: oldHome }
      }
    };

    ok(typeof LG.save.check(v1save) !== 'string', 'check() lets a v1 shape through');
    const why = LG.save.restore(v1save);
    ok(why === null, 'a v1 save is accepted rather than refused' + (why ? ': ' + why : ''));
    ok(LG.village.plan.seed === v1Plan.seed, 'and it is the village the save actually named');

    ok(LG.village.player.py === 300 + 40 * 32, 'the player comes back 40 tiles further south');
    ok(LG.village.player.px === 200, 'and not shifted east or west, which never moved');

    const back = LG.village.npcs.find(n => n.id === 'mira');
    ok(back.py === 400 + 40 * 32 && back.ty === 12 + 40, 'the villager moves by the same amount');
    ok(back.patch === back.def.home,
       'and her old home rectangle resolves to her actual, current home — not a lookalike copy');

    /* Its seed only builds this plan against the old place list. Written
       back, the save carries the plan itself, so the second reopening
       doesn't depend on replaying that draw. */
    const resaved = LG.save.snapshot();
    ok(resaved.v === LG.save.VERSION, 'the next save this village writes is tagged current');
    ok(JSON.stringify(resaved.village.plan.links) === JSON.stringify(v1Plan.links) &&
       resaved.village.plan.terminal.placeId === v1Plan.terminal.placeId,
       'and carries the errand the old place list built, rather than a seed to replay');
    ok(LG.save.restore(JSON.parse(JSON.stringify(resaved))) === null,
       'so closing and reopening it a second time still works');
    ok(LG.village.plan.seed === v1Plan.seed, 'as the same village, not a refusal or a new one');
  }

  /* Before `placesSnapshot` existed, a migrated village said the same
     thing with a boolean: `village.placesV1: true`, meaning "replay this
     seed against LG.saveMigrate.PLACES_V1_IDS", full stop. Those saves
     are still out there tagged version 2 -- this isn't a new save
     version, just a new (and more general) way of saying the same thing
     -- so restore() has to keep reading the old flag, not just the new
     field. */
  section('an old-style v2 save (a placesV1 flag, not yet a snapshot) still loads');
  {
    const oldPlan = LG.saveMigrate.withPlaces(LG.saveMigrate.PLACES_V1_IDS, () =>
      LG.chain.generate({ level: 'beginner', seed: 'old-flag-check-' + plan.seed }));
    const oldStyleSave = {
      v: 2, game: 'little-village', saved: new Date().toISOString(),
      village: { seed: oldPlan.seed, level: 'beginner', lang: 'en',
                 digest: LG.saveMigrate.digestOf(oldPlan), placesV1: true },
      time: { day: 1, frac: 0.5, weather: 'clear', hold: 0, snow: 0 },
      player: { x: 100, y: 100, dir: 'down' },
      inventory: { coins: 3 },
      notes: [], deeds: [], board: [], won: false,
      terminal: null, villagers: {}
    };
    ok(LG.save.restore(oldStyleSave) === null,
       'a village saved under the old boolean flag, before snapshots existed, still loads');
    ok(LG.village.plan.seed === oldPlan.seed, 'as the same village the flag named');
  }

  section('a version-2 save, a seed and the place list it was drawn from, still loads');
  {
    const v2Plan = LG.chain.generate({ level: 'beginner', seed: 'snapshot-check-' + plan.seed });
    const v2save = {
      v: 2, game: 'little-village', saved: new Date().toISOString(),
      village: { seed: v2Plan.seed, level: 'beginner', lang: 'en',
                 digest: LG.saveMigrate.digestOf(v2Plan), placesSnapshot: LG.PLACES.map(p => p.id) },
      time: { day: 1, frac: 0.5, weather: 'clear', hold: 0, snow: 0 },
      player: { x: 100, y: 100, dir: 'down' },
      inventory: { coins: 3 },
      notes: [], deeds: [], board: [], won: false,
      terminal: null, villagers: {}
    };
    ok(LG.save.restore(v2save) === null, 'it loads');
    ok(JSON.stringify(LG.village.plan.links) === JSON.stringify(v2Plan.links), 'as the errand its seed built');
    ok(LG.save.snapshot().village.plan, 'and is written back with that errand in it');
    const drifted = JSON.parse(JSON.stringify(v2save));
    drifted.village.digest = 'notthedigest';
    const refused = LG.save.restore(drifted);
    ok(typeof refused === 'string' && refused.indexOf('generator') !== -1,
       'but one whose seed the generator no longer builds the same way is refused');
  }

  section('a save this version cannot read backwards is still refused');
  ok(typeof LG.save.check(Object.assign({}, shot, { v: 0 })) === 'string',
     'nothing this old has a migration');

  /* `learn` only guarantees at most one note per fact id when called
     through that function -- a save file populates `state.notes`
     directly, bypassing that guarantee, so nothing previously prevented
     a duplicate fact id (from a hand-edited save, or a future bug). */
  section('a fact never ends up with two notes');
  {
    ok(LG.ledger.state.notes.length === new Set(LG.ledger.state.notes.map(n => n.id)).size,
       'the notebook restored above has no fact id twice');
    ok(LG.ledger.state.notes.every(n => !!plan.facts[n.id]),
       'and every note in it names a fact that actually exists');

    const dupe = JSON.parse(text);
    dupe.notes = [{ id: someFact, text: 'first telling', ruby: null },
                  { id: someFact, text: 'second telling', ruby: null }];
    ok(LG.save.restore(dupe) === null, 'a save with the same fact noted twice still loads');
    const mine = LG.ledger.state.notes.filter(n => n.id === someFact);
    ok(mine.length === 1, 'but only one note survives for that fact');
    ok(mine[0].text === 'first telling', 'and it is the first telling that wins, not the last');

    ok(LG.save.restore(JSON.parse(text)) === null, 'the untampered save still loads afterwards');
  }

  section('both sinks are handed the same bytes');
  const written = LG.save.write();
  ok(!!written, 'a write produces a save');
  ok(JSON.stringify(LG.save._local()) === JSON.stringify(written),
     'and what went into localStorage is what the log server was posted');
  ok(LG.save.has(), 'so there is a village to come back to');
  LG.save.forget();
  ok(!LG.save.has(), 'and a way to be rid of it');
  LG.save.tick(60);
  ok(!LG.save.has(), 'and the autosave does not quietly put it back');
  LG.save.keep();                                  // as starting a new village would
}

/* --------------------------------------------------- closing the tab
   Covers what an in-process save/restore round-trip cannot: a fresh
   sandbox that's never seen this village, starting with nothing but
   what was persisted to storage, must resume the saved village rather
   than generate a new one. This is the actual path a real player takes,
   and the one most likely to break silently when init() changes. */
section('closing the tab and opening it again');
{
  const written = LG.save.write();                 // simulates what the autosave would have written
  const store2 = {
    'lg-save': JSON.stringify(written),
    'lg-settings': JSON.stringify(LG.config.settings)
  };
  const s2 = makeSandbox(store2);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s2, { filename: f });
  }
  s2.LG.game.init();
  s2.LG.actors.thoughts = false;                     // suppress console narration during tests
  s2.LG.config.settings.apiKey = '';                 // and no requests are sent

  ok(s2.LG.save.resumed, 'a fresh browser came back into the saved village');
  ok(s2.LG.village.plan.seed === written.village.seed,
     'the same village, not a new one: ' + s2.LG.village.plan.seed);
  ok(s2.LG.time.day === written.time.day &&
     Math.abs(s2.LG.time.frac - written.time.frac) < 1e-9, 'on the same day and hour');
  ok(s2.LG.time.weather === written.time.weather, 'under the same sky');
  ok(JSON.stringify(s2.LG.ledger.state.inv) === JSON.stringify(written.inventory),
     'with what you were carrying');
  ok(s2.LG.ledger.state.notes.length === written.notes.length, 'and the notebook you had');
  ok(s2.LG.village.npcs.every(n => n.facts.join(',') === written.villagers[n.id].facts.join(',')),
     'and everyone still knows what they knew');

  // Confirms the restored village keeps running normally -- it's a live village, not a frozen snapshot.
  for (let i = 0; i < 600; i++) s2.LG.game._debugTick(1 / 30);
  ok(s2.LG.village.npcs.every(n => s2.LG.world.isWalkable(n.tx, n.ty)),
     'and it carries on from there without anyone walking into a wall');

  const again = s2.LG.save.snapshot();
  ok(JSON.stringify(again.village.plan) === JSON.stringify(written.village.plan),
     'a save of the resumed village is a save of the same village');
}

/* ------------------------------------------------------- nothing left behind */
section('the old copies are gone');
const src = {};
for (const f of files) src[f] = fs.readFileSync(path.join(ROOT, f), 'utf8');
const all = Object.values(src).join('\n');
ok(!/function atWork\b|function behindTheCounter\b|function describeWhere\b/.test(all),
   'atWork / behindTheCounter / describeWhere have one home');
ok((all.match(/function inRect\(/g) || []).length === 1, 'inRect is defined once');
ok((all.match(/function nearRect\(/g) || []).length === 1, 'nearRect is defined once');
ok(!/"exchanged"|\.exchanged\b/.test(all), 'the exchange field nobody read is gone');
ok(!/o\.purse|o\.wares|o\.theirs/.test(all), 'the unwired trade branches are gone');
ok(!/\bctx\.factsOf\b|\bctx\.aKnows\b|\bctx\.soughtBy\b/.test(all),
   'the conversation takes view snapshots, not callbacks');

/* --------------------------------------------------- two villagers talking
   This code path is normally only reached with an API key present, so
   the model call is replaced by a stub that records what it was called
   with. What's being verified is the plumbing: that a conversation is
   correctly handed two villagers who each know who they are. */
async function beliefsRevised() {
  section('a villager can rewrite what they held');

  const n = npcs.find(x => x.facts.length > 0);
  ok(!!n, 'somebody holds a chain fact');
  if (n) {
    const id = n.facts[0];
    const before = LG.view.of(n, 'player').knows.find(f => f.id === id);
    const real = LG.llm.revise;

    // Stub: reports line 1 as superseded and returns a rewritten version.
    LG.llm.revise = async () => ({ n: 1, line: 'that was so, and has since been settled' });
    await LG.dialogue._reviseHeld(n, 'the traveller settled it just now');
    const after = LG.view.of(n, 'player').knows.find(f => f.id === id);

    ok(n.facts.indexOf(id) !== -1, 'the fact is still theirs — nothing was deleted');
    ok(after.text !== before.text, 'but they say it differently now');
    ok(after.revised === true, 'and the view knows it is their own wording');
    ok(after.plain === before.plain, 'while the canonical text is untouched, so ids still mean what they meant');
    ok(LG.dialogue._debugPrompt(n, null).indexOf('has since been settled') !== -1,
       'and it is what reaches the prompt');

    // "Nothing overtaken" is the ordinary case, and must leave existing beliefs unchanged.
    const held = LG.view.of(n, 'player').knows.find(f => f.id === id).text;
    LG.llm.revise = async () => null;
    await LG.dialogue._reviseHeld(n, 'the weather is grey');
    ok(LG.view.of(n, 'player').knows.find(f => f.id === id).text === held,
       'a reader that finds nothing out of date changes nothing');

    LG.llm.revise = async () => { throw new Error('no key'); };
    await LG.dialogue._reviseHeld(n, 'anything at all');
    ok(LG.view.of(n, 'player').knows.find(f => f.id === id).text === held,
       'and a failed call leaves them believing what they believed');
    LG.llm.revise = real;
  }
}

async function villagersTalking() {
  section('two villagers stop for a word');
  const seen = [];
  LG.llm.converse = async (cfg, opts) => {
    seen.push(opts);
    return { say: 'Доброе утро.', translation: 'Good morning.' };
  };
  let recalled = null;
  LG.llm.recall = async (cfg, opts) => { recalled = opts; return null; };
  LG.llm.intent = async () => null;                 // nobody wanders off mid-test

  // A restore() rebuilds the npc array, so re-read it fresh here
  // rather than trusting the reference captured at the top of the file.
  const cast = LG.village.npcs;
  const a = cast[0], b = cast[1];
  LG.config.settings.apiKey = 'not-a-real-key';       // both stubs above, so nothing is sent
  LG.dialogue.turnHold = 0;
  LG.dialogue._chatReset();
  a.frozen = b.frozen = false;
  a.chatting = b.chatting = false;
  a.route = b.route = null;
  b.px = a.px + 8; b.py = a.py;
  b.tx = a.tx; b.ty = a.ty;
  a.gossipCool = b.gossipCool = 0;
  a.wentAfter = b.def.id;                            // simulates `a` having deliberately sought out `b`

  for (let i = 0; i < 400 && seen.length < 2; i++) {
    LG.game._debugTick(1 / 30);
    await new Promise(r => setTimeout(r, 0));
  }

  ok(seen.length >= 2, 'they got as far as talking to each other');
  if (seen.length >= 2) {
    const first = seen[0];
    ok(first.me && first.me.name && first.me.job && first.me.persona,
       'the speaker knows who they are');
    ok(first.them && first.them.name, 'and who they are talking to');
    ok(Array.isArray(first.held) && first.held.every(k => typeof k === 'string'),
       'their knowledge arrives as lines, not objects');
    ok(first.held.every(k => /^\(/.test(k)),
       'and every line says when they came by it');
    ok(typeof first.here === 'string' && first.here.length > 0,
       'they know where the two of them are standing');
    ok(seen.some(o => o.sought === true), 'and that one of them came looking for the other');
    ok(seen[0].me.name !== seen[1].me.name, 'they take turns');
  }
  ok(a.wentAfter === null && b.wentAfter === null,
     'and what brought them is spent, so the next meeting is a coincidence again');

  const stillTalking = a.chatting;
  if (stillTalking) a.gossipCool = b.gossipCool = 0;  // as if they'd talked a long while

  for (let i = 0; i < 600 && !recalled; i++) {
    LG.game._debugTick(1 / 30);
    await new Promise(r => setTimeout(r, 0));
  }
  ok(!!recalled, 'and afterwards somebody works out what they took away');
  ok(stillTalking && !a.chatting && a.gossipCool > 30 && b.gossipCool > 30,
     'and the rest before their next meeting starts once they have finished');
  if (recalled) {
    const flat = JSON.stringify(recalled);
    ok(flat.indexOf('You think') === -1,
       'the reader gets the facts as written, not in either villager\'s own voice');
  }

  await promptCached();
  await oldProviders();
  await envDecidesTheModels();
  glossesClearWhenClicked();
  await decisionModelPicksThePlace();
  await namesUnknownUntilTold();
  await historyInFull();
  await touchControls();
  await roomForTheComposer();
  escapeCloses();
  whatYouCanSee();
  framePacing();
  await mintedGoods();
  await theWire();

  console.log('\n' + (failures ? failures + ' of ' + checks + ' CHECKS FAILED'
                               : 'SMOKE TEST PASSED (' + checks + ' checks)'));
  process.exit(failures ? 1 : 0);
}

/* Every place the game refers to a villager by name (nametag, dialogue
   header, hint, log) must fall back to their job title until that
   specific villager has actually told the player their name. Nothing
   else should be able to set nameKnown -- not a fact from another
   source, not talking about unrelated topics. */
async function namesUnknownUntilTold() {
  section('names are unknown until you are told them');
  const g = LG.game, npc = LG.village.npcs.find(n => !n.nameKnown) || LG.village.npcs[0];
  npc.nameKnown = false;                              // in case an earlier section set it

  ok(LG.actors.displayName(npc) === npc.def.job, 'unmet, the game calls them by their job');
  ok(LG.actors.nameOrEmoji(npc) === npc.def.emoji, 'and a native-language line uses the emoji, not English');

  // A name learned from a third party must not set nameKnown -- only the villager telling you themself counts.
  LG.actors.remember(npc, 'somebody else told the traveller this villager\'s name is ' + npc.def.name, 'a bystander');
  ok(!npc.nameKnown, 'hearsay about their name is not the same as being told it');

  // The till's messages name them the same way as everything else.
  const foreign = Object.keys(LG.ITEMS).find(k => k !== 'coins' &&
    !(npc.def.sells || []).some(w => w.i === k) && !(npc.stock || {})[k] &&
    !(npc.def.sellsTags || []).some(t => (LG.ITEMS[k].tags || []).indexOf(t) !== -1));
  ok(!LG.trade.commerce(npc, 'sell', foreign, 1), 'a sale of something they do not deal in is refused');
  const logged = sandbox.document.getElementById('log').innerHTML;
  const lastLine = logged.slice(logged.lastIndexOf('<div>'));
  ok(lastLine.indexOf(npc.def.name) === -1 && lastLine.indexOf(npc.def.job) !== -1,
     'and the refusal calls them by their job, not a name you were never told: ' + lastLine);

  const real = LG.llm.speak;

  // A reply that never states their own name teaches nothing.
  LG.llm.speak = async () => ({ say: 'Hmm?', translation: 'What do you want?', understood: 'full' });
  LG.dialogue.open(npc);
  await LG.dialogue.send('Hello!');
  ok(!npc.nameKnown, 'an ordinary reply does not reveal it');
  ok(sandbox.document.getElementById('dlgName').textContent === '?',
     'and the open dialogue panel marks the name unknown rather than repeating the job line beneath it');
  LG.dialogue.close();

  // Asking outright, and being told, does.
  LG.llm.speak = async () => ({
    say: 'stand-in for a line in the village\'s language', understood: 'full',
    translation: 'My name is ' + npc.def.name + ', nice to meet you.'
  });
  LG.dialogue.open(npc);
  await LG.dialogue.send('What is your name?');
  ok(npc.nameKnown, 'stating their own name in the translation is what teaches it');
  ok(sandbox.document.getElementById('dlgName').textContent === npc.def.name,
     'and the panel already open updates mid-conversation, without being reopened');
  ok(LG.actors.displayName(npc) === npc.def.name, 'from here on the game uses their name');
  ok(LG.actors.nameOrEmoji(npc) === npc.def.name, 'in every language, not only English');
  LG.dialogue.close();

  // A reply that never arrives leaves what was typed in the box, to send again.
  LG.llm.speak = async () => { throw new Error('No answer from the API in 120 seconds.'); };
  LG.dialogue.open(npc);
  const box = sandbox.document.getElementById('dlgInput');
  box.value = '';
  await LG.dialogue.send('Сколько стоит хлеб?');
  ok(box.value === 'Сколько стоит хлеб?', 'a line that got no answer is put back in the box (got ' + JSON.stringify(box.value) + ')');
  ok(/No answer/.test(sandbox.document.getElementById('dlgStatus').textContent || '') ||
     /No answer/.test(sandbox.document.getElementById('dlgStatus').innerHTML || ''),
     'and the conversation says why');
  box.value = '';
  LG.dialogue.close();

  // It survives a save and comes back, the same as anything else about them.
  const shot = LG.save.snapshot();
  const why = LG.save.restore(JSON.parse(JSON.stringify(shot)));
  ok(why === null, 'the village reloads' + (why ? ': ' + why : ''));
  const back = LG.village.npcs.find(n => n.id === npc.id);
  ok(back.nameKnown === true, 'and a name once learned is not forgotten on reload');

  LG.llm.speak = real;
}

/* The villager's past turns go back to the model as whole replies, in the
   current reply format, not as a bare {"say"} -- the shape the prompt tells
   it never to use. */
async function historyInFull() {
  section('a villager’s past replies go back to them whole');
  const npc = LG.village.npcs[1], set = LG.config.settings;
  const real = LG.llm.speak, lang = set.lang, audit = LG.llm.audit;
  const seen = [];
  LG.llm.audit = false;                       // the reply's `remember` sets off a revise that has nowhere to go
  LG.llm.speak = async (cfg, system, msgs, schema) => {
    seen.push({ msgs: msgs, schema: schema });
    return { say: '<ruby>村<rt>むら</rt></ruby>です', translation: 'It is the village.',
             understood: 'partial', revealed: ['f0'], remember: 'The traveller is looking for rope.',
             action: 'none' };
  };
  try {
    set.lang = 'ja';
    npc.history = [];
    LG.dialogue.open(npc);
    await LG.dialogue.send('こんにちは');
    await LG.dialogue.send('もう一度');
    LG.dialogue.close();
    await LG.dialogue.settled();              // the checks each reply sets off in the background
  } finally {
    LG.llm.speak = real;
    set.lang = lang;
    LG.llm.audit = audit;
  }
  const second = seen[1];
  const past = second && second.msgs.filter(m => m.role === 'assistant');
  ok(past && past.length === 1, 'the second turn carries the first reply');
  if (!past || !past.length) return;
  const was = JSON.parse(past[0].content);
  ok(JSON.stringify(Object.keys(was)) === JSON.stringify(second.schema.required),
     'with every field the reply format has, in its order');
  ok(was.understood === 'partial' && was.revealed[0] === 'f0' && was.action === 'none' &&
     was.remember === 'The traveller is looking for rope.' && was.translation === 'It is the village.',
     'as the villager actually gave them');
  ok(was.say.indexOf('<ruby>') !== -1, 'and a Japanese line keeps the furigana the prompt asks for');
}

/* Tests touch/mobile input handling. No PointerEvent is dispatched here
   — there's no real browser in this sandbox to construct one — instead
   each gesture is driven directly through the same three internal calls
   (_begin/_move/_end) the real pointer event handlers make, since that's
   where all the actual logic lives anyway: whether a touch is walking or
   tapping, where the joystick's center has moved to, and what was under
   the touch point. */
async function touchControls() {
  section('a thumb walks, and a tap talks');
  const g = LG.game, T = LG.touch, W = LG.world, TILE = W.TILE;
  g._debugOpenTheDoor();                       // input is ignored while the settings gate is up

  /* ------------------------------------------------------------- the stick */
  ok(T.axis === null, 'nothing is pushing until a finger is');
  T._begin(1, 200, 200, 0);
  ok(T.axis === null, 'a finger that has only landed is still a maybe');
  T._move(1, 200 + T.DEAD - 2, 200);
  ok(T.axis === null, 'and a wobble inside the dead zone is not a walk');

  T._move(1, 200 + T.RANGE + 40, 200);
  ok(T.axis && T.axis.x > 0.99 && Math.abs(T.axis.y) < 1e-9,
     'past the rim is due east at full speed');
  ok(!!T._ring, 'and there is a stick on screen to explain why you are walking');

  /* The joystick's origin doesn't drift to follow an overshooting
     finger -- a version that let the origin creep toward the finger
     would have the base visibly chase the finger's trail across the
     screen with each back-and-forth movement. */
  ok(T._ring.x === 200 && T._ring.y === 200,
     'the origin stays where the finger first landed even past the rim');
  T._move(1, 200 - T.RANGE, 200);
  ok(T.axis && T.axis.x < -0.99, 'the same fixed origin reads a finger on the far side as due west');
  T._move(1, 200, 200);
  ok(T.axis === null, 'and coming back to the middle stops you');
  ok(!!T._ring, 'without the stick blinking out from under your thumb');
  T._end(1, 200, 200, 900);
  ok(T.axis === null && T._ring === null, 'lifting puts both away');

  /* --------------------------------------------------------------- the tap */
  // Picks a villager standing outdoors -- a villager behind a wall isn't
  // drawn (see buildingUnder), and something not drawn can't be tapped.
  // The village is unseeded, so at this simulated tick every villager can
  // happen to be indoors; rather than fall back to an arbitrary one (which
  // the later out-of-reach tap could then miss entirely, since tapPick only
  // sees an indoor target from within its own room), teleport one outdoors
  // to a tile known to be clear of buildings.
  let npc = LG.village.npcs.find(n => !W.buildingUnder(n));
  if (!npc) {
    npc = LG.village.npcs[0];
    outer:
    for (let ty = 1; ty < W.H - 1; ty++)
      for (let tx = 1; tx < W.W - 1; tx++) {
        if (W.isSolid(tx, ty)) continue;
        const pos = { px: tx * TILE + 16, py: ty * TILE + 16 };
        if (!W.buildingUnder(pos)) { npc.px = pos.px; npc.py = pos.py; break outer; }
      }
  }
  const screen = a => ({ x: a.px - g.cam.x, y: a.py - g.cam.y });

  g._debugPlayerAt(npc.px + 20, npc.py);
  g._debugTick(1 / 60);                        // the camera catches up with them
  let p = screen(npc);
  T._begin(2, p.x, p.y, 0); T._end(2, p.x, p.y, 90);
  ok(LG.dialogue.isOpen(), 'a tap on the villager beside you opens the conversation');
  LG.dialogue.close();

  T._begin(3, p.x, p.y, 0); T._move(3, p.x + 60, p.y); T._end(3, p.x + 60, p.y, 90);
  ok(!LG.dialogue.isOpen(), 'but a drag that starts on them walks past them instead');
  ok(T.axis === null, 'and lets go at the end of it');

  T._begin(4, p.x, p.y, 0); T._end(4, p.x, p.y, T.TAP_MS + 200);
  ok(!LG.dialogue.isOpen(), 'a finger left resting on someone is neither one nor the other');

  // Out of reach, a tap should give feedback (a hint) rather than doing
  // nothing -- a tap with no visible response reads as a broken control.
  g._debugPlayerAt(npc.px + TILE * 6, npc.py);
  g._debugTick(1 / 60);
  p = screen(npc);
  T._begin(5, p.x, p.y, 0); T._end(5, p.x, p.y, 90);
  ok(!LG.dialogue.isOpen(), 'tapping someone across the green does not start a conversation');
  g._debugTick(1 / 60);
  ok(/Walk over to/.test(sandbox.document.getElementById('hint').textContent),
     'it says to walk over rather than going quiet');

  /* --------------------------------------------------- and it actually walks */
  // Searches for a stretch of ground with 4 clear tiles east, rather than
  // assuming a fixed location -- the map is procedurally generated, so no
  // fixed coordinate is guaranteed clear in every village.
  let spot = null;
  for (let ty = 1; ty < W.H - 2 && !spot; ty++) {
    for (let tx = 1; tx < W.W - 5 && !spot; tx++) {
      let clear = true;
      for (let i = 0; i <= 4 && clear; i++)
        if (W.isSolid(tx + i, ty) || W.isSolid(tx + i, ty + 1)) clear = false;
      if (clear) spot = { x: tx * TILE + 16, y: ty * TILE + 16 };
    }
  }
  ok(!!spot, 'the village has somewhere to walk');
  if (spot) {
    const run = lean => {
      g._debugPlayerAt(spot.x, spot.y);
      const from = LG.village.player.px;
      T._begin(8, 100, 100, 0);
      T._move(8, 100 + T.DEAD + (T.RANGE - T.DEAD) * lean, 100);
      for (let i = 0; i < 30; i++) g._debugTick(1 / 60);   // half a second of it
      T._end(8, 100, 100, 9e5);
      return LG.village.player.px - from;
    };
    const hard = run(1), gentle = run(0.25);
    ok(hard > 10, 'a thumb held out to the rim walks you east (' + hard.toFixed(1) + 'px)');
    ok(gentle > 0 && gentle < hard,
       'and a gentler lean walks you slower, not just in a different direction (' +
       gentle.toFixed(1) + 'px)');

    /* --------------------------------------------------------- and it runs */
    // The run gesture is a hold, not a toggle -- verified directly
    // against the LG.touch flag before trusting it affects player movement.
    g._debugPlayerAt(spot.x, spot.y);
    ok(!T.runHeld, 'nothing is running before any of this starts');
    T._begin(20, 500, 500, 0); T._end(20, 500, 500, 20);
    ok(!T.runHeld, 'a single tap alone does not start it');
    T._begin(21, 505, 500, 60);
    ok(T.runHeld, 'but a second touch landing right after, and staying down, does');
    T._end(21, 505, 500, 500);
    ok(!T.runHeld, 'and it stops the instant that finger lifts');

    // Regression check: two quick taps (neither one held down) used to
    // incorrectly latch running on permanently. They should now register
    // as just two ordinary taps, with nothing sticking afterward.
    T._begin(22, 500, 500, 1000); T._end(22, 500, 500, 1020);
    T._begin(23, 505, 500, 1060); T._end(23, 505, 500, 1080);
    ok(!T.runHeld, 'tapping twice quickly, without holding either one, never latches it on');
    T.release();

    // Simulates a double-tap-and-hold (the run gesture) alongside a
    // second, separate touch holding the joystick -- matching how a
    // thumb on the joystick and a second finger tapping elsewhere would
    // both register on a real touchscreen.
    const covered = running => {
      g._debugPlayerAt(spot.x, spot.y);
      T._begin(9, 100, 100, 1e3);
      if (running) {
        T._begin(20, 500, 500, 1e3);    T._end(20, 500, 500, 1e3 + 20);
        T._begin(21, 505, 500, 1e3 + 60);   // held down through the measurement below
      }
      const from = LG.village.player.px;
      T._move(9, 100 + T.RANGE + 40, 100);
      g._debugTick(1 / 60);
      const dx = LG.village.player.px - from;
      if (running) T._end(21, 505, 500, 9e5);   // let go: back to walking
      T._end(9, 100, 100, 9e5);
      return dx;
    };
    const walkFrame = covered(false), runFrame = covered(true);
    ok(runFrame > walkFrame * 1.3,
       'double-tapping and holding the ground covers more per frame once running (' +
       walkFrame.toFixed(2) + 'px walking, ' + runFrame.toFixed(2) + 'px running)');

    // The "always run" setting is a third way to trigger running,
    // independent of any touch gesture -- verifies it works with no gesture at all.
    LG.config.settings.autorun = true;
    const autorunFrame = covered(false);   // no gesture this time, just the setting
    ok(autorunFrame > walkFrame * 1.3,
       'switching on "always run" runs you with no gesture at all (' +
       autorunFrame.toFixed(2) + 'px)');
    LG.config.settings.autorun = false;            // leave it as it was found
  }
}

/* Available screen height determines what the dialogue card can fit,
   and that's a property of the screen, not of what currently has focus
   -- this distinction is the whole point of this test section. An
   earlier version keyed the card's layout off input focus, and tapping
   "Say it" removes focus from the text input while the keyboard stays
   open, which caused the card to spring back to its full-size layout in
   space that hadn't actually grown, pushing the just-used composer
   off-screen.

   The actual CSS layout can't be tested here (no layout engine in this
   sandbox) — what's tested is the underlying measurement the CSS reads:
   that the cramped/tight classes toggle at the right heights and never
   depend on focus (which this sandbox can't even simulate). */
async function roomForTheComposer() {
  section('how much room there is for the composer');
  const g = LG.game, body = sandbox.document.body;
  const at = h => { sandbox.innerHeight = h; g._debugViewport();
                    return { cramped: body.classList.contains('cramped'),
                             tight: body.classList.contains('tight') }; };

  const roomy = at(900);
  ok(!roomy.cramped && !roomy.tight, 'a desktop window is neither');
  const phone = at(839);
  ok(!phone.cramped && !phone.tight, 'nor is a phone with no keyboard up');

  const kbd = at(380);
  ok(kbd.cramped, 'a phone with the keyboard up is cramped');
  ok(!kbd.tight, 'but not so cramped that the phrases have to go');

  const sideways = at(212);
  ok(sideways.cramped && sideways.tight, 'a phone on its side with the keyboard up is both');

  /* The recovery direction was the half that previously broke: the
     keyboard closing and the card being allowed its full layout again. A
     classList.toggle implementation that ignores its forcing argument
     would incorrectly pass the "getting cramped" direction but fail here. */
  const back = at(839);
  ok(!back.cramped && !back.tight, 'and the keyboard going away gives it all back');

  /* Tests the IME suggestion-strip handling: Japanese input shows a
     suggestion strip above the keyboard whenever there's a word to
     choose and hides it once committed, so the visible window height
     gains and loses roughly one row every few characters — without
     special handling, a card pinned to the bottom of that window would
     visibly jump with each toggle. Verifies the overlay height follows
     the window shrinking immediately, but not growing back immediately
     (to ignore the suggestion strip toggling), while still trusting an
     actual keyboard closure right away. */
  section('a keyboard that changes height as you type');
  const doc = sandbox.document;
  const vvh = () => parseFloat(doc.documentElement.style['--vv-h']);
  let blurred = false;
  const box = { tagName: 'TEXTAREA', blur() { blurred = true; } };

  at(839);                                    // a phone, no keyboard, nothing focused
  LG.touch._setMode(true);
  doc.activeElement = box;

  at(380);
  ok(vvh() === 380, 'the keyboard comes up and the card takes the room that is left');
  at(428);                                    // the suggestion strip goes away
  ok(vvh() === 380, 'a suggestion strip going away does not move the card');
  ok(!blurred, 'nor does it count as the keyboard going down');
  at(380);                                    // and comes back for the next word
  ok(vvh() === 380, 'and it comes back to a card that never left');
  at(366);                                    // a taller keyboard: still followed down
  ok(vvh() === 366, 'but a keyboard that grows is followed down at once');

  at(839);
  ok(vvh() === 839, 'and the keyboard going away gives the room straight back');
  ok(blurred, 'which is also what finally lets the box go');

  /* The height hold is only ever triggered by "still typing" state.
     With nothing focused, the real (unheld) measurement is used, so
     losing focus while the keyboard stays open can never lay the card
     out in space that doesn't actually exist. */
  doc.activeElement = null;
  at(380);
  at(428);
  ok(vvh() === 428, 'with nothing focused the card is laid out to what is really there');

  /* Tests handling of the keyboard's opening animation, which
     visualViewport can report as overshooting past its final resting
     height before settling back up. A card that latched onto that
     overshoot used to stay stuck there, slightly too short, for the rest
     of the conversation. Verifies a height recovery (short of the
     keyboard fully closing) is still eventually trusted — just not
     immediately, and never while repeated overshoots keep resetting the wait timer. */
  section('a keyboard that overshoots on the way up');
  const box2 = { tagName: 'TEXTAREA', blur() {} };
  doc.activeElement = box2;

  at(839);                                    // starting fresh, no keyboard
  at(700); at(560); at(460); at(400);         // the animation, dipping past rest
  ok(vvh() === 400, 'the card follows the dip down like anything else');
  at(415);                                    // climbing back towards where it rests
  ok(vvh() === 400, 'a recovery is not believed at once, in case it dips again');
  at(428);                                    // settles here and stays
  ok(vvh() === 400, 'nor is a second, taller recovery, for the same reason');
  await new Promise(r => setTimeout(r, 260));
  ok(vvh() === 428, 'but once it has held still a beat, the room is given back');

  at(380);                                    // the ordinary suggestion-strip bounce
  ok(vvh() === 380, 'a fresh dip afterwards is still followed down at once');
  at(428);
  await new Promise(r => setTimeout(r, 100));
  at(380);                                    // the next word's dip, inside the wait
  await new Promise(r => setTimeout(r, 260));
  ok(vvh() === 380, 'typing through the wait never lets a recovery through');

  LG.touch._setMode(false);
  at(900);                                    // leave it as it was found
}

/* The canvas is fixed to the page and fills it, but on a phone the
   visible screen isn't necessarily the whole canvas: a browser toolbar
   can leave the visible window scrolled partway down the page, and
   viewport-fit=cover paints the canvas's bottom edge underneath
   Android's nav buttons. The camera previously centered the player
   within the full canvas, which put the bottom village row behind the
   nav buttons and the top row behind the toolbar, with no way to
   actually see either. Tests the fix: the player is centered within the
   actually-visible band, and the map edges are clamped against that
   band rather than the canvas edges. */
function whatYouCanSee() {
  section('framing the village in the part of the screen you can see');
  const g = LG.game, W = LG.world, TILE = W.TILE;
  const vw = 900, vh = 640;                     // what the fake canvas measures
  const bottomEdge = W.H * TILE, rightEdge = W.W * TILE;
  /* Moves the player far enough into the corner that the camera has
     already stopped scrolling and the player is walking the remaining
     stretch alone -- the specific case that used to be broken. */
  const atCorner = () => { g._debugPlayerAt(rightEdge - TILE, bottomEdge - TILE);
                           g._debugTick(1 / 60); };

  const plain = g._debugSeen();
  ok(plain.top === 0 && plain.bottom === vh && plain.left === 0 && plain.right === vw,
     'a desktop window can see the whole canvas');
  atCorner();
  ok(g.cam.y === bottomEdge - vh, 'and the camera stops at the edge of the world');

  /* Simulates a phone with on-screen nav buttons along the bottom.
     env() is a CSS-only value, so the game reads it via a page element's
     padding (set to the four safe-area insets) — this is all the fake
     browser needs to provide to answer that. */
  const NAV = 48;
  sandbox.getComputedStyle = () => ({
    paddingTop: '0px', paddingRight: '0px',
    paddingBottom: NAV + 'px', paddingLeft: '0px'
  });
  g._debugViewport();
  ok(g._debugSeen().bottom === vh - NAV, 'the buttons take the bottom of the canvas');
  atCorner();
  ok(g.cam.y === bottomEdge - (vh - NAV),
     'so the camera stops that much earlier and the last row of the village clears them');
  const y = (bottomEdge - TILE) - g.cam.y;
  ok(y > 0 && y <= vh - NAV, 'the player standing there is above the buttons, not behind them');

  /* Tests the other end: a visible window scrolled down the page --
     what's left after a keyboard has opened and closed during a conversation. */
  sandbox.visualViewport = { width: 412, height: 540, offsetTop: 100, scale: 1,
                             addEventListener() {} };
  g._debugViewport();
  ok(g._debugSeen().top === 100, 'a window scrolled down the page hides the top of the canvas');
  g._debugPlayerAt(TILE, TILE);
  g._debugTick(1 / 60);
  ok(g.cam.y === -100,
     'and the camera stops that much earlier at the top, so the first row is on screen');

  /* A keyboard opening shouldn't reframe the village camera at all --
     the visible band stays put, and it's the dialogue card (CSS) that
     responds to the keyboard, not the camera. */
  const settled = JSON.stringify(g._debugSeen());
  sandbox.visualViewport.height = 240;
  g._debugViewport();
  ok(JSON.stringify(g._debugSeen()) === settled,
     'a keyboard over the page leaves the framing alone');

  delete sandbox.visualViewport;
  sandbox.getComputedStyle = () => ({ paddingTop: '0px', paddingRight: '0px',
                                      paddingBottom: '0px', paddingLeft: '0px' });
  g._debugViewport();
  const back = g._debugSeen();
  ok(back.top === 0 && back.bottom === vh, 'and it all comes back');
}

/* Escape closes whatever is in the way -- a panel, else the
   conversation -- but never the front-door settings panel, which is
   the only way into the village. Its own sandbox, since the shared one
   ignores window listeners and never finds an open panel. */
function escapeCloses() {
  section('Escape closes a panel, but not the front door');
  const s5 = makeSandbox({});
  const keydowns = [];
  s5.addEventListener = (type, fn) => { if (type === 'keydown') keydowns.push(fn); };
  const panels = ['settings', 'help', 'board', 'ending'];
  const open = () => panels.map(id => s5.document.getElementById(id))
                           .filter(p => p.classList.contains('open'));
  s5.document.querySelector = sel => sel === '.panel.open' ? (open()[0] || null) : null;
  s5.document.querySelectorAll = sel => sel === '.panel.open' ? open() : [];
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s5, { filename: f });
  }
  s5.LG.game.init();
  s5.LG.actors.thoughts = false;
  const el = id => s5.document.getElementById(id);
  const esc = () => keydowns.forEach(fn => fn({ code: 'Escape', key: 'Escape', preventDefault() {} }));
  ok(keydowns.length > 0, 'the game listens for keys');

  ok(el('settings').classList.contains('open'), 'with no key, the front door is up');
  esc();
  ok(el('settings').classList.contains('open'), 'and Escape does not close it while gated');
  ok(s5.LG.game.uiBlocked(), 'so the village stays out of reach');

  s5.LG.game._debugOpenTheDoor();
  el('btnSettings').onclick();
  ok(el('settings').classList.contains('open'), 'past the door, the settings button opens settings');
  esc();
  ok(!el('settings').classList.contains('open'), 'and Escape closes them');

  el('btnHelp').onclick();
  ok(el('help').classList.contains('open'), 'the help button opens help');
  esc();
  ok(!el('help').classList.contains('open'), 'and Escape closes it');
  ok(!s5.LG.game.uiBlocked(), 'leaving the village free to walk in again');

  const n = s5.LG.village.npcs[0];
  s5.LG.dialogue.open(n);
  ok(s5.LG.dialogue.isOpen(), 'a conversation opens');
  el('btnHelp').onclick();
  esc();
  ok(!el('help').classList.contains('open') && s5.LG.dialogue.isOpen(),
     'Escape over a conversation closes the panel on top first');
  esc();
  ok(!s5.LG.dialogue.isOpen(), 'and then the conversation');
}

/* --------------------------------------------------- something not in the catalogue
   A villager may sell what their trade would plausibly have, not only what
   LG.ITEMS lists. The unknown tag becomes an item (mint.js) and the sale
   goes through like any other. */
async function mintedGoods() {
  section('something the game never had can still be sold');
  const real = LG.llm.mintItem;
  let asked = 0, answer = null, lastAsk = null;
  LG.llm.mintItem = async (cfg, o) => { asked++; lastAsk = o; return answer; };
  const shippedRecipes = LG.RECIPES.length;
  LG.config.settings.apiKey = 'not-a-real-key';          // the stub above, so nothing is sent
  LG.time.start(LG.time.day, 0.5);

  const cast = LG.village.npcs;
  const seller = cast.find(n => (n.def.sells || []).length);
  const other = cast.find(n => n !== seller);
  const seed = LG.village.plan.seed, level = LG.config.settings.level;
  const digest = LG.saveMigrate.digestOf(LG.chain.generate({ level: level, seed: seed }));
  ok(LG.dialogue._debugPrompt(seller, null).indexOf('make up a short English [tag]') !== -1,
     'a villager at work is told they can sell what is not listed');

  answer = { thing: true, same: null, en: 'pain au chocolat', full: 'a pain au chocolat',
             name: 'pain au chocolat', icon: '🥐', price: 3, use: 'eat', slot: null, leaves: null };
  seller.till = []; seller.sold = {}; seller.stock = {}; seller.turns = 40;
  seller.nameKnown = false;
  LG.ledger.state.inv.coins = 20;
  const ids = await LG.mint.sale(seller, ['pain_au_chocolat'], 'Voilà.', 'Here you are.');
  ok(ids.length === 1 && ids[0] === 'pain_au_chocolat', 'the unknown tag becomes an item');
  ok(sandbox.document.getElementById('log').innerHTML.indexOf(seller.def.name + ' has') === -1,
     'and the log does not give away a name the traveller has not been told');
  const it = LG.ITEMS.pain_au_chocolat;
  ok(it && it.icon === '🥐' && it.en === 'pain au chocolat' && it.price === 3, 'described the way the helper put it');
  ok(it && it.tags.length === 0, 'with no tags, so the errand generator never picks it');
  ok(LG.saveMigrate.digestOf(LG.chain.generate({ level: level, seed: seed })) === digest,
     'and the same seed still builds the same village');
  ok(LG.trade.commerce(seller, 'sell', ids, 3), 'the sale goes through');
  ok(LG.ledger.count('pain_au_chocolat') === 1 && LG.ledger.count('coins') === 17,
     'the traveller has it, and paid for it');
  ok(LG.dialogue._debugPrompt(seller, null).indexOf('pain au chocolat') !== -1,
     'and the villager is told they sold it');
  if (other) {
    other.stock = {};
    ok(LG.trade.commerce(other, 'sell', ['pain_au_chocolat'], 3) === false,
       'someone else does not sell it just because it exists');
  }

  const n = asked;
  ok((await LG.mint.sale(seller, 'pain_au_chocolat, bread', '', ''))
       .join() === 'pain_au_chocolat,bread', 'a known tag is not asked about again');
  ok(asked === n, 'not even an invented one');
  answer = { thing: true, same: 'bread', en: 'loaf', full: 'a loaf', icon: '🍞', price: 2 };
  ok((await LG.mint.sale(seller, ['baguette_loaf'], '', '')).join() === 'bread',
     'another name for something the game has is that thing');
  answer = { thing: false };
  ok((await LG.mint.sale(seller, ['a_haircut'], '', '')).length === 0,
     'and something that cannot be handed over is nothing');
  answer = null;
  ok((await LG.mint.sale(seller, ['mystery'], '', '')).length === 0, 'no answer is nothing too');

  // What you can do with it from your pockets, the same as anything shipped.
  ok(LG.ITEMS.pain_au_chocolat.use === 'eat', 'something to eat can be eaten');
  answer = { thing: true, same: null, en: 'flask of cider', full: 'a flask of cider', icon: '🍶',
             price: 3, use: 'drink', slot: null, leaves: 'bottle', alcohol: true };
  const cider = (await LG.mint.sale(seller, ['cider_flask'], '', ''))[0];
  ok(cider && LG.ITEMS[cider].leaves === 'bottle', 'and what it comes in is left behind');
  LG.ledger.give(cider, 1);
  LG.ledger.state.tipsy = 0;
  const bottles = LG.ledger.count('bottle');
  ok(LG.pockets.use(cider) && LG.ledger.count(cider) === 0 && LG.ledger.count('bottle') === bottles + 1,
     'drinking it uses it up and leaves the bottle');
  ok(Math.abs(LG.pockets.tipsy() - 1) < 1e-6, 'and cider goes to your head like wine');
  answer = { thing: true, same: null, en: 'rum cake', full: 'a rum cake', icon: '🍰',
             price: 3, use: 'eat', leaves: null, alcohol: true };
  const cake = (await LG.mint.sale(seller, ['rum_cake'], '', ''))[0];
  ok(cake && !LG.ITEMS[cake].alcohol, 'but only a drink can make you tipsy');
  LG.ledger.state.tipsy = 0;
  answer = { thing: true, same: null, en: 'straw hat', full: 'a straw hat', icon: '👒', price: 4,
             use: 'wear', slot: 'head', leaves: null, g: 'f' };
  const hat = (await LG.mint.sale(seller, ['straw_hat'], '', ''))[0];
  LG.ledger.give(hat, 1);
  ok(LG.ITEMS[hat].slot === 'head' && LG.pockets.use(hat) && LG.ledger.state.worn[hat],
     'something to wear can be put on');
  ok(LG.pockets.wornList().indexOf('straw hat') !== -1, 'and the villagers see it worn');
  answer = { thing: true, same: null, en: 'odd cloak', full: 'an odd cloak', icon: '🧥', price: 4,
             use: 'wear', slot: 'tail', leaves: 'teapot_of_doom' };
  const cloak = (await LG.mint.sale(seller, ['odd_cloak'], '', ''))[0];
  ok(cloak && !LG.ITEMS[cloak].use && !LG.ITEMS[cloak].slot && !LG.ITEMS[cloak].leaves,
     'worn somewhere nothing is worn, it is just a thing to carry');

  answer = { thing: true, same: null, en: 'storm lantern', full: 'a storm lantern', icon: '🏮',
             price: 5, use: 'light', glow: 50 };
  const lamp = (await LG.mint.sale(seller, ['storm_lantern'], '', ''))[0];
  LG.ledger.give(lamp, 1);
  ok(LG.ITEMS[lamp].glow === 6, 'a light reaches no further than the brightest the game has');
  ok(LG.pockets.use(lamp) && LG.ledger.state.lit[lamp] && LG.pockets.glow() === 6,
     'and it can be lit, and lights the dark');
  answer = { thing: true, same: null, en: 'tin whistle', full: 'a tin whistle', icon: '🪈',
             price: 2, use: 'play', gm: 'whistle', note: 'C5', rung: false };
  const whistle = (await LG.mint.sale(seller, ['tin_whistle'], '', ''))[0];
  LG.ledger.give(whistle, 1);
  ok(LG.ITEMS[whistle].gm === 'whistle' && LG.ITEMS[whistle].note === 'C5' && !LG.ITEMS[whistle].rung &&
     LG.pockets.use(whistle), 'an instrument can be played, on its own General MIDI instrument');
  answer = { thing: true, same: null, en: 'kazoo', full: 'a kazoo', icon: '🎺',
             price: 2, use: 'play', gm: 'kazoo', note: 'C4' };
  const kazoo = (await LG.mint.sale(seller, ['kazoo'], '', ''))[0];
  ok(kazoo && !LG.ITEMS[kazoo].use, 'one the soundfont has no instrument for is just a thing to carry');
  answer = { thing: true, same: null, en: 'odd flute', full: 'an odd flute', icon: '🪈',
             price: 2, use: 'play', gm: 'flute', note: 'C#4' };
  const flute = (await LG.mint.sale(seller, ['odd_flute'], '', ''))[0];
  ok(flute && !LG.ITEMS[flute].use, 'and so is one on a note the soundfont does not name');
  answer = { thing: true, same: null, en: 'dark candle', full: 'a dark candle', icon: '🕯️',
             price: 2, use: 'light', glow: 0 };
  const dark = (await LG.mint.sale(seller, ['dark_candle'], '', ''))[0];
  ok(dark && !LG.ITEMS[dark].use, 'and so is a light that lights nothing');

  // Something raw comes with what an oven makes of it.
  answer = { thing: true, same: null, en: 'sweet potato', full: 'a sweet potato', icon: '🍠', price: 2,
             use: null, raw: true, recipes: [
               { also: ['unobtainium'], makes: 'soup' },
               { also: ['onion'], makes: 'soup' },
               { also: [], dish: { en: 'sweet potato mash', full: 'a bowl of sweet potato mash', icon: '🥣',
                                   price: 3, use: 'eat', leaves: 'bowl' } },
               { also: [], makes: 'baked_potato' } ] };
  const yam = (await LG.mint.sale(seller, ['sweet_potato'], '', ''))[0];
  const mine = LG.RECIPES.filter(r => r.minted);
  ok(mine.length === 2, 'a raw thing comes with recipes, the impossible one left out and no more than three tried');
  ok(mine.some(r => r.needs[yam] && r.needs.onion && r.makes === 'soup'),
     'one with something the game already has, making a dish it already has');
  const mash = mine.map(r => r.makes).find(k => k !== 'soup');
  ok(mash && LG.ITEMS[mash].use === 'eat' && LG.ITEMS[mash].leaves === 'bowl' && LG.ITEMS[mash].tags.length === 0,
     'and one making a new dish, eaten from a bowl and no errand\'s');
  ok(LG.mint.priceFor(seller, mash) === 0, 'which nobody sells: only an oven makes it');
  ok(lastAsk.recipes.length === shippedRecipes, 'the helper is shown only the shipped recipes, so its prompt stays cacheable');
  ok(LG.RECIPES.every(r => LG.ITEMS[r.makes] && Object.keys(r.needs).every(k => LG.ITEMS[k]) &&
                           ['eat', 'drink'].indexOf(LG.ITEMS[r.makes].use) !== -1),
     'every recipe is still made of real things, and makes something to eat');
  const mashing = mine.find(r => r.makes === mash);
  LG.ledger.give(yam, 1);
  ok(LG.pockets.cook(mashing) && LG.ledger.count(yam) === 0 && LG.ledger.count(mash) === 1,
     'and the oven cooks it');

  answer = { thing: true, same: null, en: 'raw turnip', full: 'a raw turnip', icon: '🥔', price: 1,
             raw: true, recipes: [{ also: [], makes: 'rope' }, { also: ['ghost'], makes: 'soup' }] };
  await LG.mint.sale(seller, ['raw_turnip'], '', '');
  ok(LG.RECIPES.filter(r => r.minted).length === 2, 'a recipe for something inedible, or from nothing, is not one');
  answer = { thing: true, same: null, en: 'clay jug', full: 'a clay jug', icon: '🏺', price: 1,
             raw: false, recipes: [{ also: [], makes: 'soup' }] };
  await LG.mint.sale(seller, ['clay_jug'], '', '');
  ok(LG.RECIPES.filter(r => r.minted).length === 2, 'and nothing that is not raw gets cooked');

  const shot = JSON.parse(JSON.stringify(LG.save.snapshot()));
  ok(shot.minted.some(m => m.id === 'pain_au_chocolat'), 'a save carries it');
  LG.game.newVillage('yet-another-village', true);
  ok(!LG.ITEMS.pain_au_chocolat, 'a new village does not have it');
  ok(LG.RECIPES.length === shippedRecipes, 'or its recipes');
  ok(LG.save.restore(shot) === null, 'the save loads');
  ok(LG.ITEMS.pain_au_chocolat && LG.ledger.count('pain_au_chocolat') === 1,
     'and it is back, in the traveller’s pocket');
  ok(LG.mint.priceFor(LG.village.npcs.find(x => x.id === seller.id), 'pain_au_chocolat') === 3,
     'still sold by the one who sold it');
  ok(LG.ITEMS.pain_au_chocolat.use === 'eat' && LG.ITEMS[hat] && LG.ITEMS[hat].slot === 'head',
     'still to be eaten, or worn');
  ok(LG.ledger.state.worn[hat], 'and the hat is still on');
  ok(LG.ledger.state.lit[lamp] && LG.ITEMS[lamp].glow === 6, 'the lantern is still lit');
  ok(LG.ITEMS[whistle].gm === 'whistle' && LG.ITEMS[whistle].note === 'C5', 'and the whistle still plays');
  ok(LG.RECIPES.filter(r => r.minted).length === 2 && LG.ledger.count(mash) === 1,
     'the sweet potato\'s recipes are back, and so is the mash');

  // "(worn)" agrees with a minted thing, in the languages where it has to.
  LG.mint.restore([{ id: 'shawl', en: 'shawl', icon: '🧣', price: 3, use: 'wear', slot: 'neck',
                     names: { ru: 'шаль' }, g: { ru: 'f', fr: 'zz' } }]);
  ok(LG.wornMark('shawl', 'ru') === '(надета)', 'a feminine shawl is надета in Russian');
  ok(!LG.ITEMS.shawl.g.fr, 'and a gender French does not have is dropped');
  LG.mint.restore([{ id: 'torch', en: 'torch', icon: '🔥', price: 2, use: 'light', glow: 3,
                     g: { ar: 'f' } }]);
  ok(LG.litMark('torch', 'ar') === LG.LIT.ar.f, '"(lit)" agrees in Arabic, where only lights have a gender');

  // A drink that goes to your head still does after a save.
  LG.mint.restore([{ id: 'mead', en: 'mead', icon: '🍯', price: 4, use: 'drink', alcohol: true }]);
  ok(LG.ITEMS.mead.alcohol === true && LG.mint.saved()[0].alcohol === true,
     'a minted drink stays alcoholic through a save');

  LG.llm.mintItem = real;

  // The real call sends a strict schema, built from the same lists as the prompt.
  const sent = [];
  const realFetch = sandbox.fetch, audit = LG.llm.audit;
  sandbox.fetch = async (url, init) => {
    if ((!init || !init.body) && url.indexOf('/endpoints') !== -1)
      return { ok: true, json: async () => ({ data: { endpoints: [
        { supported_parameters: ['structured_outputs'],
          pricing: { prompt: '0.0000001', completion: '0.0000004' } }] } }) };
    if (!init || !init.body) return { ok: true, json: async () => ({ data: [] }) };
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({
      choices: [{ message: { content: '{"thing": false}' }, finish_reason: 'stop' }] }) };
  };
  LG.llm.audit = false;
  const model = { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash' };
  try {
    await LG.llm.probe(model);
    await LG.llm.mintItem(model, { npcName: 'Ana', tag: 'x', known: ['bread: bread'], langName: 'Russian',
                                   slots: ['head', 'neck'], containers: ['bottle'], genders: ['m', 'f'],
                                   instruments: [], recipes: [] });
  } finally {
    sandbox.fetch = realFetch;
    LG.llm.audit = audit;
  }
  const js = sent[0] && sent[0].response_format && sent[0].response_format.json_schema;
  const sp = js && js.schema.properties;
  ok(js && js.strict && js.schema.additionalProperties === false &&
     js.schema.required.length === Object.keys(sp).length,
     'the mint call sends a strict schema, every field required');
  ok(sp && sp.alcohol.type === 'boolean' && sp.slot.enum.join() === 'head,neck,' &&
     sp.g.enum.join() === 'm,f,',
     'with the slots and genders the game has as its only choices');
  const rp = sp && sp.recipes.items;
  ok(rp && rp.additionalProperties === false && rp.properties.dish.anyOf[0].properties.alcohol,
     'and a new dish is described the same way, alcohol included');
}

beliefsRevised().then(villagersTalking);

/* ------------------------------------------------------------- the wire
   On a slow or flaky connection no call waits for ever, the player's own
   line goes out ahead of the village's chatter, a background call that
   waited too long to go out is never sent, and what the model lookups
   found is kept for the next load (see "the wire" in llm.js). Its own
   sandbox, with the wire's limits cut to milliseconds. */
async function theWire() {
  section('on a slow connection nothing waits for ever, and the player goes first');
  const fresh = st => {
    const sb = makeSandbox(st || {});
    for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
    sb.LG.llm.audit = false;
    return sb;
  };
  const tick = ms => new Promise(r => setTimeout(r, ms || 0));
  const sb = fresh(), L = sb.LG.llm;
  Object.assign(L._wire, { playerMs: 150, backgroundMs: 100, lookupMs: 50, staleMs: 120, retryMs: 5 });
  const or = { apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash' };
  const lookup = () => ({ ok: true, json: async () => ({ data: { endpoints: [] } }) });
  const answer = content => ({ ok: true, status: 200, json: async () => ({
    choices: [{ message: { content: content }, finish_reason: 'stop' }] }) });
  const speak = () => L.speak(or, 'You are Mira.', [{ role: 'user', content: 'hi' }], null, { who: 'Mira' });
  const chat = who => L.converse(or, { me: { name: who, job: 'the baker' }, them: { name: 'Olo', job: 'the fisher' },
                                       langName: 'Russian' });
  const isPlayer = init => JSON.parse(init.body).messages[0].content === 'You are Mira.';

  // A request that never answers.
  sb.fetch = async (url, init) => (!init || !init.body) ? lookup() : new Promise(() => {});
  let err = null, t0 = Date.now();
  try { await speak(); } catch (e) { err = e; }
  ok(err && /No answer from the API/.test(err.message) && Date.now() - t0 < 2000,
     'a reply that never comes is given up on, and says why' + (err ? ' (' + err.message + ')' : ''));
  t0 = Date.now();
  ok(await chat('Petra') === null && Date.now() - t0 < 2000,
     'and a line between villagers that never comes fails closed, rather than holding its place for good');

  // The lanes.
  const out = [];                        // requests on the wire: { player, priority, done }
  let mostBackground = 0;
  sb.fetch = (url, init) => {
    if (!init || !init.body) return Promise.resolve(lookup());
    return new Promise(resolve => {
      const r = { player: isPlayer(init), priority: init.priority };
      r.done = () => { out.splice(out.indexOf(r), 1); resolve(answer(r.player ? '{"say": "Da."}' : '{"say": "Da.", "translation": "Yes."}')); };
      out.push(r);
      mostBackground = Math.max(mostBackground, out.filter(x => !x.player).length);
    });
  };
  Object.assign(L._wire, { playerMs: 5000, backgroundMs: 5000, staleMs: 5000 });
  const chats = ['A', 'B', 'C', 'D', 'E'].map(chat);
  await tick(20);
  ok(out.length === 3 && out.every(r => !r.player), 'five background calls asked for, three go out at once (' + out.length + ')');
  ok(out.every(r => r.priority === 'low'), 'and fetch is told they are low priority');
  const reply = speak();
  await tick(20);
  const mine = out.find(r => r.player);
  ok(!!mine && mine.priority === 'high', 'the player\'s line goes out at once, ahead of the queue, at high priority');
  out.filter(r => !r.player)[0].done();
  await tick(20);
  ok(out.filter(r => !r.player).length === 2, 'while it is out, no background call takes the freed place');
  mine.done();
  ok((await reply).say === 'Da.', 'and its answer comes back');
  await tick(20);
  ok(out.filter(r => !r.player).length === 3, 'once it is back, the queue moves again');
  while (out.length) { out[0].done(); await tick(5); }
  const said = await Promise.all(chats);
  ok(said.every(x => x && x.say === 'Da.') && mostBackground === 3,
     'every background call is answered in the end, never more than three at a time (' + mostBackground + ')');

  // A background call that waits too long is dropped, unsent.
  Object.assign(L._wire, { playerMs: 400, staleMs: 80 });
  const sent = [];
  sb.fetch = (url, init) => {
    if (!init || !init.body) return Promise.resolve(lookup());
    sent.push(isPlayer(init) ? 'player' : 'background');
    return new Promise(() => {});
  };
  const stuck = speak().catch(e => e);
  await tick(10);
  t0 = Date.now();
  const late = await chat('Petra');
  ok(late === null && Date.now() - t0 < 300 && sent.join() === 'player',
     'a background call that waited behind a stalled reply too long is dropped without being sent (' + sent.join() + ')');
  ok(/No answer/.test((await stuck).message), 'and the stalled reply gives up on its own time');

  // A dropped connection: the player's line goes again once; a background call doesn't.
  Object.assign(L._wire, { playerMs: 5000, backgroundMs: 5000, staleMs: 5000 });
  let tries = 0;
  sb.fetch = async (url, init) => {
    if (!init || !init.body) return lookup();
    tries++;
    if (tries === 1) throw new TypeError('Failed to fetch');
    return answer('{"say": "Da."}');
  };
  const again = await speak();
  ok(again && again.say === 'Da.' && tries === 2, 'a reply that could not connect is asked again once, and arrives (' + tries + ' tries)');
  tries = 0;
  sb.fetch = async (url, init) => {
    if (!init || !init.body) return lookup();
    tries++;
    throw new TypeError('Failed to fetch');
  };
  err = null;
  try { await speak(); } catch (e) { err = e; }
  ok(tries === 2 && err && /Could not reach the API/.test(err.message),
     'twice without an answer, it says it could not reach the API (' + tries + ' tries)');
  tries = 0;
  ok(await chat('Petra') === null && tries === 1, 'a background call is not asked again (' + tries + ')');
  tries = 0;
  sb.fetch = async (url, init) => {
    if (!init || !init.body) return lookup();
    tries++;
    return { ok: true, status: 200, json: async () => { throw new TypeError('network error'); } };
  };
  err = null;
  try { await speak(); } catch (e) { err = e; }
  ok(tries === 1 && err && /dropped before the answer arrived/.test(err.message),
     'an answer cut off partway is not asked for again, since it may already be paid for (' + tries + (err ? ', ' + err.message : '') + ')');

  section('what the model lookups found is kept for the next load');
  const store = {}, gets = [];
  const listing = { ok: true, json: async () => ({ data: { endpoints: [
    { supported_parameters: ['structured_outputs'], pricing: { prompt: '0.0000001', completion: '0.0000004' } }] } }) };
  let first = fresh(store);
  first.fetch = async (url, init) => {
    if (init && init.body) throw new Error('no calls here');
    gets.push(url);
    return listing;
  };
  await first.LG.llm.probe(or);
  ok(gets.length > 0 && gets.every(u => /\/endpoints$/.test(u)),
     'a lookup reads each model\'s own listing, never the whole model list (' + gets.length + ' lookups)');
  ok(first.LG.llm.schemaOK(or), 'and finds the model takes a schema');
  gets.length = 0;
  const second = fresh(store);
  second.fetch = async (url, init) => { gets.push(url); return listing; };
  ok(second.LG.llm.schemaOK(or), 'reloaded, it knows that before asking anything');
  await second.LG.llm.probe(or);
  ok(gets.length === 0, 'and asks nothing (' + gets.length + ' lookups)');
  const kept = JSON.parse(store['lg-lookups']);
  Object.keys(kept.schema).concat(Object.keys(kept.price)).forEach(k => {
    (kept.schema[k] || kept.price[k]).at -= 25 * 60 * 60 * 1000;
  });
  store['lg-lookups'] = JSON.stringify(kept);
  const third = fresh(store);
  third.fetch = async (url, init) => { gets.push(url); return listing; };
  await third.LG.llm.probe(or);
  ok(gets.length > 0, 'a day later, it looks again');
  const failStore = {};
  const offline = fresh(failStore);
  offline.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await offline.LG.llm.probe(or);
  const keptOff = failStore['lg-lookups'] ? JSON.parse(failStore['lg-lookups']) : { schema: {}, price: {} };
  ok(!Object.keys(keptOff.schema).length && !Object.keys(keptOff.price).length,
     'a lookup that failed is not kept, so the next load tries again');
}

/* The village behind a conversation or a panel is drawn at less than the
   full rate, so the page keeps up with the typing (see frameCap() in game.js). */
function framePacing() {
  section('behind a conversation or a panel the village is drawn less often');
  const cap = LG.game._frameCap;
  LG.game._debugOpenTheDoor();
  ok(cap() === 0, 'out in the village nothing holds a frame back');
  LG.dialogue.open(LG.village.npcs[0]);
  ok(cap() === 30, 'behind a conversation it is drawn at thirty frames a second');
  LG.dialogue.close();
  ok(cap() === 0, 'and at the full rate again once it is over');
}
