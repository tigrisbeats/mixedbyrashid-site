import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {isWebsiteOwner} from '../netlify/lib/owner-workspace-access.mjs';
import {createOwnerWorkspace} from '../netlify/functions/owner-workspace.mjs';
import {isPortalAdmin} from '../netlify/lib/auth.mjs';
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
