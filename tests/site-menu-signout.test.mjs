import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addAccountMenu} from '../site-navigation.mjs';
const fixture=()=>{
 const create=tag=>({tag,children:[],listeners:{},
  append(...nodes){this.children.push(...nodes);for(const node of nodes)node.remove=()=>{this.children=this.children.filter(x=>x!==node);};},
  setAttribute(){},addEventListener(name,handler){this.listeners[name]=handler;},
  querySelector(selector){return this.children.find(x=>'.'+x.className===selector);}
 });
 return {create,nav:create('nav')};
};
const json=value=>({ok:true,json:async()=>value});
test('signed-out visitors do not see Sign out',async()=>{
 const {create,nav}=fixture();
 await addAccountMenu(nav,{create,request:async()=>json({user:null})});
 assert.equal(nav.children.length,0);
});
test('logged-in visitors see Sign out, which clears the server session before going home',async()=>{
 const {create,nav}=fixture();
 let home=0;
 const request=async(path,options)=>{
  assert.equal(path,'/api/portal-auth');
  assert.equal(options.credentials,'same-origin');
  if(!options.method)return json({user:{id:'member'}});
  assert.equal(options.method,'POST');
  assert.deepEqual(JSON.parse(options.body),{action:'logout'});
  assert.equal(home,0);
  return json({ok:true});
 };
 await addAccountMenu(nav,{create,request,home:()=>home++});
 const [form]=nav.children;
 assert.equal(form.children[0].textContent,'Sign out');
 await form.listeners.submit({preventDefault(){}});
 assert.equal(home,1);
});
test('failed sign out stays on the page and shows a retry message',async()=>{
 const {create,nav}=fixture();
 await addAccountMenu(nav,{create,request:async(_path,opts)=>opts.method?{ok:false}:json({user:{id:'member'}}),home:()=>assert.fail()});
 const [form]=nav.children;
 await form.listeners.submit({preventDefault(){}});
 assert.equal(form.children[0].disabled,false);
 assert.match(form.children[1].textContent,/Try again/);
 await addAccountMenu(nav,{create,request:async()=>json({user:null})});
 assert.equal(nav.children.length,0);
});
