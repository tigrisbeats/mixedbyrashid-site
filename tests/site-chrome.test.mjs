import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const pages=['index.html','mastering-lab/index.html','memberships/index.html','booking.html','beats.html','order.html','policies.html','client-dashboard.html','login.html','signup.html','verify-email.html','forgot-password.html','reset-password.html','mastering-intake.html','mixing-intake.html','admin-dashboard.html','mix-review.html','royalty-agreement.html','dropbox-connect.html','member-work/index.html','studio-membership/index.html','owner/index.html'];
const expected=['/','/#services','/mastering-lab/','/memberships/','/beats','/#credits','/#testimonials','/#process','/#faq','/policies','/#contact','/client'];
test('every public and portal page shares the same whole-site, same-tab menu',async()=>{
 for(const path of pages){
  const s=await readFile(new URL('../'+path,import.meta.url),'utf8');
  assert.equal((s.match(/<header class="site-header site-shell">/g)||[]).length,1,path);
  assert(s.includes('href="/site-chrome.css"'),path);
  const m=s.match(/<nav class="site-nav" aria-label="Main navigation">([\s\S]*?)<\/nav>/);
  assert(m,path);
  assert(!/\btarget=/i.test(m[1]),path);
  assert.equal((s.match(/src="\/site-navigation\.mjs"/g)||[]).length,1,path);
  const menus=[...m[1].matchAll(/<details class="site-nav-group"><summary>([^<]+)<\/summary><div class="site-nav-dropdown">([\s\S]*?)<\/div><\/details>/g)];
  assert.deepEqual(menus.map(x=>x[1]),['Services','Explore','Help'],path);
  assert.deepEqual(menus.map(x=>[...x[2].matchAll(/href="([^"]+)"/g)].map(a=>a[1])),[expected.slice(1,4),expected.slice(4,7),expected.slice(7,11)],path);
  assert(!m[1].includes('href="/owner'));
  assert(!m[1].includes('href="/admin'));
  assert.deepEqual([...m[1].matchAll(/<a\s+href="([^"]+)"/g)].map(a=>a[1]),expected,path);
  assert.equal((s.match(/class="site-book" href="\/book"/g)||[]).length,1,path);
 }
});

test('homepage section URLs select their tab instead of Home',async()=>{
 const {sectionTab}=await import('../site-navigation.mjs');
 const tab=path=>({getAttribute:()=>path});
 const entries=['/','/#services','/#contact','/#faq','/memberships/'].map(tab);
 for(const [fragment,index] of [['#services',1],['#contact',2],['#faq',3],['#main-content',0],['',0]]){
  assert.equal(sectionTab(entries,fragment),entries[index]);
 }
});


test('group opening and dismissal do not leave more than one menu open', async()=>{
 const {closeOtherMenus}=await import('../site-navigation.mjs');
 const groups=[{open:true},{open:true},{open:true}];
 closeOtherMenus(groups,groups[1]);
 assert.deepEqual(groups.map(g=>g.open),[false,true,false]);
 closeOtherMenus(groups);
 assert.deepEqual(groups.map(g=>g.open),[false,false,false]);
});
