// heal-raw-rows-1 (owner decision 2026-12-04): duelHealingHost issue validates the RAW stored
// holobotVitals rows BEFORE auto-heal-1's effectiveVitals (functions/src/duels/duelHealingHost.ts issueRunVitals), as the rival,
// Arena, zone and workshop hosts do (rivalHealth.storedLedger). effectiveVitals reads an unstamped row as full, so before this
// fix an unstamped -1/150 or 151/150 row opened the run at 150/150.
// H1 the malformed rows fail closed (health_unavailable); H2 the refusal set matches the rival host's ledger check row for row;
// H3 every well-formed row reads exactly as before (auto-heal regen, unstamped = full, c3 seeding, holobot_ko on a fielded 0).
// Red before this change: issueRunVitals does not exist. Red with the validation moved after effectiveVitals: H1, H2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { issueRunVitals } = require('../lib/duels/duelHealingHost.js');
const { requireLivingVitals } = require('../lib/lib/rivalHealth.js');
const { effectiveRow, AUTO_HEAL_FULL_MS } = require('../lib/lib/autoHeal.js');

const T = Date.UTC(2026, 11, 4, 12), HOUR = 3_600_000;
const BOTS = [{ name: 'SHADOW', level: 1 }, { name: 'ACE', level: 1 }, { name: 'KUMA', level: 1 }];
const SQUAD = ['shadow', 'ace', 'kuma'];
const profile = holobotVitals => ({ holobots: BOTS, ...(holobotVitals === undefined ? {} : { holobotVitals }) });
const code = f => { try { f(); return null; } catch (e) { return e.code ?? e.message; } };
const issue = (vitals, fielded = ['ace'], now = T) => issueRunVitals(profile(vitals), SQUAD, fielded, now);
const MAX = issue(undefined).vitals.ace.maxHealth;

const MALFORMED = {
  'unstamped -1/max': { currentHealth: -1, maxHealth: MAX },
  'unstamped max+1/max': { currentHealth: MAX + 1, maxHealth: MAX },
  'stamped -1/max': { currentHealth: -1, maxHealth: MAX, hpUpdatedAt: T },
  'stamped max+1/max': { currentHealth: MAX + 1, maxHealth: MAX, hpUpdatedAt: T },
  'max 0': { currentHealth: 0, maxHealth: 0 },
  'max -5': { currentHealth: -10, maxHealth: -5 },
  'string HP': { currentHealth: '100', maxHealth: MAX },
  'missing HP': { maxHealth: MAX },
  'infinite HP': { currentHealth: Infinity, maxHealth: Infinity },
  'NaN HP': { currentHealth: NaN, maxHealth: MAX },
  'string stamp': { currentHealth: 40, maxHealth: MAX, hpUpdatedAt: 'x' },
  'null stamp': { currentHealth: 40, maxHealth: MAX, hpUpdatedAt: null },
  'null row': null,
  'string row': 'x',
  'array row': [],
};
const WELL_FORMED = {
  'full unstamped': { currentHealth: MAX, maxHealth: MAX },
  'damaged unstamped (reads full)': { currentHealth: 40, maxHealth: MAX },
  'KO unstamped (reads full)': { currentHealth: 0, maxHealth: MAX },
  'damaged stamped 1 h ago': { currentHealth: 40, maxHealth: MAX, hpUpdatedAt: T - HOUR },
  'KO stamped now': { currentHealth: 0, maxHealth: MAX, hpUpdatedAt: T },
  'stamp in the future': { currentHealth: 40, maxHealth: MAX, hpUpdatedAt: T + HOUR },
  'fractional HP stamped': { currentHealth: 12.5, maxHealth: MAX, hpUpdatedAt: T - 10 * 60_000 },
};

test('H1 raw rows before effectiveVitals: unstamped -1/max and max+1/max rows on the fielded bot fail closed (no run at full)', () => {
  assert.equal(code(() => issue({ ace: { currentHealth: -1, maxHealth: MAX } })), 'health_unavailable');
  assert.equal(code(() => issue({ ace: { currentHealth: MAX + 1, maxHealth: MAX } })), 'health_unavailable');
  // benched and non-squad bots too: the whole stored ledger is checked, as rivalHealth.storedLedger does
  assert.equal(code(() => issue({ kuma: { currentHealth: -1, maxHealth: MAX } })), 'health_unavailable');
  assert.equal(code(() => issueRunVitals(profile({ wolf: { currentHealth: -1, maxHealth: 150 } }), SQUAD, ['ace'], T)), 'health_unavailable');
  for (const [name, row] of Object.entries(MALFORMED)) assert.equal(code(() => issue({ ace: row })), 'health_unavailable', name);
  // a malformed container still fails closed (unchanged)
  for (const bad of [null, 'x', [], 5]) assert.equal(code(() => issue(bad)), 'health_unavailable', JSON.stringify(bad));
});

test('H2 parity: duelHealingHost refuses a stored row exactly when the rival host\'s ledger check does', () => {
  for (const [name, row] of Object.entries({ ...MALFORMED, ...WELL_FORMED })) {
    const p = profile({ ace: row });
    const rival = code(() => requireLivingVitals(p, [], T)); // [] = validate the ledger only (rivalHealth.ts)
    const duel = code(() => issueRunVitals(p, SQUAD, [], T)); // [] fielded = no holobot_ko in play
    assert.equal(rival === 'unavailable', duel === 'health_unavailable', `${name}: rival ${rival}, duel ${duel}`);
    assert.ok(rival === null || rival === 'unavailable', `${name}: rival ${rival}`);
    assert.ok(duel === null || duel === 'health_unavailable', `${name}: duel ${duel}`);
  }
});

test('H3 well-formed rows read as before: auto-heal regen, unstamped = full, c3 seeding, KO rules', () => {
  // no ledger: every squad bot seeded at max (c3)
  const fresh = issue(undefined);
  assert.deepEqual(Object.keys(fresh.seeded), SQUAD);
  for (const id of SQUAD) assert.deepEqual(fresh.vitals[id], fresh.seeded[id]);
  // each well-formed row on a benched bot: the run reads auto-heal's effective row, nothing seeded for it
  for (const [name, row] of Object.entries(WELL_FORMED)) {
    const r = issue({ kuma: row }, ['ace']);
    assert.deepEqual(r.vitals.kuma, effectiveRow(row, T), name);
    assert.equal(Object.hasOwn(r.seeded, 'kuma'), false, name);
    assert.deepEqual(Object.keys(r.seeded), ['shadow', 'ace'], name);
  }
  // concrete regen numbers: 40 stamped 1 h ago gains floor(max/6); unstamped damaged reads full; full after 6 h
  assert.equal(issue({ ace: WELL_FORMED['damaged stamped 1 h ago'] }).vitals.ace.currentHealth, 40 + Math.floor(MAX * HOUR / AUTO_HEAL_FULL_MS));
  assert.equal(issue({ ace: WELL_FORMED['damaged unstamped (reads full)'] }).vitals.ace.currentHealth, MAX);
  assert.equal(issue({ ace: { currentHealth: 0, maxHealth: MAX, hpUpdatedAt: T - AUTO_HEAL_FULL_MS } }).vitals.ace.currentHealth, MAX);
  // a fielded bot at effective 0 is holobot_ko; benched at 0 is admitted at 0; a regen tick lifts it off 0
  assert.equal(code(() => issue({ ace: { currentHealth: 0, maxHealth: MAX, hpUpdatedAt: T } }, ['ace'])), 'holobot_ko');
  assert.equal(issue({ ace: { currentHealth: 0, maxHealth: MAX, hpUpdatedAt: T } }, ['shadow']).vitals.ace.currentHealth, 0);
  assert.ok(issue({ ace: { currentHealth: 0, maxHealth: MAX, hpUpdatedAt: T - HOUR } }, ['ace']).vitals.ace.currentHealth > 0);
  // extra rows for bots outside the squad are not copied into the run
  const extra = issueRunVitals(profile({ wolf: { currentHealth: 10, maxHealth: 150, hpUpdatedAt: T } }), SQUAD, ['ace'], T);
  assert.equal(Object.hasOwn(extra.vitals, 'wolf'), false);
  // the run rows are plain (no hpUpdatedAt on the record: the duel-healing-1 shape)
  assert.equal(Object.hasOwn(issue({ ace: WELL_FORMED['damaged stamped 1 h ago'] }).vitals.ace, 'hpUpdatedAt'), false);
});
