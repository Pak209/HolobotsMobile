import { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { readRulesText, initTestEnvWithRules } from '../src/helpers';

// desktop-telemetry-1 (ruling 4, 2026-12-02): telemetry/{uid} (limits meta), telemetryBatches and telemetryCrashes are written only by
// the desktopTelemetry callable (Admin SDK) and never read by any client, own or foreign.
//
// GUARD: the deny case passes on 51155cf too (the default deny already covers telemetry/**); the explicit block in firestore.rules only
// documents the intent. Its control is the second case below: a copy of the rules with one owner-read allow added on telemetry must let
// alice read her own docs, which proves the deny assertions would catch a loosened rule.
const PATHS = ['telemetry/alice', 'telemetry/alice/telemetryBatches/b1', 'telemetry/alice/telemetryCrashes/c1'];
const META = { schemaVersion: 'desktop-telemetry-meta-1', hour: 497000, hourCalls: 1, day: '2026-12-02', dayItems: 3, dayCrashes: 0 };

async function seed(env: RulesTestEnvironment) {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, PATHS[0]), META);
    await setDoc(doc(db, PATHS[1]), { schemaVersion: 'desktop-telemetry-1', items: [{ n: 'session_start', t: 0 }] });
    await setDoc(doc(db, PATHS[2]), { schemaVersion: 'desktop-telemetry-1', m: 'NullReferenceException', fp: '0123456789abcdef' });
  });
}

describe('telemetry is server-only (desktop-telemetry-1)', () => {
  let env: RulesTestEnvironment;
  let loosened: RulesTestEnvironment;
  beforeAll(async () => {
    if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Local emulator required');
    env = await initTestEnvWithRules(readRulesText(), 'demo-holobots-telemetry-rules');
    const rules = readRulesText();
    const marker = '    // ---- default deny';
    if (!rules.includes(marker)) throw new Error('control: default-deny marker not found');
    loosened = await initTestEnvWithRules(
      rules.replace(marker, '    match /telemetry/{uid}/{document=**} { allow read: if request.auth != null && request.auth.uid == uid; }\n' + marker),
      'demo-holobots-telemetry-knownbad');
    await seed(env);
    await seed(loosened);
  });
  afterAll(async () => { await env?.cleanup(); await loosened?.cleanup(); });

  for (const actor of ['alice', 'bob', null] as const) {
    it(`denies get, set, update, delete and list of telemetry for ${actor ?? 'anonymous'}`, async () => {
      const db = actor ? env.authenticatedContext(actor).firestore() : env.unauthenticatedContext().firestore();
      for (const p of PATHS) {
        await assertFails(getDoc(doc(db, p)));
        await assertFails(setDoc(doc(db, p), { forged: true }));
        await assertFails(updateDoc(doc(db, p), { hourCalls: 0 }));
        await assertFails(deleteDoc(doc(db, p)));
      }
      await assertFails(getDocs(collection(db, 'telemetry')));
      await assertFails(getDocs(collection(db, 'telemetry/alice/telemetryBatches')));
      await assertFails(getDocs(collection(db, 'telemetry/alice/telemetryCrashes')));
      await assertFails(setDoc(doc(db, 'telemetry/alice/telemetryBatches/forged'), { items: [] }));
      if (actor) await assertFails(setDoc(doc(db, `telemetry/${actor}`), META));
    });
  }

  it('known-bad control: a rules copy with an owner-read allow lets alice read her own telemetry (so the deny case can fail)', async () => {
    const alice = loosened.authenticatedContext('alice').firestore();
    for (const p of PATHS) await assertSucceeds(getDoc(doc(alice, p)));
    await assertFails(getDoc(doc(loosened.authenticatedContext('bob').firestore(), PATHS[0])));
  });
});
