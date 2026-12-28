import { expeditionOpen } from '../lib/arenaActivity';
import {randomUUID} from 'node:crypto';
import {Firestore} from 'firebase-admin/firestore';
import {HttpsError,onCall} from 'firebase-functions/v2/https';
import {db} from '../admin';
import {readTravelSquad} from '../acquisition/captureOwnership';
import {arenaOpen,cupRefusal,duelOpen,healRefusalDetails} from '../lib/healingGuards';
import {RepairError} from '../lib/repairItems';
import {typedReason} from '../lib/typedReason';
import {healthRows,Vitals} from '../lib/rivalHealth';
import {commitVitals,effectiveVitals} from '../lib/autoHeal';
import {buildPlayerCombatants,readOpenBattles} from '../lib/rivalLadder';
import {readHoloZoneRuns} from '../lib/holoZoneRuns';
import {besideVerifiedFight,closeRunWrites,DUEL_RUN_LEASE_MS,DUEL_RUN_LEASE_SCHEMA,healDeltas,sweepDuelRun,wellFormedRun} from './duelRunLease';
export const DUEL_SWITCH_LOCKOUT_MS=3000;
export {DUEL_RUN_LEASE_MS};
/** The run's rival-battle binding and its lease fields (duel-run-lease-1) are host-internal: replies keep the duel-healing-1 wire shape (no new field). */
function wire<T extends Record<string,unknown>>(record:T){const {rivalBattleId:_bound,leaseExpiresAtMs:_ends,leaseSchema:_probe,closedBy:_closed,...reply}=record;void _bound;void _ends;void _probe;void _closed;return reply;}
/** One stored ledger row as rivalHealth.storedLedger accepts it (finite numbers, 0 <= current <= max, max > 0, and an
 * auto-heal-1 hpUpdatedAt that is absent or a finite server ms). Checked on the RAW stored row, before effectiveVitals. */
function wellFormedRow(v:unknown):boolean{const x=v as {currentHealth?:unknown;maxHealth?:unknown;hpUpdatedAt?:unknown};return !!x&&typeof x==='object'&&!Array.isArray(x)&&typeof x.currentHealth==='number'&&Number.isFinite(x.currentHealth)&&typeof x.maxHealth==='number'&&Number.isFinite(x.maxHealth)&&x.maxHealth>0&&x.currentHealth>=0&&x.currentHealth<=x.maxHealth&&(x.hpUpdatedAt===undefined||(typeof x.hpUpdatedAt==='number'&&Number.isFinite(x.hpUpdatedAt)));}
/** The issue's run vitals (pure: the profile as stored, the squad, the fielded bots, the server's now) and the rows to seed.
 * c3: a squad bot with NO ledger row is fresh (as rivalHealth.issueVitals reads it): seeded at max on the ledger so the settle
 * finds it. A present-but-malformed row fails closed (health_unavailable). heal-raw-rows-1 (2026-12-04):
 * every RAW stored row is validated BEFORE auto-heal-1's effectiveVitals, as the rival, Arena, zone and workshop hosts do;
 * effectiveVitals reads an unstamped row as full, so checking after it let a -1/150 or 151/150 row open the run at 150/150.
 * auto-heal-1: the run then starts from each bot's regenerated HP (plain rows on the run record, the duel-healing-1 shape). */
export function issueRunVitals(profile:Record<string,unknown>,squad:readonly string[],fielded:readonly string[],now:number):{vitals:Vitals;seeded:Vitals}{
 const stored=profile.holobotVitals;if(stored!==undefined&&(!stored||typeof stored!=='object'||Array.isArray(stored)))throw new RepairError('health_unavailable');
 if(stored!==undefined&&Object.values(stored as Record<string,unknown>).some(v=>!wellFormedRow(v)))throw new RepairError('health_unavailable');
 const vitals:Vitals={},seeded:Vitals={},combatants=buildPlayerCombatants(profile,squad);
 const effective=effectiveVitals(stored,now);
 for(const id of squad){let v=effective[id];
  if(v===undefined){const c=combatants.find(x=>x.holobotId===id);if(!c||!Number.isFinite(c.maxHealth)||c.maxHealth<=0)throw new RepairError('health_unavailable');v=seeded[id]={currentHealth:c.maxHealth,maxHealth:c.maxHealth};}
  if(!v||!Number.isFinite(v.currentHealth)||!Number.isFinite(v.maxHealth)||v.maxHealth<=0||v.currentHealth<0||v.currentHealth>v.maxHealth)throw new RepairError('health_unavailable');if(fielded.includes(id)&&v.currentHealth===0)throw new RepairError("holobot_ko");vitals[id]={...v};}
 return {vitals,seeded};
}
/** Local-duel accounting only. No multiplayer sim/principal/anti-cheat authority is added. */
export async function transactDuelHealing(firestore:Firestore,uid:string,raw:unknown,now=Date.now()){
 const c=raw as Record<string,unknown>;
 if(!c||typeof c!=='object'||c.schemaVersion!=='duel-healing-1'||!['issue','deploy','observe','settle'].includes(String(c.operation))||Object.keys(c).some(k=>!['schemaVersion','operation','runId','fielded','health','leaseSchema'].includes(k)))throw new RepairError('invalid_request');
 // duel-run-lease-1: the optional probe key, on issue only and with exactly this value (an old host refuses it: invalid_request).
 if(c.leaseSchema!==undefined&&(c.operation!=='issue'||c.leaseSchema!==DUEL_RUN_LEASE_SCHEMA))throw new RepairError('invalid_request');
 // R2 / R3 before the transaction (never before settle: a run's own settle still lands while the record is open).
 if(c.operation!=='settle')await sweepDuelRun(firestore,uid,now,{supersedeUnbound:c.operation==='issue'});
 const fight=c.operation==='settle'?await besideVerifiedFight(firestore,uid):null;
 const freshId=randomUUID(),userRef=firestore.doc(`users/${uid}`),ref=firestore.doc(`duelHealingRuns/${uid}`);
 return firestore.runTransaction(async tx=>{
  // One first read for all three docs. The rival settle also reads and writes users/{uid} and this run, so a run read
  // made after users/{uid} was held could wait on its commit while that commit waited on this transaction (a lock deadlock).
  const [user,stored,arena]=await tx.getAll(userRef,ref,firestore.doc(`arenaMatches/${uid}`));
  if(!user.exists)throw new RepairError('unavailable');const profile=user.data()!;const r=stored.data();
  if(arenaOpen(arena.data()))throw new RepairError('arena_no_heal',cupRefusal(arena.data()));
  const deployment=(squad:string[])=>{if(!Array.isArray(c.fielded)||c.fielded.length<1||c.fielded.length>3||new Set(c.fielded).size!==c.fielded.length||c.fielded.some(id=>typeof id!=='string'||!squad.includes(id)))throw new RepairError('invalid_request');return c.fielded as string[];};
  if(c.operation==='issue'){
   if(c.runId!==undefined||c.health!==undefined)throw new RepairError('invalid_request');
   if(duelOpen(r))throw new RepairError('battle_open');
   const rival=await tx.get(firestore.doc(`rivalBattles/${uid}`)),zone=await tx.get(firestore.doc(`holoZoneRuns/${uid}`));
   if(expeditionOpen(zone.data())||readHoloZoneRuns(zone.data()).some(x=>x.settlement===null&&x.closedAtMs===null&&now<=x.expiresAtMs))throw new RepairError('battle_open');
   // c1 (duel-healing-host-fix-1): Unity opens the run at engage, AFTER rivalBattleHost issued the pilot duel. That one open
   // rival battle is the duel's own: the run is bound to it server-side (never on the wire). More than one open = ambiguous.
   const openBattles=Object.keys(readOpenBattles(rival.data(),now));if(openBattles.length>1)throw new RepairError('battle_open');
   const rivalBattleId=openBattles[0]??null;
   const squad=readTravelSquad(profile).holobotIds,fielded=deployment(squad);
   const {vitals,seeded}=issueRunVitals(profile,squad,fielded,now);
   if(Object.keys(seeded).length)tx.update(userRef,{holobotVitals:{...profile.holobotVitals,...seeded}});
   const record={schemaVersion:'duel-healing-1',runId:freshId,open:true,squad,fielded,vitals,heals:[],switchLockedUntilMs:0,issuedAtMs:now,rivalBattleId,leaseExpiresAtMs:now+DUEL_RUN_LEASE_MS,...(c.leaseSchema!==undefined?{leaseSchema:c.leaseSchema}:{})};tx.set(ref,record);return wire(record);
  }
  if(!r||c.runId!==r.runId)throw new RepairError('unknown_run');
  if(c.operation==='settle'&&r.open===false)return {...r.settlement,alreadyProcessed:true};
  if(!duelOpen(r))throw new RepairError('run_closed');
  if(c.operation==='deploy'){
   if(c.health!==undefined)throw new RepairError('invalid_request');if(now<r.switchLockedUntilMs)throw new RepairError('switch_lockout');
   const fielded=deployment(r.squad);if(fielded.some(id=>r.vitals[id].currentHealth===0))throw new RepairError("holobot_ko");
   const next={...r,fielded,switchLockedUntilMs:now+DUEL_SWITCH_LOCKOUT_MS};tx.set(ref,next);return wire(next);
  }
  if(c.fielded!==undefined)throw new RepairError('invalid_request');const rows=healthRows(c.health);if(!rows)throw new RepairError('invalid_request');
  if(c.operation==='settle'&&(rows.length!==r.squad.length||r.squad.some((id:string)=>!rows.some(row=>row.holobotId===id))))throw new RepairError('invalid_request');
  // A fight the server replays writes its own HP: this run closes with its paid heals only, whatever the client shows.
  if(c.operation==='settle'&&fight?.beside&&fight.runId===r.runId&&wellFormedRun(r)){
   const {record,holobotVitals}=closeRunWrites(r,profile,now,'battle_closed',undefined,healDeltas(r),false);
   if(holobotVitals)tx.update(userRef,{holobotVitals});tx.set(ref,record);return record.settlement;
  }
  const vitals={...r.vitals} as Vitals;
  for(const row of rows){const v=vitals[row.holobotId];if(!r.squad.includes(row.holobotId)||!Object.hasOwn(vitals,row.holobotId)||!v||row.currentHealth>v.currentHealth)throw new RepairError('invalid_request');vitals[row.holobotId]={...v,currentHealth:row.currentHealth};}
  if(c.operation==='observe'){tx.set(ref,{...r,vitals});return {schemaVersion:'duel-healing-1',runId:r.runId,vitals};}
  const ledger={...profile.holobotVitals};for(const id of r.squad){const issued=vitals[id],current=ledger[id];if(!current||current.maxHealth!==issued.maxHealth)throw new RepairError('health_unavailable');ledger[id]={...issued};}
  const settlement={schemaVersion:'duel-healing-1',runId:r.runId,vitals,heals:r.heals,settledAtMs:now,alreadyProcessed:false};
  tx.update(userRef,{holobotVitals:commitVitals(profile.holobotVitals,ledger,now)});tx.set(ref,{...r,vitals,open:false,settlement});return settlement;
 });
}
export const duelHealingHost=onCall(async request=>{
 if(!request.auth)throw new HttpsError('unauthenticated','Sign in.');
 try{return await transactDuelHealing(db,request.auth.uid,request.data);}
 catch(e){const reason=typedReason(e);if(reason===null)throw e;throw new HttpsError('failed-precondition',reason,{...healRefusalDetails(e),rejectionCode:reason});}
});
