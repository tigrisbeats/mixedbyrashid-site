import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {additionalLiveOwnerIds,isWebsiteOwner} from '../netlify/lib/owner-workspace-access.mjs';
import {createOwnerWorkspace} from '../netlify/functions/owner-workspace.mjs';
import {isPortalAdmin} from '../netlify/lib/auth.mjs';
import {resolveMemberSongStaff,memberSongStaffHandler} from '../netlify/functions/member-song-staff.mjs';
import {memberSongDeliveryHandler} from '../netlify/functions/member-song-delivery.mjs';
import {studioRequestRuntime} from '../netlify/functions/member-studio-requests.mjs';
import {portalLoginDestination} from '../netlify/functions/portal-login.mjs';

const user={id:'immutable-owner'};const values={CONTEXT:'production',MIX_MASTER_LIVE_STAFF_OWNER_ID:user.id,STUDIO_MEMBER_LIVE_OWNER_IDS:'older-owner, '+user.id};
const byEnv=(opts)=>k=>opts[k];
test('exact owner identity requires both live settings; never takes a role or email from the visitor',()=>{
 assert.equal(isWebsiteOwner(user,byEnv(values)),true);
 assert.equal(isWebsiteOwner({id:'client',roles:['admin'],email:'duplicate@example.test'},byEnv(values)),false);
 assert.equal(isWebsiteOwner({id:'older-owner'},byEnv(values)),false);
 assert.equal(isWebsiteOwner(user,byEnv({...values,CONTEXT:'deploy-preview'})),false);
 assert.equal(isWebsiteOwner(user,byEnv({...values,STUDIO_MEMBER_LIVE_OWNER_IDS:''})),false);
});
test('private endpoints do not query or disclose the queues for guests or customers',async()=>{
 let actor=null,reads=0;
 const handler=createOwnerWorkspace({identity:async()=>actor,authorize:u=>isWebsiteOwner(u,byEnv(values)),db:()=>({}),summary:async()=>{reads++;return {open_member_projects:3}}});
 const hit=(path='')=>handler(new Request('https://example.test/api/owner-workspace'+path));
 let r=await hit();assert.equal(r.status,401);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await r.json()).workspaces,undefined);
 actor={id:'different',roles:['admin'],email:'https://mixedbyrashid.netlify.app/owner/'};r=await hit('?view=shortcut');assert.equal(r.status,404);assert.equal((await r.json()).path,undefined);assert.equal(reads,0);
 actor=user;r=await hit('?view=shortcut');assert.deepEqual(await r.json(),{available:true,path:'/owner/'});assert.equal(reads,0);
 r=await hit();const d=await r.json();assert.equal(reads,1);assert.equal(d.overview.open_member_projects,3);
 assert.deepEqual(d.workspaces.map(x=>x.path),['/member-work/','/studio-membership/?view=owner','/admin']);
 assert.equal((await handler(new Request('https://example.test/api/owner-workspace',{method:'POST'}))).status,405);
});
test('normal sign-in can return to owner workspace, but shows no owner choice',async()=>{
 assert.equal(portalLoginDestination('/owner/'),'/owner/');
 assert.equal(portalLoginDestination('//somewhere.test/owner/'),'/client');
 const [login,client,owner]=await Promise.all(['../login.html','../client-dashboard.html','../owner/index.html'].map(x=>readFile(new URL(x,import.meta.url),'utf8')));
 assert.doesNotMatch(login,/sign in as owner|href=["']\/owner/i);
 assert.doesNotMatch(client,/href=["']\/owner|Open owner dashboard/i);
 assert.match(owner,/id="owner-view" hidden/);
 assert.doesNotMatch(owner,/href="\/(member-work|admin|studio-membership)/);
});

test('the configured website owner can enter legacy direct orders even without a general admin role',()=>{
 const old=globalThis.Netlify;
 try{
  globalThis.Netlify={env:{get:byEnv(values)}};
  assert.equal(isPortalAdmin(user),true);
  assert.equal(isPortalAdmin({id:'customer',roles:[],email:'client@example.test'}),false);
 }finally{
  if(old)globalThis.Netlify=old;else delete globalThis.Netlify;
 }
});

test('a second exact Identity can access the live dashboard, direct orders and Studio without changing customer or preview access',async()=>{
 const extra={id:'11111111-2222-4333-8444-555555555555'};
 const impostor={id:'11111111-2222-4333-8444-555555555556',email:'owner@example.test',roles:['staff']};
 const env={...values,PORTAL_LIVE_ADDITIONAL_OWNER_IDS:'email@example.test, '+extra.id,STUDIO_MEMBER_LIVE_REQUESTS_ENABLED:'true',STUDIO_MEMBER_LIVE_OWNER_REVIEW_ENABLED:'true',MIX_MASTER_LIVE_STAFF_API_ENABLED:'true'};
 const get=byEnv(env);
 assert.deepEqual(additionalLiveOwnerIds(get),[extra.id]);
 assert.equal(isWebsiteOwner(user,get),true);
 assert.equal(isWebsiteOwner(extra,get),true);
 assert.equal(isWebsiteOwner(impostor,get),false);
 assert.equal(isWebsiteOwner(extra,byEnv({...env,CONTEXT:'deploy-preview'})),false);
 const route=actor=>createOwnerWorkspace({identity:async()=>actor,authorize:u=>isWebsiteOwner(u,get)});
 const req=new Request('https://example.test/api/owner-workspace?view=shortcut');
 assert.equal((await route(extra)(req)).status,200);
 assert.equal((await route(impostor)(req)).status,404);
 const old=globalThis.Netlify;
 try{
  globalThis.Netlify={env:{get}};
  assert.equal(isPortalAdmin(extra),true);
  assert.equal(isPortalAdmin(impostor),false);
  assert.deepEqual(studioRequestRuntime().ownerIds,['older-owner',user.id,extra.id]);
 }finally{
  if(old)globalThis.Netlify=old;else delete globalThis.Netlify;
 }
 const settings=resolveMemberSongStaff('live',get);
 assert.deepEqual(settings.additionalOwnerIds,[extra.id]);
 assert.deepEqual(resolveMemberSongStaff('test',get).additionalOwnerIds,[]);
 // Both owners pass the access check; the intentionally invalid action stops before any file/data access.
 const request=endpoint=>new Request('https://example.test/api/'+endpoint,{method:'POST',body:'{"action":"not-real"}'});
 for(const [actor,expected] of [[user,400],[extra,400],[impostor,403]]){
  const h=memberSongStaffHandler({identity:async()=>actor,getSettings:()=>settings,verifyOrigin:()=>{}});
  assert.equal((await h(request('member-song-staff'))).status,expected);
 }
 // A validated additional owner may reserve deliveries; malformed input stops before storage.
 const reserve=()=>new Request('https://example.test/api/member-song-delivery',{method:'POST',body:'{"action":"reserve"}'});
 for(const [actor,expected] of [[user,400],[extra,400],[impostor,403]]){
  const h=memberSongDeliveryHandler({identity:async()=>actor,settings:()=>settings,verify:()=>{},db:()=>({begin:fn=>fn(()=>assert.fail('Invalid project should not query data'))}),r2:()=>({})});
  assert.equal((await h(reserve())).status,expected);
 }
});
