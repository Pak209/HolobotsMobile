// Account deletion removes every uid-keyed Firestore tree (cloud review 2026-10-01 #2).
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Loopback demo emulator required; production forbidden');
const { db } = require('../lib/admin.js');
const { deleteUserData } = require('../lib/account/deleteUserAccount.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');

test('deleteUserData removes pilot trees including Arena leases, matches and receipts; other pilots untouched', async () => {
  const uid = `del_${Date.now()}`, other = `${uid}_other`;
  for (const u of [uid, other]) {
    await db.doc(`users/${u}`).set({ holobots: [], buddyUnits: 0, storyFlags: { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true } });
    await db.doc(`users/${u}/fitness_daily/2026-10-01`).set({ steps: 1 });
    await db.doc(`wildEncounterSessions/${u}`).set({ enabled: true });
    await db.doc(`wildEncounterSessions/${u}/receipts/r1`).set({ digest: 'x' });
    await transactRivalBattle(db, u, { operation: 'issue' }, Date.now(), () => 0, {issueLegacy:true}); // Historical empty-squad deletion fixture.
    await transactHoloZoneRun(db, u, { operation: 'issue', zoneId: 'neonforest' });
    await db.doc(`arenaMatches/${u}`).set({ schemaVersion: 'arena-healing-1', recordSchemaVersion: 'arena-match-1', matchId: 'am_delete_fixture', open: true });
    await db.doc(`arenaMatches/${u}/matches/am_delete_fixture`).set({ matchId: 'am_delete_fixture', ownerUid: u, entryReceipt: { amount: 50 }, settlementReceipt: { outcome: 'win' } });
    await db.doc(`arenaMatches/${u}/requests/entry_1`).set({ identity: 'delete_fixture', matchId: 'am_delete_fixture' });
    await db.doc(`arenaBrackets/${u}`).set({schemaVersion:'arena-bracket-1'});
    await db.doc(`arenaBrackets/${u}/brackets/am_delete_fixture`).set({round:2,playerAlive:true});
    await db.doc(`arenaBrackets/${u}/brackets/am_delete_fixture/receipts/round_1`).set({winnerId:'player'});
    // desktop-telemetry-1: the limits meta doc and both TTL subcollections.
    await db.doc(`telemetry/${u}`).set({ schemaVersion: 'desktop-telemetry-meta-1', hourCalls: 1 });
    await db.doc(`telemetry/${u}/telemetryBatches/b1`).set({ items: [{ n: 'session_start', t: 0 }] });
    await db.doc(`telemetry/${u}/telemetryCrashes/c1`).set({ m: 'NullReferenceException', fp: '0123456789abcdef' });
  }
  assert.equal((await db.doc(`holoZoneRuns/${uid}`).get()).exists, true, 'HoloZone runs doc exists');
  assert.equal((await db.collection(`rivalBattles/${uid}/battles`).get()).size, 1);
  assert.equal((await db.doc(`rivalBattles/${uid}`).get()).exists, true, 'open-battle ledger exists');
  await deleteUserData(db, uid);
  for (const path of [`users/${uid}`, `users/${uid}/fitness_daily/2026-10-01`, `wildEncounterSessions/${uid}`, `wildEncounterSessions/${uid}/receipts/r1`, `rivalBattles/${uid}`, `holoZoneRuns/${uid}`, `arenaMatches/${uid}`, `arenaMatches/${uid}/matches/am_delete_fixture`, `arenaMatches/${uid}/requests/entry_1`, `arenaBrackets/${uid}`, `arenaBrackets/${uid}/brackets/am_delete_fixture`, `arenaBrackets/${uid}/brackets/am_delete_fixture/receipts/round_1`, `telemetry/${uid}`, `telemetry/${uid}/telemetryBatches/b1`, `telemetry/${uid}/telemetryCrashes/c1`]) {
    assert.equal((await db.doc(path).get()).exists, false, path);
  }
  assert.equal((await db.collection(`rivalBattles/${uid}/battles`).get()).size, 0);
  assert.equal((await db.doc(`users/${other}`).get()).exists, true);
  assert.equal((await db.doc(`wildEncounterSessions/${other}/receipts/r1`).get()).exists, true);
  assert.equal((await db.collection(`rivalBattles/${other}/battles`).get()).size, 1);
  assert.equal((await db.doc(`holoZoneRuns/${other}`).get()).exists, true);
  assert.equal((await db.doc(`arenaMatches/${other}`).get()).exists, true);
  assert.equal((await db.collection(`arenaMatches/${other}/matches`).get()).size, 1);
  assert.equal((await db.collection(`arenaMatches/${other}/requests`).get()).size, 1);
  assert.equal((await db.doc(`arenaBrackets/${other}`).get()).exists,true);
  assert.equal((await db.doc(`arenaBrackets/${other}/brackets/am_delete_fixture`).get()).exists,true);
  assert.equal((await db.doc(`arenaBrackets/${other}/brackets/am_delete_fixture/receipts/round_1`).get()).exists,true);
  for (const path of [`telemetry/${other}`, `telemetry/${other}/telemetryBatches/b1`, `telemetry/${other}/telemetryCrashes/c1`]) assert.equal((await db.doc(path).get()).exists, true, path);
});

// Firestore does not cascade subcollections when a parent doc is already absent.
test('deleteUserData removes orphaned Arena receipt and match subcollections', async () => {
  const uid = `del_arena_orphan_${Date.now()}`;
  await db.doc(`arenaMatches/${uid}/matches/am_orphan`).set({ matchId: 'am_orphan' });
  await db.doc(`arenaMatches/${uid}/requests/entry_orphan`).set({ matchId: 'am_orphan' });
  await db.doc(`arenaBrackets/${uid}/brackets/am_orphan`).set({round:1});
  await db.doc(`arenaBrackets/${uid}/brackets/am_orphan/receipts/round_1`).set({winnerId:'player'});
  assert.equal((await db.doc(`arenaMatches/${uid}`).get()).exists, false);
  await deleteUserData(db, uid);
  assert.equal((await db.collection(`arenaMatches/${uid}/matches`).get()).size, 0);
  assert.equal((await db.collection(`arenaMatches/${uid}/requests`).get()).size, 0);
  assert.equal((await db.collection(`arenaBrackets/${uid}/brackets`).get()).size,0);
  assert.equal((await db.collection(`arenaBrackets/${uid}/brackets/am_orphan/receipts`).get()).size,0);
});

test('deleteUserData: what only this pilot has goes, a shared match stays without him, other pilots are untouched', async () => {
  const uid = `del_shared_${Date.now()}`, other = `${uid.replace('shared', 'other')}`, invited = `${uid.replace('shared', 'invited')}`, NAME = 'Kestrel Nine';
  const room = id => `${id}_${uid}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 20).padEnd(20, '0');
  const seat = (u, username, holobotName) => ({ uid: u, username, holobotName, level: 7, maxHP: 200, currentHP: 80, moves: [{ id: `pvp-${u.slice(0, 6)}-jab` }], isConnected: true });
  for (const [u, username] of [[uid, NAME], [other, 'Mako']]) {
    await db.doc(`users/${u}`).set({ username, holobots: [], buddyUnits: 0 });
    await db.doc(`travelSquadCommands/${u}/receipts/r1`).set({ digest: 'x' });
    await db.doc(`pvpDaily/${u}`).set({ schemaVersion: 'pvp-daily-1', day: '2026-12-26' });
    await db.doc(`leaderboard/${u}`).set({ username });
    await db.doc(`battle_pool_entries/${u}`).set({ userId: u, username, isActive: true });
    await db.doc(`battle_pool_entries/web_${u}`).set({ userId: u, username, isActive: false });   // the web client's own ids
    await db.doc(`fightPlausibilityFlags/${u}_b1`).set({ uid: u, battleId: 'b1' });
  }
  await db.doc(`users/${invited}`).set({ username: 'New', holobots: [], referredBy: uid });
  const [asP1, asP2, waiting, foreign] = ['aa', 'bb', 'cc', 'dd'].map(room);
  const rooms = { [asP1]: [seat(uid, NAME, 'ACE'), seat(other, 'Mako', 'KUMA'), 'active'], [asP2]: [seat(other, 'Mako', 'KUMA'), seat(uid, NAME, 'ACE'), 'completed'],
    [waiting]: [seat(uid, NAME, 'ACE'), seat('', '', ''), 'waiting'], [foreign]: [seat(other, 'Mako', 'KUMA'), seat(invited, 'New', 'ERA'), 'active'] };
  for (const [id, [p1, p2, status]] of Object.entries(rooms)) {
    await db.doc(`battle_rooms/${id}`).set({ roomId: id, status, winner: status === 'completed' ? 'p1' : null, players: { p1, p2 }, battleLog: [{ message: `${p1.username} used Jab.` }] });
    await db.doc(`pvpRoomSeats/${id}`).set({ schemaVersion: 'pvp-room-fighters-1', roomId: id, byUid: Object.fromEntries([p1, p2].filter(p => p.uid).map(p => [p.uid, { fighters: {} }])) });
  }
  const read = async path => (await db.doc(path).get()).data();
  const foreignBefore = [await read(`battle_rooms/${foreign}`), await read(`pvpRoomSeats/${foreign}`)];
  await deleteUserData(db, uid);
  for (const path of [`users/${uid}`, `travelSquadCommands/${uid}/receipts/r1`, `pvpDaily/${uid}`, `leaderboard/${uid}`, `battle_pool_entries/${uid}`, `battle_pool_entries/web_${uid}`,
    `fightPlausibilityFlags/${uid}_b1`, `battle_rooms/${waiting}`, `pvpRoomSeats/${waiting}`]) assert.equal(await read(path), undefined, path);
  for (const path of [`users/${other}`, `travelSquadCommands/${other}/receipts/r1`, `pvpDaily/${other}`, `leaderboard/${other}`, `battle_pool_entries/${other}`, `battle_pool_entries/web_${other}`,
    `fightPlausibilityFlags/${other}_b1`]) assert.notEqual(await read(path), undefined, path);
  assert.deepEqual([await read(`battle_rooms/${foreign}`), await read(`pvpRoomSeats/${foreign}`)], foreignBefore);
  for (const [id, mine, his, status] of [[asP1, 'p1', 'p2', 'abandoned'], [asP2, 'p2', 'p1', 'completed']]) {
    const kept = await read(`battle_rooms/${id}`), seats = await read(`pvpRoomSeats/${id}`);
    assert.doesNotMatch(JSON.stringify([kept, seats]), new RegExp(`${uid}|${NAME}`));
    assert.deepEqual([kept.status, kept.players[mine].uid, kept.players[mine].holobotName, kept.players[his].username, kept.players[his].uid], [status, '', 'ACE', 'Mako', other]);
    assert.deepEqual(Object.keys(seats.byUid), [other]);
  }
  const guest = await read(`users/${invited}`);
  assert.deepEqual([guest.username, guest.referredBy], ['New', 'deleted_account'], 'still one invite code for each account');
  await deleteUserData(db, uid);   // sent again after a break: nothing left to do, nothing else touched
  assert.deepEqual([await read(`battle_rooms/${foreign}`), await read(`pvpRoomSeats/${foreign}`)], foreignBefore);
  // the other pilot leaves too: the matches they shared belong to nobody any more
  await deleteUserData(db, other);
  for (const id of [asP1, asP2]) { assert.equal(await read(`battle_rooms/${id}`), undefined); assert.equal(await read(`pvpRoomSeats/${id}`), undefined); }
});

after(()=>db.terminate());

// Critic review 2026-10-17 S11: a data-field ID token is verified with checkRevoked; request.auth needs no token.
test('deleteUserAccountV2: request.auth or a checkRevoked-verified data token; a revoked token deletes nothing', async () => {
  const admin = require('../lib/admin.js');
  const { deleteUserAccountV2 } = require('../lib/account/deleteUserAccount.js');
  const original = { verifyIdToken: admin.auth.verifyIdToken, deleteUser: admin.auth.deleteUser };
  const verified = [], deleted = [];
  const seed = async u => { await db.doc(`users/${u}`).set({ holobots: [], buddyUnits: 0 }); await db.doc(`rivalBattles/${u}`).set({ openBattles: {} }); };
  const exists = async u => (await db.doc(`users/${u}`).get()).exists && (await db.doc(`rivalBattles/${u}`).get()).exists;
  const base = `del_token_${Date.now()}`, revoked = `${base}_revoked`, viaToken = `${base}_token`, viaAuth = `${base}_auth`;
  admin.auth.verifyIdToken = async (token, checkRevoked) => {
    verified.push([token, checkRevoked]);
    if (token === 'revoked-token') { const e = new Error('revoked'); e.code = 'auth/id-token-revoked'; throw e; }
    return { uid: viaToken };
  };
  admin.auth.deleteUser = async u => { deleted.push(u); };
  try {
    for (const u of [revoked, viaToken, viaAuth]) await seed(u);
    await assert.rejects(() => deleteUserAccountV2.run({ data: {} }), e => e.code === 'unauthenticated');
    await assert.rejects(() => deleteUserAccountV2.run({ data: { idToken: 'revoked-token' } }), e => e.code === 'unauthenticated');
    assert.deepEqual(verified, [['revoked-token', true]], 'the data token is verified with checkRevoked');
    assert.equal(await exists(revoked), true, 'a revoked token deletes nothing'); assert.deepEqual(deleted, []);
    assert.deepEqual(await deleteUserAccountV2.run({ data: { idToken: 'live-token' } }), { success: true });
    assert.deepEqual(verified.at(-1), ['live-token', true]);
    assert.equal(await exists(viaToken), false); assert.deepEqual(deleted, [viaToken]);
    assert.deepEqual(await deleteUserAccountV2.run({ auth: { uid: viaAuth, token: {} }, data: { idToken: 'ignored-token' } }), { success: true });
    assert.equal(verified.length, 2, 'request.auth is used as-is; the data token is not consulted');
    assert.equal(await exists(viaAuth), false); assert.deepEqual(deleted, [viaToken, viaAuth]);
    assert.equal(await exists(revoked), true, 'other pilots untouched');
  } finally {
    Object.assign(admin.auth, original);
    await db.recursiveDelete(db.doc(`users/${revoked}`)); await db.recursiveDelete(db.doc(`rivalBattles/${revoked}`));
  }
});
