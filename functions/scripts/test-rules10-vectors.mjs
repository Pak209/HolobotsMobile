// duel-rules-10: the core against the 15 whole fights (v), the 23 edge fights (w) and the chin table. Every expected value and every mark (a digest each 60 ticks) must
// match; the first differing mark says in which two seconds to look.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { F } from './lib/fight-replay-helpers.mjs';
import { readVector, replayVector, vectorNames, vectorRules } from './lib/rules10-vectors.mjs';

const names = vectorNames();
test('all vectors are there', () => assert.equal(names.length, 38));

for (const file of names) test(`vector ${file}`, () => {
  const v = readVector(file), { out } = replayVector(v);
  const bad = v.expect.marks.findIndex(([t, d], i) => out.marks[i]?.[0] !== t || out.marks[i]?.[1] !== d);
  assert.equal(bad, -1, `first differing mark: tick ${v.expect.marks[bad]?.[0]}`);
  assert.deepEqual(out, v.expect);
});

test('the vectors can fail: one flipped input, and each number they pin, changes at least one of them', () => {
  const all = names.map(readVector), differs = (v, w) => JSON.stringify(replayVector(w).out) !== JSON.stringify(v.expect);
  for (const v of all.filter((x) => x.inputs[0].length > 0)) { const inputs = structuredClone(v.inputs); inputs[0][0][3] ^= 1; assert.ok(differs(v, { ...v, inputs }), v.name); }
  // about a tenth up; a switch the other way; a share that is already whole, down
  const bump = (k, x) => (k.startsWith('flash') ? 1 - x : k === 'rebootEscapePm' ? x - 100 : Math.max(x + 1, Math.round(x * 1.1)));
  // OVERHEAT is reached by no fight of ordinary length: the chin table below pins its two numbers.
  for (const k of F.KO_KEYS.filter((k) => !k.startsWith('overheat')))
    assert.ok(all.some((v) => differs(v, { ...v, ko: { ...v.ko, [k]: bump(k, v.ko[k]) } })), k);
  for (const k of F.KO_ROW_KEYS)
    assert.ok(all.some((v) => differs(v, { ...v, rows: v.rows.map((r) => ({ ...r, [k]: k === 'takePm' ? Math.max(0, r[k] - 100) : bump(k, r[k]) })) })), k);
});

test('the chin table: health, row, earlier rocks and OVERHEAT', () => {
  const t = JSON.parse(readFileSync(new URL('./fixtures/duel-rules-10/chin-table.json', import.meta.url), 'utf8')), { rules, chase, attrs, tempo } = vectorRules(readVector('v00-idle.json'));
  assert.deepEqual(Object.fromEntries(F.KO_KEYS.map((k) => [k, F.KO_DEFAULTS[k]])), t.ko, 'the table is about the default block');
  for (const row of t.rows) {
    const c = new F.FightCore(rules, '00'.repeat(32), chase, attrs, tempo), f = c.F[0];
    f.hp = row.hp; f.maxHp = row.maxHp; f.row = { ...f.row, chinPm: row.rowChinPm }; f.chinMulPm = row.chinMulPm; c.tick = row.tick;
    assert.equal(c.koChin(f, c.ko), row.chin, JSON.stringify(row));
  }
});
