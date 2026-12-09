import { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { readRulesText, initTestEnvWithRules } from '../src/helpers';

// C4.2 cup lease sweep: arenaCupLeaseSweep/state (where a capped sweep run stopped) is written only by the scheduled
// arenaCupLeaseSweep (Admin SDK) and never read or written by any client.
//
// On main the suite is red for one stated reason: beforeAll finds no explicit arenaCupLeaseSweep block in firestore.rules. The deny
// cases alone would pass there too (the default deny already covers arenaCupLeaseSweep/**); the explicit block documents the intent.
// Their control is the last case: a copy of the rules with a signed-in read and write allow added on the path lets alice read and
// overwrite the cursor, which proves the deny assertions would catch a loosened rule.
const STATE = 'arenaCupLeaseSweep/state';
const DATA = { schemaVersion: 'cup-lease-sweep-state-1', cursor: 'lease-id', updatedAtMs: 1 };

async function seed(env: RulesTestEnvironment) {
  await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), STATE), DATA); });
}

describe('the cup lease sweep state is server-only (C4.2)', () => {
  let env: RulesTestEnvironment;
  let loosened: RulesTestEnvironment;
  beforeAll(async () => {
    if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw new Error('Local emulator required');
    env = await initTestEnvWithRules(readRulesText(), 'demo-holobots-cup-sweep-rules');
    const rules = readRulesText();
    const marker = '    // ---- default deny';
    if (!rules.includes(marker)) throw new Error('control: default-deny marker not found');
    if (!rules.includes('match /arenaCupLeaseSweep/{document=**}')) throw new Error('the explicit arenaCupLeaseSweep deny block is missing from firestore.rules');
    loosened = await initTestEnvWithRules(
      rules.replace(marker, '    match /arenaCupLeaseSweep/{document=**} { allow read, write: if request.auth != null; }\n' + marker),
      'demo-holobots-cup-sweep-knownbad');
    await seed(env);
    await seed(loosened);
  });
  afterAll(async () => { await env?.cleanup(); await loosened?.cleanup(); });

  for (const actor of ['alice', null] as const) {
    it(`denies get, set, update, delete and list of the sweep state for ${actor ?? 'anonymous'}`, async () => {
      const db = actor ? env.authenticatedContext(actor).firestore() : env.unauthenticatedContext().firestore();
      await assertFails(getDoc(doc(db, STATE)));
      await assertFails(setDoc(doc(db, STATE), { ...DATA, cursor: null }));
      await assertFails(updateDoc(doc(db, STATE), { cursor: 'forged' }));
      await assertFails(deleteDoc(doc(db, STATE)));
      await assertFails(getDocs(collection(db, 'arenaCupLeaseSweep')));
      await assertFails(setDoc(doc(db, 'arenaCupLeaseSweep/other'), DATA));
    });
  }

  it('known-bad control: a rules copy with a signed-in allow lets alice read and overwrite the cursor (so the deny case can fail)', async () => {
    const alice = loosened.authenticatedContext('alice').firestore();
    await assertSucceeds(getDoc(doc(alice, STATE)));
    await assertSucceeds(setDoc(doc(alice, STATE), { ...DATA, cursor: null }));
    await assertFails(getDoc(doc(loosened.unauthenticatedContext().firestore(), STATE)));
  });
});
