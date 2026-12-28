import { expeditionOpen } from '../lib/arenaActivity';
import {ActivityError,arenaOpen,cupRefusal,duelOpen} from "../lib/arenaActivity";
import {DUEL_SWITCH_LOCKOUT_MS} from "../duels/duelHealingHost";
import {readHoloZoneRuns,HoloZoneError} from "../lib/holoZoneRuns";
import {readOpenBattles} from "../lib/rivalLadder";
import {REPAIR_ITEM,RepairError,healingItem,repairUse} from "../lib/repairItems";
import {effectiveVitals,plainRow,VitalsRow} from "../lib/autoHeal";
import {randomInt} from "node:crypto";
import {Firestore} from "firebase-admin/firestore";
import {HttpsError,onCall} from "firebase-functions/v2/https";
import {db} from "../admin";
import {applyItemCommand,itemSnapshot,validateItemCommand,ItemError} from "../lib/desktopItems";
import {onboardingAfterEvent} from "../lib/onboarding";
import {sweepDuelRun} from "../duels/duelRunLease";
import {firstRead} from "../lib/txFirstRead";
export async function transactDesktopItems(firestore:Firestore,uid:string,raw:unknown,now=Date.now()){
 const c=validateItemCommand(raw);const draws=Array.from({length:100},()=>randomInt(0,0x100000000)/0x100000000);
 const userRef=firestore.doc(`users/${uid}`),stateRef=firestore.doc(`itemInventories/${uid}`);
 const receiptRef=c.operation==="read"?null:stateRef.collection("receipts").doc(c.requestId!);
 const identity=JSON.stringify(c);
 // duel-run-lease-1: a healing-item use sweeps a lapsed run first (R2 only: a bench heal inside an unbound run is never superseded).
 if(c.operation==="use"&&healingItem(c.itemId!))await sweepDuelRun(firestore,uid,now,{supersedeUnbound:false});
 return firestore.runTransaction(async tx=>{
  // C4.1 lock order: every doc this command reads by a fixed path in one first read (a healing use: the lease and battle docs too).
  const healUse=c.operation==="use"&&healingItem(c.itemId!);
  const read=await firstRead(tx,[userRef,stateRef,receiptRef,...(healUse?[firestore.doc(`arenaMatches/${uid}`),firestore.doc(`duelHealingRuns/${uid}`),firestore.doc(`holoZoneRuns/${uid}`),firestore.doc(`rivalBattles/${uid}`)]:[])]);
  const user=await read(userRef),state=await read(stateRef),receipt=receiptRef?await read(receiptRef):null;
  if(!user.exists)throw new ItemError("unavailable");
  if(receipt?.exists){const saved=receipt.data()!;if(saved.identity!==identity)throw new ItemError("sequence_conflict");return {...saved.reply,alreadyProcessed:true};}
  const accountSinceMs=user.createTime?.toMillis();
  const favorite=typeof state.data()?.favoriteId==="string"?state.data()!.favoriteId:null;
  if(c.operation==="read")return itemSnapshot(user.data()!,favorite,now,accountSinceMs);
  if(c.operation==='buy'&&healingItem(c.itemId!)){const zoneLease=await tx.get(firestore.doc(`holoZoneRuns/${uid}`));if(expeditionOpen(zoneLease.data()))throw new ItemError('between_battles_only');}
  let useProfile=user.data()!;
  let duel:FirebaseFirestore.DocumentSnapshot|undefined,zone:FirebaseFirestore.DocumentSnapshot|undefined;
  if(c.operation==="use"&&healingItem(c.itemId!)){
   // #78: the Arena parent is read in the repair transaction, before any stock/HP/receipt write.
    // Receipt replays above are read-only and remain available while another activity owns the lease.
    const arena=await read(firestore.doc(`arenaMatches/${uid}`));
    try{if(arenaOpen(arena.data()))throw new ItemError("arena_no_heal",cupRefusal(arena.data()));}
    catch(e){if(e instanceof ActivityError)throw new ItemError("unavailable");throw e;}
   
   duel=await read(firestore.doc(`duelHealingRuns/${uid}`));zone=await read(firestore.doc(`holoZoneRuns/${uid}`));
   if(expeditionOpen(zone.data()))throw new ItemError('safe_room_required');
   const open=Object.keys(readOpenBattles((await read(firestore.doc(`rivalBattles/${uid}`))).data(),now));
   // c2 (duel-healing-host-fix-1): an open duel-healing run answers for its OWN rival battle (bound at issue); any other
   // open rival battle still means between_battles_only. With no run open, every open rival battle refuses as before.
   if(duelOpen(duel.data())){
    const d=duel.data()!;if(open.some(id=>id!==d.rivalBattleId))throw new ItemError("between_battles_only");if(!c.holobotId||!d.squad.includes(c.holobotId))throw new ItemError("not_in_squad");if(d.fielded.includes(c.holobotId))throw new ItemError("bench_only");if(now<d.switchLockedUntilMs)throw new ItemError("switch_lockout");
    if(c.currentHealth!==undefined){const v=d.vitals[c.holobotId];if(!v||c.currentHealth>v.currentHealth)throw new ItemError("invalid_request");d.vitals={...d.vitals,[c.holobotId]:{...v,currentHealth:c.currentHealth}};}
    // auto-heal-1: run HP is session HP (no regen inside a duel): stamped `now` so repairUse reads it as it is, and the run
    // record keeps its plain duel-healing-1 rows.
    const sessionVitals=Object.fromEntries(Object.entries(d.vitals as Record<string,{currentHealth:number;maxHealth:number}>).map(([id,v])=>[id,{...v,hpUpdatedAt:now}]));
    const repaired=repairUse({...user.data()!,travelSquad:{holobotIds:d.squad},holobotVitals:sessionVitals},c.holobotId,c.itemId!,now);
    const {holobotVitals,...stock}=repaired.updates;const vitals=Object.fromEntries(Object.entries(holobotVitals as Record<string,VitalsRow>).map(([id,v])=>[id,plainRow(v)]));
    const event={requestId:c.requestId,itemId:c.itemId,holobotId:c.holobotId,before:d.vitals[c.holobotId].currentHealth,after:repaired.result.currentHealth,usedAtMs:now};
    // onboarding-host-1 (#72.3–#72.5): a healing-item use completes the repair beat.
    tx.update(userRef,{...stock,...onboardingAfterEvent(user.data()!,'repair',now)});tx.set(duel.ref,{...d,vitals,heals:[...d.heals,event],switchLockedUntilMs:now+DUEL_SWITCH_LOCKOUT_MS});
    const reply={...itemSnapshot({...user.data()!,...stock},favorite,now,accountSinceMs),result:{...repaired.result,kind:"duel_repair",runId:d.runId,switchLockedUntilMs:now+DUEL_SWITCH_LOCKOUT_MS}};
    tx.create(receiptRef!,{identity,reply,createdAtMs:now});return reply;
   }
   if(open.length)throw new ItemError("between_battles_only");
  }
  if(c.currentHealth!==undefined && zone){
   const active=readHoloZoneRuns(zone.data()).find(x=>x.settlement===null&&x.closedAtMs===null&&now<=x.expiresAtMs);
   const v=active?.issuedVitals?.[c.holobotId!];const ledger=effectiveVitals(user.data()!.holobotVitals,now)[c.holobotId!];
   if(!v||!ledger||c.currentHealth>v.currentHealth||c.currentHealth>ledger.currentHealth)throw new ItemError("invalid_request");
   // auto-heal-1: the observed in-run HP is the bot's HP now (stamped now, so the repair adds to it, not to older regen).
   useProfile={...useProfile,holobotVitals:{...useProfile.holobotVitals,[c.holobotId!]:{...ledger,currentHealth:c.currentHealth,hpUpdatedAt:now}}};
  }else if(c.currentHealth!==undefined)throw new ItemError("invalid_request");
  let i=0;const r=applyItemCommand(useProfile,favorite,c,now,()=>draws[i++%draws.length],accountSinceMs);
  if(zone && r.updates.holobotVitals){
   const runs=readHoloZoneRuns(zone.data());const active=runs.filter(x=>x.settlement===null&&x.closedAtMs===null&&now<=x.expiresAtMs);
   if(active.some(x=>x.healthSchema!=="rival-health-1"||!x.issuedVitals||!x.squad.includes(c.holobotId!)))throw new ItemError("health_unavailable");
   if(active.length)tx.set(zone.ref,{...zone.data(),runs:runs.map(x=>active.includes(x)?{...x,issuedVitals:{...x.issuedVitals,[c.holobotId!]:plainRow((r.updates.holobotVitals as Record<string,VitalsRow>)[c.holobotId!])},healingItems:[...(x as typeof x & {healingItems?:unknown[]}).healingItems??[],{requestId:c.requestId,itemId:c.itemId,holobotId:c.holobotId,usedAtMs:now}]}:x)});
  }
  // onboarding-host-1 (#72.3–#72.5): the first vendor buy completes the market beat; a healing-item use the repair beat.
  const onboarding=c.operation==='buy'?onboardingAfterEvent(user.data()!,'vendor_purchase',now):c.operation==='use'&&healingItem(c.itemId!)?onboardingAfterEvent(user.data()!,'repair',now):{};
  if(Object.keys(r.updates).length)tx.update(userRef,{...r.updates,...onboarding});
  tx.set(stateRef,{schemaVersion:"desktop-items-2",favoriteId:r.favoriteId},{merge:true});
  tx.create(receiptRef!,{identity,reply:r.reply,createdAtMs:now});return r.reply;
 });
}
export const desktopItemsHost=onCall(async request=>{
 if(!request.auth)throw new HttpsError("unauthenticated","Sign in to use items.");
 try{return await transactDesktopItems(db,request.auth.uid,request.data);}
 // desktop-items-quantity-1: a quantity buy's over_cap / not_enough_holos add host numbers (ItemError.extra) beside
 // rejectionCode; every other refusal has none, so its details stay exactly {rejectionCode}.
 catch(e){if(e instanceof ItemError||e instanceof RepairError||e instanceof HoloZoneError)throw new HttpsError("failed-precondition",e.code,{...(e instanceof ItemError?e.extra:undefined),rejectionCode:e.code});throw e;}
});
