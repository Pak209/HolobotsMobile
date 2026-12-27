// A PvP room after one of its two pilots deleted the account: the other pilot keeps the match, and nothing in it names the one who left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { roomWithoutPilot } = require('../lib/pvp/pvpRoomRetire.js');

const GONE = 'Gone12345678uidGone12345678', STAY = 'Stay12345678uidStay12345678', NAME = 'Kestrel Nine';
/** The seat the app writes (mobile/src/types/battle-room.ts PvpFighterDoc): move ids start with the first letters of the uid. */
const fighter = (uid, username, holobotName, extra = {}) => ({ uid, username, holobotName, level: 7, archetype: 'striker', maxHP: 200, currentHP: 80, attack: 40, defense: 30,
  speed: 20, intelligence: 10, stamina: 3, maxStamina: 7, specialMeter: 50, comboCounter: 1, guardStacks: 0, isInDefenseMode: true, defenseActive: true, defendedAt: 5,
  armedDefenseTrap: { cardId: `pvp-${uid.slice(0, 6)}-guard` }, moveCooldowns: { [`pvp-${uid.slice(0, 6)}-jab`]: 2 }, abilityRuntime: { firedCount: 1 },
  moves: [{ id: `pvp-${uid.slice(0, 6)}-jab`, name: 'Jab' }], signatureFinisher: { id: 'signature.ace', name: 'Burst', baseDamage: 40, animationId: 'x' },
  totalDamageDealt: 120, isConnected: true, lastHeartbeat: 1_798_000_000_000, ...extra });
const room = (over = {}) => ({ roomId: 'room1', roomCode: 'ABC234', rulesVersion: 4, status: 'active', mode: '1v1', turnNumber: 12, winner: null,
  players: { p1: fighter(GONE, NAME, 'ACE'), p2: fighter(STAY, 'Mako', 'KUMA') },
  battleLog: [{ turnNumber: 1, message: `${NAME} used Jab for 9 damage.`, timestamp: 1 }], lastAction: { actorId: 'pvp-p1', card: { id: `pvp-${GONE.slice(0, 6)}-jab` } }, createdAt: 1, ...over });
const names = (value) => { const text = JSON.stringify(value); return [GONE, GONE.slice(0, 6), NAME].filter((word) => text.includes(word)); };

test('the seat of the one who left keeps the match numbers and nothing of the pilot; the other seat is untouched', () => {
  const before = room(), copy = structuredClone(before), after = roomWithoutPilot(before, GONE);
  assert.deepEqual(before, copy, 'pure');
  assert.deepEqual(names(after), []);
  assert.deepEqual(after.players.p2, copy.players.p2);
  const seat = after.players.p1;
  assert.deepEqual([seat.uid, seat.username, seat.holobotName, seat.level, seat.maxHP, seat.currentHP, seat.totalDamageDealt], ['', '', 'ACE', 7, 200, 80, 120]);
  assert.deepEqual([seat.moves, seat.moveCooldowns, seat.armedDefenseTrap, seat.isConnected, 'lastHeartbeat' in seat], [[], {}, null, false, false]);
  assert.deepEqual([after.status, after.turnNumber, after.roomCode, after.battleLog, after.lastAction], ['abandoned', 12, 'ABC234', [], null]);
});

test('a finished match stays finished, with its winner', () => {
  const after = roomWithoutPilot(room({ status: 'completed', winner: 'p2', completedAt: 9 }), GONE);
  assert.deepEqual([after.status, after.winner, after.completedAt], ['completed', 'p2', 9]);
});

test('a team match: the line-up is emptied the same way', () => {
  const side = (uid, name) => ({ members: ['ACE', 'KUMA', 'SHADOW'].map((bot) => fighter(uid, name, bot)), activeIndex: 1, switchCooldownUntil: 3, entryLockUntil: 0 });
  const after = roomWithoutPilot(room({ mode: '3v3', teams: { p1: side(STAY, 'Mako'), p2: side(GONE, NAME) }, players: { p1: fighter(STAY, 'Mako', 'ACE'), p2: fighter(GONE, NAME, 'KUMA') } }), GONE);
  assert.deepEqual(names(after), []);
  assert.deepEqual(after.teams.p2.members.map((m) => [m.uid, m.holobotName, m.maxHP]), [['', 'ACE', 200], ['', 'KUMA', 200], ['', 'SHADOW', 200]]);
  assert.equal(after.teams.p2.activeIndex, 1); assert.equal(after.teams.p1.members[0].username, 'Mako');
});

test('the web shape: the nested Holobot keeps its numbers, the action list goes', () => {
  const web = (uid, username, name) => ({ uid, username, holobot: { name, level: 3, maxHealth: 90, owner: uid }, health: 40, damageDealt: 55, lastHeartbeat: 4 });
  const after = roomWithoutPilot({ status: 'active', winner: null, actionHistory: [{ by: NAME }], p1Action: { uid: GONE }, p2Action: null, players: { p1: web(GONE, NAME, 'ERA'), p2: web(STAY, 'Mako', 'ACE') } }, GONE);
  assert.deepEqual(names(after), []);
  assert.deepEqual([after.players.p1.holobot, after.players.p1.health, after.actionHistory, after.p1Action], [{ name: 'ERA', level: 3, maxHealth: 90 }, 40, [], null]);
});

test('a text in the Holobot name field that is no Holobot is dropped', () => {
  assert.equal(roomWithoutPilot(room({ players: { p1: fighter(GONE, NAME, `${NAME}'s bot`), p2: fighter(STAY, 'Mako', 'ACE') } }), GONE).players.p1.holobotName, '');
});

test('no other pilot in it: nothing to keep (null, the caller deletes the room)', () => {
  const empty = { uid: '', username: '' };
  assert.equal(roomWithoutPilot(room({ status: 'waiting', players: { p1: fighter(GONE, NAME, 'ACE'), p2: empty } }), GONE), null, 'a room still waiting');
  assert.equal(roomWithoutPilot(room({ players: { p1: empty, p2: fighter(GONE, NAME, 'ACE') } }), GONE), null, 'the other one left before');
  assert.equal(roomWithoutPilot(room({ players: { p1: fighter(GONE, NAME, 'ACE'), p2: fighter(GONE, NAME, 'ACE') } }), GONE), null, 'one account in both seats');
  assert.equal(roomWithoutPilot({ players: 'broken' }, GONE), null);
});

test('a room that still names the account elsewhere is not kept', () => {
  assert.equal(roomWithoutPilot(room({ note: `by ${GONE}` }), GONE), null);
  assert.equal(roomWithoutPilot(room({ extra: { [GONE]: 1 } }), GONE), null);
  assert.equal(roomWithoutPilot(room({ ref: { path: `users/${GONE}` } }), GONE), null, 'a document reference');
});
