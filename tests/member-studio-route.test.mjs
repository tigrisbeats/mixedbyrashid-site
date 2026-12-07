import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemberStudioRequestsHandler} from '../netlify/functions/member-studio-requests.mjs';
import {portalLoginDestination} from '../netlify/functions/portal-login.mjs';
const base='https://example.net/api/member-studio-requests';
const key='abc00000-dead-beef-dfee-feed00000000';
const slot={action:'request',requestKey:key,start:'2027-02-01T16:00:00Z',end:'2027-02-01T18:00:00Z'};
const outcome={ok:true,request:{id:key,status:'requested',studioReserved:false}};
const post=v=>new Request(base,{method:'POST',body:JSON.stringify(v),headers:{'content-type':'application/json'}});
function make(props={}){
 const spy=[];
 const settings={enabled:true,mode:'test',reviewEnabled:true,ownerIds:['owner-id'],checkSharedCalendar:()=>{},verifyBusyBlock:()=>{}};
 const service=(label,data)=>async (db,inputs)=>{spy.push([label,db,inputs]);return data};
 const runtime=()=>settings;
 const resolver=()=>{};
 const handler=createMemberStudioRequestsHandler({runtime,user:async()=>({id:'member-a',roles:['admin','owner']}),origin:()=>{},
   db:mode=>mode,terms:mode=>{assert.equal(mode,'test');return resolver},
   list:async (...args)=>{spy.push(['list',...args]);return []},
   requestSlot:service('request',outcome),approve:service('approve',outcome),decline:service('decline',outcome),complete:service('complete',outcome),...props});
 return {handler,spy,settings,resolver};
}
test('member authorization only uses Identity, server terms and sandbox database',async()=>{
 const {handler,spy,resolver}=make();
 const response=await handler(post(slot));assert.equal(response.status,201);
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.equal(spy[0][1],'test');
 assert.deepEqual(spy[0][2].trusted,{memberId:'member-a'});
 assert.equal(spy[0][2].resolvePaidTerm,resolver);
 assert.equal((await handler(post({...slot,paidTerm:{paid:true}}))).status,400);
 assert.equal((await handler(post({...slot,mode:'live'}))).status,400);
 await handler(new Request(base));assert.deepEqual(spy.at(-1),['list','test','member-a',false]);
});
test('owner review requires exact server ID, verified origin, and provider block proof',async()=>{
 const m=make();
 const approve={action:'approve',requestId:key,calendarEventId:'block_id'};
 assert.equal((await m.handler(post(approve))).status,403);
 assert.equal((await m.handler(new Request(base+'?view=owner'))).status,403);
 const o=make({user:async()=>({id:'owner-id'})});
 assert.equal((await o.handler(post(approve))).status,200);
 assert.deepEqual(o.spy[0][2].trusted,{role:'owner',ownerId:'owner-id',calendarProvider:'google-calendar'});
 assert.equal(o.spy[0][2].verifyBusyBlock,o.settings.verifyBusyBlock);
 assert.equal((await o.handler(post({...approve,calendarBlock:{verified:true}}))).status,400);
 assert.equal((await o.handler(post({action:'complete',requestId:key,attestSessionOccurred:false}))).status,400);
 assert.equal((await o.handler(post({action:'complete',requestId:key,attestSessionOccurred:true}))).status,200);
 assert.equal((await o.handler(post({action:'decline',requestId:key}))).status,200);
 assert.equal((await o.handler(new Request(base+'?view=owner'))).status,200);
 assert.deepEqual(o.spy.at(-1),['list','test','owner-id',true]);
 o.settings.reviewEnabled=false;assert.equal((await o.handler(post(approve))).status,403);
 const csrf=make({origin:()=>{throw {statusCode:403}}});
 assert.equal((await csrf.handler(post(slot))).status,403);assert.equal(csrf.spy.length,0);
});
test('fails closed for unavailable, unsupported or unverified input',async()=>{
 const {handler,spy,settings}=make();
 settings.checkSharedCalendar=null;assert.equal((await handler(post(slot))).status,503);
 settings.mode='other';assert.equal((await handler(post(slot))).status,503);
 assert.equal(spy.length,0);
 assert.equal((await make().handler(post({...slot,start:'x'.repeat(4500)}))).status,400);
 const guest=make({user:async()=>null});
 assert.equal((await guest.handler(new Request(base))).status,401);
});
test('login next accepts Studio routes but no foreign origin',()=>{
 assert.equal(portalLoginDestination('/studio-membership/?view=owner'),'/studio-membership/?view=owner');
 assert.equal(portalLoginDestination('//evil.example/studio-membership/'),'/client');
});

test('owner code approval uses the saved slot and still requires independent proof of the exact event',async()=>{
 const saved={requestId:key,status:'requested',startsAt:slot.start,endsAt:slot.end};
 const own=make({user:async()=>({id:'owner-id'}),load:async (db,id)=>{assert.equal(db,'test');assert.equal(id,key);return saved;}});
 let lookedUp=0;
 own.settings.lookUpBlock=async o=>{lookedUp++;assert.deepEqual(o,saved);return {kind:'found',eventId:'exact-google-id'};};
 assert.equal((await own.handler(post({action:'approve',requestId:key}))).status,200);
 assert.equal(lookedUp,1);assert.equal(own.spy[0][2].input.calendarEventId,'exact-google-id');
 assert.equal(own.spy[0][2].verifyBusyBlock,own.settings.verifyBusyBlock);
 own.settings.lookUpBlock=async()=>({kind:'unavailable'});
 assert.equal((await own.handler(post({action:'approve',requestId:key}))).status,409);
});
