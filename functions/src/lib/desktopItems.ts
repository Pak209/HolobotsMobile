import {DAILY_PACK_ITEM_NAME} from "./rewards79";
import { buildCatalog, ITEM_INVENTORY_FIELD, buildBuddyUnitPurchase, validateBuddyPurchase } from "./vendors";
import { buildItemPurchaseUpdatesRaw, buildPackGrantUpdatesRaw, buildPackRewards, GACHA_PACKS, dailyMissionCounterUpdates } from "./economy";
import { buildEnergyRefillUpdates, buildExpBoosterActivationRaw } from "./mintingEconomy";
import {autoHealStatus,VitalsRow} from "./autoHeal";
import {repairStock,repairGrant,repairUse,RepairError,REPAIR_ITEM,healingItem,healingPurchase,healingQuantityPurchase,HEALING_QUANTITY_MIN,HEALING_QUANTITY_MAX} from "./repairItems";
export const ITEMS_SCHEMA = "desktop-items-2";
/** `extra` (desktop-items-quantity-1, quantity buy only) adds host numbers to the callable error's details next to rejectionCode:
 * over_cap {cap, owned, maxQuantity}, not_enough_holos {price, holosTokens, shortfall}. Every other refusal carries none. */
export class ItemError extends Error { constructor(public code:string,public readonly extra?:Readonly<Record<string,unknown>>){super(code);} }
export type ItemCommand={schemaVersion:string;operation:"read"|"favorite"|"buy"|"use";itemId?:string;requestId?:string;packId?:string;holobotId?:string;currentHealth?:number;quantity?:number};
export function validateItemCommand(raw:unknown):ItemCommand {
 const c=raw as ItemCommand;
 if(!c||Object.keys(c).some(k=>!["schemaVersion","operation","itemId","requestId","packId","holobotId","currentHealth","quantity"].includes(k))||c.schemaVersion!==ITEMS_SCHEMA||!["read","favorite","buy","use"].includes(c.operation))throw new ItemError("invalid_request");
 if(c.operation!=="read"&&(typeof c.itemId!=="string"||c.itemId.length>80||typeof c.requestId!=="string"||!/^[a-zA-Z0-9_-]{1,128}$/.test(c.requestId)))throw new ItemError("invalid_request");
 if(c.packId!==undefined&&(typeof c.packId!=="string"||c.packId.length>60))throw new ItemError("invalid_request");
 if(c.holobotId!==undefined&&(typeof c.holobotId!=="string"||!/^([a-z]{2,12})$/.test(c.holobotId)))throw new ItemError("invalid_request");
 if(c.currentHealth!==undefined&&(c.operation!=="use"||!healingItem(c.itemId!)||typeof c.currentHealth!=="number"||!Number.isFinite(c.currentHealth)||c.currentHealth<0))throw new ItemError("invalid_request");
 // desktop-items-quantity-1 (DECISIONS #72.32): `quantity` (integer 1-99) only on a "buy" of a healing item, with no packId /
 // holobotId (the same gate as currentHealth). Absent = the legacy one-per-buy request; JSON.stringify drops the undefined key,
 // so the legacy receipt identity is byte-identical.
 if(c.quantity!==undefined&&(c.operation!=="buy"||!healingItem(c.itemId!)||typeof c.quantity!=="number"||!Number.isInteger(c.quantity)||c.quantity<HEALING_QUANTITY_MIN||c.quantity>HEALING_QUANTITY_MAX||c.packId!==undefined||c.holobotId!==undefined))throw new ItemError("invalid_request");
 return {schemaVersion:ITEMS_SCHEMA,currentHealth:c.currentHealth,operation:c.operation,itemId:c.itemId,requestId:c.requestId,packId:c.packId,holobotId:c.holobotId,quantity:c.quantity};
}
function checked(profile:Record<string,unknown>){for(const key of [...Object.values(ITEM_INVENTORY_FIELD),"holosTokens","dailyEnergy","maxDailyEnergy","expBoosterActiveUntil"]){const v=profile[key];if(v!==undefined&&(typeof v!=="number"||!Number.isFinite(v)||v<0))throw new ItemError("unavailable");}}
/** What the item does, for the player. Shown as sent (Unity ItemsScreen, FavoriteItemHud), never compared. */
function itemWords(id:string,kind:string):string{
 const heal=healingItem(id);
 if(heal)return `${heal.fraction<1?`Restores ${heal.fraction*100}% of`:"Fully restores"} one squad Holobot's health. Not in the Arena.`;
 if(kind==="buddy_unit")return "Used to catch a wild Holobot. One use.";
 switch(id){
  case "item.energy_refill":return "Fills your training energy to its maximum. It heals nobody.";
  case "item.exp_booster":return "Doubles Holobot EXP from fights for 24 hours.";
  case "item.gacha_ticket":return "Opens a Cache with random rewards.";
  case "item.arena_pass":return "Pays one Arena entry.";
  case "item.rank_skip":return "Lifts one Holobot to its next rank. Use it in the Holobots app.";
  case "item.wildcard_blueprints":return "Blueprints for any Holobot. Assign them in the Holobots app.";
  default:return "Used on its own screen.";}
}
/** `accountSinceMs`: when the account began (rewards-79 sells the first Rank Skip on day 8). The daily pack is sold in the shop alone: its
 * wildcards already stand here once. */
export function itemSnapshot(profile:Record<string,unknown>,favoriteId:string|null,now:number,accountSinceMs?:number){
 checked(profile);const catalog=buildCatalog(profile,"marketplace",now,[],accountSinceMs);
 const viewListings=catalog.listings.filter(l=>l.displayName!==DAILY_PACK_ITEM_NAME);viewListings.push({listingId:"buddy.light",kind:"buddy_unit",displayName:"Light Buddy Unit",price:0,currency:"holos",quantity:1,owned:catalog.inventory.buddyUnits.light,affordable:false,available:false,availableAtMs:0,details:{tierId:"buddy_light"},purchase:{callable:"",request:{}}});
 const items=viewListings.filter(l=>l.kind==="item"||l.kind==="buddy_unit").map(l=>({...l,
 useMode:healingItem(l.listingId)?"repair":l.listingId==="item.energy_refill"?"energy":l.listingId==="item.exp_booster"?"boost":l.listingId==="item.gacha_ticket"?"cache":l.kind==="buddy_unit"?"capture":"context",
 canUse:l.owned>0&&(healingItem(l.listingId)?true:l.listingId==="item.energy_refill"?Number(profile.dailyEnergy||0)<Number(profile.maxDailyEnergy||100):l.listingId==="item.exp_booster"?Number(profile.expBoosterActiveUntil||0)<=now:l.listingId==="item.gacha_ticket"),
 description:itemWords(l.listingId,l.kind)}));
 const concepts=[
 ["market_booster","Market Booster","A limited-use boost that improves rewards from eligible activities."],
 ["holo_pack","Holo Pack","A sealed reward pack containing Parts, materials, currency, or other useful items."],
 ["blueprint_fragment","Blueprint Fragment","Found in HoloZones. The Workshop crafts healing items with it."],
 ["sync_shard","Sync Shard","Crystallized Sync energy for Holobot upgrades and advanced crafting."],
 ["holos_chip","HOLOS Chip","A physical HOLOS pickup used for purchases throughout HoloCity."],
 ["bond_catalyst","Bond Catalyst","Strengthens the Pilot–Holobot bond and accelerates Bond progression."],
 ["training_booster","Training Booster","Temporarily increases rewards earned from training activities."],
 ["power_module","Power Module","Improves offensive strength and Break damage."],
 ["guard_module","Guard Module","Improves defense and damage resistance."],
 ["speed_module","Speed Module","Improves movement, reaction speed, and recovery."],
 ["focus_module","Focus Module","Improves Special generation, accuracy, or ability efficiency."]];
 const stocks=profile.itemStocks as Record<string,unknown>|undefined;
 for(const [key,name,description] of concepts){const count=stocks?.[key]??0;if(typeof count!=="number"||!Number.isSafeInteger(count)||count<0)throw new ItemError("unavailable");items.push({listingId:"item."+key,kind:"item",displayName:name,price:0,currency:"holos",quantity:1,owned:count,affordable:false,available:false,availableAtMs:0,details:{},purchase:{callable:"",request:{}},useMode:"context",canUse:false,description:description+(key==="blueprint_fragment"?"":" Not in the game yet.")});}

 // auto-heal-1: every row is the bot's regenerated HP at the server's `now`, plus fullAtMs (server ms when regen alone reaches
 // max; null when full) and fullInMs (the same as a duration from this reply, so a client clock that disagrees with the
 // server's still counts down right). No other reply field changes: a profile with no ledger answers byte for byte as before.
 const vitals=readVitalsView(profile.holobotVitals,now);const repairTargets=Object.entries(vitals).filter(([,v])=>v&&Number.isFinite(v.currentHealth)&&Number.isFinite(v.maxHealth)&&v.currentHealth>=0&&v.currentHealth<v.maxHealth).map(([id])=>id);
 return {schemaVersion:ITEMS_SCHEMA,repairTargets,vitals,favoriteId:items.some(i=>i.listingId===favoriteId)?favoriteId:null,holosTokens:catalog.holosTokens,items,cachePacks:GACHA_PACKS.map(p=>({id:p.id,name:p.id,price:p.price})),result:null as unknown};
}
type VitalsView={currentHealth:number;maxHealth:number;fullAtMs?:number|null;fullInMs?:number|null};
function readVitalsView(raw:unknown,now:number):Record<string,VitalsView>{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return {};
 const out:Record<string,VitalsView>={};
 for(const [id,v] of Object.entries(raw as Record<string,VitalsRow>)){
  if(!(v&&typeof v==="object"&&Number.isFinite(v.currentHealth)&&Number.isFinite(v.maxHealth)&&v.maxHealth>0&&v.currentHealth>=0&&v.currentHealth<=v.maxHealth)){out[id]=v;continue;}
  const s=autoHealStatus(v,now);out[id]={...s,fullInMs:s.fullAtMs===null?null:Math.max(0,s.fullAtMs-now)};
 }
 return out;
}
export function applyItemCommand(profile:Record<string,unknown>,favoriteId:string|null,c:ItemCommand,now:number,random:()=>number=Math.random,accountSinceMs?:number){
 const snapshot=itemSnapshot(profile,favoriteId,now,accountSinceMs);const item=snapshot.items.find(i=>i.listingId===c.itemId);if(!item)throw new ItemError("unknown_item");
 let updates:Record<string,unknown>={};let result:unknown={kind:c.operation,itemId:c.itemId};let favorite=favoriteId;
 if(c.operation==="favorite")favorite=c.itemId!;
 else if(c.operation==="buy"&&c.quantity!==undefined){
  // desktop-items-quantity-1: unit price x quantity in one update; over_cap before not_enough_holos, both with host numbers.
  if(!item.available)throw new ItemError("unavailable");
  let bought:ReturnType<typeof healingQuantityPurchase>;
  try{bought=healingQuantityPurchase(profile,item.listingId,c.quantity);}catch(e){if(e instanceof RepairError)throw new ItemError(e.code,e.extra);throw e;}
  updates=bought.updates;result={kind:"buy",itemId:c.itemId,quantity:c.quantity,unitPrice:bought.unitPrice,price:bought.price,owned:bought.owned};
 } else if(c.operation==="buy"){
  if(!item.available||!item.affordable)throw new ItemError(!item.available?"unavailable":"not_enough_holos");
  if(healingItem(item.listingId))updates=healingPurchase(profile,item.listingId);
  else if(item.kind==="buddy_unit")updates=buildBuddyUnitPurchase(profile,validateBuddyPurchase({...item.purchase.request,requestId:c.requestId})).updates;
  else {const purchase=buildItemPurchaseUpdatesRaw(profile,item.displayName,new Date(now),accountSinceMs);if(!purchase)throw new ItemError("unavailable");updates=purchase.updates;}
 } else if(c.operation==="use"){
  if(!item.canUse)throw new ItemError(item.owned<=0?"no_item":"unavailable");
  if(item.useMode==="repair"){try{const r=repairUse(profile,c.holobotId,c.itemId!,now);updates=r.updates;result=r.result;}catch(e){if(e instanceof RepairError)throw new ItemError(e.code);throw e;}}
  else if(item.useMode==="energy")updates=buildEnergyRefillUpdates(profile)!;
  else if(item.useMode==="boost"){const boost=buildExpBoosterActivationRaw(profile,now);if(boost.refusal!==null)throw new ItemError(boost.refusal);updates=boost.updates;}
  else if(item.useMode==="cache"){
   const pack=GACHA_PACKS.find(p=>p.id===c.packId);if(!pack)throw new ItemError("choose_cache");const tickets=Number(profile.gachaTickets||0);if(tickets<pack.price)throw new ItemError("no_item");
   const rewards=buildPackRewards(pack.id,random);updates={...buildPackGrantUpdatesRaw(profile,rewards),gachaTickets:tickets-pack.price,packHistory:[{id:"desktop_cache_"+c.requestId,items:[...rewards.map(item=>({name:item.label,rarity:item.rarity})),{name:"Emergency Patch",rarity:"common"}],openedAt:new Date(now).toISOString(),packId:pack.id},...(Array.isArray(profile.packHistory)?profile.packHistory:[])].slice(0,50),...dailyMissionCounterUpdates(profile,"boosterPacksToday",new Date(now))};result={kind:"cache",items:[...rewards,{id:"repair_"+c.requestId,label:"Emergency Patch",rarity:"common",grant:{type:"repair",amount:1}}]};
  }else throw new ItemError("context_required");
 }
 return {updates,favoriteId:favorite,reply:{...itemSnapshot({...profile,...updates},favorite,now,accountSinceMs),result}};
}
