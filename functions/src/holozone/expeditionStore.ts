import { logUnreadableFight, unreadableFight } from '../lib/unreadableFight';
import { randomBytes, randomUUID } from 'node:crypto';
import { Firestore } from 'firebase-admin/firestore';
import { arenaOpen, cupRefusal, duelOpen, expeditionOpen } from '../lib/arenaActivity';
import { readHoloZoneRuns, HOLOZONE_RECORD_SCHEMA } from '../lib/holoZoneRuns';
import { readOpenBattles } from '../lib/rivalLadder';
import { healingStock } from '../lib/repairItems';
import { zoneSignaturesEnabled } from '../config/zoneExpedition';
import { sweepDuelRun } from '../duels/duelRunLease';
import { firstRead } from '../lib/txFirstRead';
import { duelLessonUpdates } from '../lib/rules10Issue';
import { FIGHT_REPLAY_FLAG } from '../shared/fightReplayContract';
import { FightReplayError, verifyFightReplay } from '../sim/fight/replay';
import { ExpeditionConfig, ExpeditionError, ZONE_EXTRACT_SCHEMA, ZONE_RUN_SCHEMA, ZONE_RUN_SCHEMA_V4, ZONE_RUN_SCHEMA_V5, ZONE_RUN_SCHEMA_V6, ZONE_REALTIME_FLAG, ZoneRunWire, advanceExpedition, advanceRealtimeExpedition, advanceReply, buyExpedition,
  configuredExpedition, dailyLayout, expeditionConfig, expeditionSupplies, issueExpedition, layoutView, readExpedition, runView, validateExpeditionCommand } from './expedition';

/** A pending fight that cannot be read any more (lib/unreadableFight) is taken back: the beast waits as before, the energy returns, the run goes on. */
async function releaseUnreadableFight(db:Firestore,uid:string){
  const parent=db.doc(`holoZoneRuns/${uid}`),lease=(await parent.get()).data();
  let runId:string;try{if(!expeditionOpen(lease))return;runId=lease!.expedition.runId;}catch{return;}
  const runRef=parent.collection('expeditions').doc(runId),userRef=db.doc(`users/${uid}`),pending=(await runRef.get()).data()?.pendingFight;
  if(!pending||!unreadableFight(pending.issue))return;
  const done=await db.runTransaction(async tx=>{
    const user=await tx.get(userRef),raw=(await tx.get(runRef)).data();if(!user.exists||!raw)return false;
    const run=readExpedition(raw);if(run.state!=='open'||run.pendingFight?.fightId!==pending.fightId)return false;
    run.energy=Math.min(run.config.energyCapacity,run.energy+run.config.fightEnergyCost);run.pendingFight=null;run.revision++;
    tx.update(userRef,{expeditionSupplies:{...expeditionSupplies(user.data()!),energy:run.energy}});tx.set(runRef,run);return true;
  });
  if(done)logUnreadableFight('expedition',pending.fightId,pending.issue);
}
/** Exact-account server-only parent is also the activity lease observed by legacy hosts. */
export async function transactExpedition(db:Firestore,uid:string,raw:unknown,now=Date.now(),options:{config?:ExpeditionConfig|null;newId?:()=>string;seed?:()=>number;signatures?:boolean}={}){
  // zone-run-5 signature pilot: HOLOCITY_ZONE_SIGNATURES flag, default off (tests may pin it).
  const signatures=options.signatures??zoneSignaturesEnabled();
  const c=validateExpeditionCommand(raw,{signatures}),id=c.operation==='issue'?(options.newId??randomUUID)():c.runId;
  const realtimeEnabled=process.env[ZONE_REALTIME_FLAG]==='1'&&process.env[FIGHT_REPLAY_FLAG]==='1';
  if(c.operation==='issue'&&realtimeEnabled&&c.schemaVersion!==ZONE_RUN_SCHEMA_V6)throw new ExpeditionError('client_update_required');
  // Real-time off: zone-run-6 is an unknown version for every operation (invalid_request), exactly as before #215.
  if(c.schemaVersion===ZONE_RUN_SCHEMA_V6&&!realtimeEnabled)throw new ExpeditionError('invalid_request');
  // Private entropy is pinned outside retries, separate from the public daily layout seed.
  const seed=c.operation==='issue'?(options.seed??(()=>randomBytes(4).readUInt32LE(0)))():0;
  const configured=options.config===undefined?configuredExpedition():options.config;
  const parent=db.doc(`holoZoneRuns/${uid}`),userRef=db.doc(`users/${uid}`),requestRef=c.requestId?parent.collection('expeditionRequests').doc(c.requestId):null;
  const identity=JSON.stringify(Object.fromEntries(Object.entries(c).sort(([a],[b])=>a.localeCompare(b))));
  // zone-extract-1 requests keep the zone-run-3 view (that schema references zone-run-3's run).
  const wire:ZoneRunWire=c.schemaVersion===ZONE_RUN_SCHEMA_V6?ZONE_RUN_SCHEMA_V6:c.schemaVersion===ZONE_RUN_SCHEMA_V5?ZONE_RUN_SCHEMA_V5:c.schemaVersion===ZONE_RUN_SCHEMA_V4?ZONE_RUN_SCHEMA_V4:ZONE_RUN_SCHEMA;
  if(c.schemaVersion===ZONE_RUN_SCHEMA_V6&&c.operation!=='layout')await releaseUnreadableFight(db,uid);
  // CPU replay is deliberately outside Firestore's retried transaction. The transaction checks the same immutable issue.
  let preverified:ReturnType<typeof verifyFightReplay> | undefined;
  if(c.operation==='fight_settle'){
    const pre=(await parent.collection('expeditions').doc(id!).get()).data();
    const pending=pre?readExpedition(pre).pendingFight:null;
    if(pending&&pending.fightId===c.fightId){
      try{preverified=verifyFightReplay(pending.issue,c.inputLog,{battleId:pending.fightId});}
      catch(e){if(e instanceof FightReplayError)throw new ExpeditionError(e.code==='invalid_log'?'invalid_request':e.code==='invalid_issue'?'unavailable':'replay_mismatch',e.detail);throw e;}
    }
  }
  // duel-run-lease-1: an expedition issue / buy sweeps a lapsed duel-healing run (R2) or an open unbound one (R3) first.
  if(c.operation==='issue'||c.operation==='buy')await sweepDuelRun(db,uid,now,{supersedeUnbound:true});
  return db.runTransaction(async tx=>{
    // C4.1 lock order: every doc read by a fixed path in one first read (issue/buy: the other activities' lease docs; an advance: its run).
    const read=await firstRead(tx,[userRef,parent,requestRef,...(c.operation==='issue'||c.operation==='buy'?[db.doc(`arenaMatches/${uid}`),db.doc(`duelHealingRuns/${uid}`),db.doc(`rivalBattles/${uid}`)]
      :c.operation!=='layout'&&c.operation!=='status'?[parent.collection('expeditions').doc(id!)]:[])]);
    const user=await read(userRef),lease=await read(parent),saved=requestRef?await read(requestRef):null;
    if(!user.exists)throw new ExpeditionError('unavailable');
    if(saved?.exists){if(saved.data()!.identity!==identity)throw new ExpeditionError('request_conflict');return {...saved.data()!.reply,alreadyProcessed:true};}
    const profile=user.data()!,parentData=lease.data(),open=expeditionOpen(parentData);
    if(c.operation==='layout'){
      if(!configured)throw new ExpeditionError('expedition_unavailable');
      return {schemaVersion:wire,layout:layoutView(dailyLayout(now),wire),config:expeditionConfig(configured),...(wire===ZONE_RUN_SCHEMA_V6?{serverNowMs:now}:{})};
    }
    if(c.operation==='status'){
      const active=open?readExpedition((await tx.get(parent.collection('expeditions').doc(parentData!.expedition.runId))).data()):null;
      if(active&&active.realtime&&wire!==ZONE_RUN_SCHEMA_V6)throw new ExpeditionError('client_update_required');
      if(active&&!active.realtime&&wire===ZONE_RUN_SCHEMA_V6)throw new ExpeditionError('client_update_required');
      return {schemaVersion:wire,enabled:configured!==null&&(wire!==ZONE_RUN_SCHEMA_V6||realtimeEnabled),supplies:expeditionSupplies(profile),repairKits:healingStock(profile,'item.repair_kit'),run:active?runView(active,wire):null,
        ...(wire===ZONE_RUN_SCHEMA_V6?{serverNowMs:now,...(active?.pendingFight?{fightIssue:active.pendingFight.issue}:{})}:{})};
    }
    let updates:Record<string,unknown>,reply:Record<string,unknown>;
    if(c.operation==='issue'||c.operation==='buy'){
      if(open)throw new ExpeditionError('expedition_open');
      if(!configured)throw new ExpeditionError('expedition_unavailable');
      const config=expeditionConfig(configured);
      const arena=await read(db.doc(`arenaMatches/${uid}`)),duel=await read(db.doc(`duelHealingRuns/${uid}`)),rival=await read(db.doc(`rivalBattles/${uid}`));
      const cup=cupRefusal(arena.data());if(cup)throw new ExpeditionError('activity_conflict',cup);
      if(arenaOpen(arena.data())||duelOpen(duel.data())||Object.keys(readOpenBattles(rival.data(),now)).length||readHoloZoneRuns(parentData).some(r=>r.closedAtMs===null&&r.settlement===null&&now<=r.expiresAtMs))throw new ExpeditionError('activity_conflict');
      if(c.operation==='buy'){
        updates=buyExpedition(profile,c.itemId!,config);
        reply={schemaVersion:wire,operation:'buy',itemId:c.itemId,holosTokens:updates.holosTokens,supplies:updates.expeditionSupplies,repairKits:healingStock({...profile,...updates},'item.repair_kit'),...(wire===ZONE_RUN_SCHEMA_V6?{serverNowMs:now}:{}),alreadyProcessed:false};
      }else{
        const result=issueExpedition(profile,c,id!,seed,now,config,{signatures:signatures&&c.schemaVersion!==ZONE_RUN_SCHEMA_V6});updates=result.updates;
        tx.create(parent.collection('expeditions').doc(id!),result.run);
        tx.set(parent,{...(parentData??{schemaVersion:HOLOZONE_RECORD_SCHEMA,runs:[]}),expedition:{runId:id!,open:true}});
        reply={schemaVersion:wire,operation:'issue',run:runView(result.run,wire),...(wire===ZONE_RUN_SCHEMA_V6?{serverNowMs:now}:{}),alreadyProcessed:false};
      }
    }else{
      const runRef=parent.collection('expeditions').doc(id!),snapshot=await read(runRef);
      if(!snapshot.exists)throw new ExpeditionError('unknown_run');
      const previous=readExpedition(snapshot.data());
      const lastFight=previous.lastFight;
      if(previous.realtime&&wire!==ZONE_RUN_SCHEMA_V6&&c.schemaVersion!==ZONE_EXTRACT_SCHEMA)throw new ExpeditionError('client_update_required');
      if(!previous.realtime&&wire===ZONE_RUN_SCHEMA_V6)throw new ExpeditionError('client_update_required');
      if(previous.state==='closed'){
        if(c.operation==='fight_settle'&&lastFight&&lastFight.fightId===c.fightId){
          const replay=advanceReply(ZONE_RUN_SCHEMA_V6,'fight_settle',previous,{fightReceipt:lastFight.receipt,encounterResult:lastFight.encounterResult},now);
          tx.create(requestRef!,{identity,reply:replay,createdAtMs:now});return {...replay,alreadyProcessed:true};
        }
        if(['extract','emergency_finish','wipe'].includes(c.operation)){
          const replay={schemaVersion:ZONE_EXTRACT_SCHEMA,receipt:previous.receipt,alreadyProcessed:true};
          tx.create(requestRef!,{identity,reply:replay,createdAtMs:now});return replay;
        }
        throw new ExpeditionError('run_closed');
      }
      if(!open||parentData!.expedition.runId!==id)throw new ExpeditionError('activity_conflict');
      const result=previous.realtime?advanceRealtimeExpedition(profile,previous,c,now,preverified?.receipt):advanceExpedition(profile,previous,c,now);updates=result.updates;
      if(c.operation==='fight_settle'&&preverified&&previous.pendingFight&&(previous.pendingFight.issue.rulesHash!==preverified.receipt.rulesHash||previous.pendingFight.issue.seed!==preverified.receipt.seed))throw new ExpeditionError('unavailable');
      if(c.operation==='fight_settle')updates={...updates,...duelLessonUpdates(profile,preverified?.lessonBits)};
      tx.set(runRef,result.run);
      if(result.run.state==='closed')tx.set(parent,{...parentData,expedition:{runId:id!,open:false}});
      reply=advanceReply(wire,c.operation,result.run,result,now);
    }
    if(Object.keys(updates).length)tx.update(userRef,updates);
    tx.create(requestRef!,{identity,reply,createdAtMs:now});return reply;
  });
}
