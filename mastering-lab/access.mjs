const timeout=ms=>globalThis.AbortSignal && typeof AbortSignal.timeout==='function'?{signal:AbortSignal.timeout(ms)}:{};
const status=document.getElementById('access-status');
const signIn=document.getElementById('sign-in');
const buy=document.getElementById('buy');
const stripeLink=document.getElementById('stripe-link');
const join=document.getElementById('join');
const manage=document.getElementById('manage');
const retry=document.getElementById('retry-access');
const exportNote=document.getElementById('export-note');
const taxNote=document.getElementById('tax-note');
const paidNotice=document.getElementById('paid-notice');
const specialTicket=document.getElementById('special-ticket');
const ticketKey='mbr:quick-master:special-ticket:v1';
let ticketShown=false;
const showSpecialTicket=eligible=>{
 if(!specialTicket)return;
 if(!eligible){if(specialTicket.open)specialTicket.close();return}
 if(ticketShown||typeof specialTicket.showModal!=='function')return;
 try{if(sessionStorage.getItem(ticketKey)==='seen')return}catch{}
 specialTicket.showModal();
 ticketShown=true;
 try{sessionStorage.setItem(ticketKey,'seen')}catch{}
};
let state={kind:'loading'}, onChange=()=>{}, billingBusy=false, refreshing=false, checkoutOpened=false, publicBillingOpen=false;
const report=(s,options={})=>{
 state=s;
 const a=s.data??{}, n=a.free_remaining, paid=a.paid_remaining??0;
 const comp=a.complimentary===true, member=Boolean(a.member_active)||comp;
 status.textContent=s.message??({
  loading:'Checking export access…',
  anon:'Sign in or create a free account for your first 3 exports.',
  unavailable:'Export access is temporarily unavailable. You can still preview your mix.',
  ready:comp?'Unlimited Quick Master exports are included with your account.':member?'Membership active. Your Quick Master exports are included.':
   n>0?`${n} free export${n===1?'':'s'} remaining.`:paid>0?`${paid} paid export${paid===1?'':'s'} ready.`:'You’ve used all 3 free exports.'
 })[s.kind];
 exportNote.textContent=s.kind==='ready'?comp?'Export as often as you like. No purchase is needed.':member?'Exports are included with your membership.':n>0?
 `You have ${n} free export${n===1?'':'s'} left. Previewing doesn’t use one.`:paid>0?`You have ${paid} paid export${paid===1?'':'s'} available.`:(a.credit_checkout_available||a.checkout_available?'No exports left. See the paid options below.':'No exports left. Paid access is coming soon.'):
 s.kind==='anon'?'Sign in below for 3 free exports. Previewing doesn’t use one.':'Previewing doesn’t use an export.';
 if(paidNotice)paidNotice.hidden=Boolean(publicBillingOpen||a.checkout_available||a.credit_checkout_available);
 if(taxNote)taxNote.hidden=!(s.kind==='ready'&&a.tax_included);
 signIn.hidden=s.kind!=='anon';
 join.hidden=!(s.kind==='ready'&&!member&&a.checkout_available);
 manage.hidden=!(s.kind==='ready'&&a.can_manage);
 buy.hidden=!(s.kind==='ready'&&!member&&a.credit_checkout_available&&!a.can_master);
 buy.disabled=join.disabled=manage.disabled=billingBusy;
 if(member||a.can_master&&checkoutOpened)stripeLink.hidden=true;
 showSpecialTicket(s.kind==='ready'&&comp&&a.can_master===true);
 retry.hidden=s.kind!=='unavailable'&&!options.retry;
 onChange();
};
class ApiError extends Error{
 constructor(response,data){super(typeof data.error==='string'?data.error:'Request failed.');this.code=response.status;this.data=data}
}
async function api(path,body,requestOptions={}){
 const response=await fetch(path,{credentials:'same-origin',cache:'no-store',redirect:'error',...requestOptions,...(body===undefined?{}:{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
 })});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new ApiError(response,data);
 return data;
}
const valid=d=>d&&typeof d.member_active==='boolean'&&Number.isInteger(d.free_remaining)&&d.free_remaining>=0&&typeof d.can_master==='boolean';
async function refresh(){
 if(refreshing||billingBusy)return;
 refreshing=true;
 if(state.kind!=='ready')report({kind:'loading'});
 try{
  const data=await api('/api/mastering-access',undefined,timeout(12000));
  if(!valid(data))throw Error('Unexpected export access response');
  const query=new URLSearchParams(location.search), notice=query.get('membership'), credit=query.get('credit');
  const message=notice==='success'&&!data.member_active?'Membership payment is being verified. Use Check access again in a moment.':
   notice==='cancel'&&!data.member_active?'Checkout canceled. No new membership was activated.':credit==='success'&&!data.can_master?'Payment is being verified. Check access again in a moment.':credit==='cancel'?'Checkout canceled. No export was purchased.':undefined;
  if(notice||credit){const url=new URL(location.href);url.searchParams.delete('membership');url.searchParams.delete('credit');history.replaceState(null,'',url);}
  report({kind:'ready',data,message},{retry:checkoutOpened||notice==='success'&&!data.member_active||credit==='success'&&!data.can_master});
 }catch(error){
  if(error.code===401){
   report({kind:'anon'});
   try{const settings=await api('/api/mastering-public-status',undefined,timeout(4500));publicBillingOpen=settings.paid_enrollment_open===true;report({kind:'anon'});}catch{}
  }else report({kind:'unavailable'});
 }
 finally{refreshing=false;}
}
export function watchAccess(callback){onChange=callback;refresh()}
export function canExport(attempt){
 return state.kind==='ready'&&(state.data.can_master||Boolean(attempt?.sent));
}
export async function authorizeExport(attempt){
 if(!canExport(attempt))throw Error('Sign in and check your export access first.');
 attempt.sent=true;
 try{
  const data=await api('/api/mastering-access',{request_id:attempt.id},timeout(15000));
  if(data.allowed!==true||!valid(data))throw Error('Export not authorized. Try again.');
  report({kind:'ready',data});
 }catch(error){
  if(error.code===401){report({kind:'anon'});throw Error('Your session ended. Sign in and try again.')}
  if(error.code===403&&valid(error.data)){
   report({kind:'ready',data:error.data});attempt.sent=false;
   throw Error(error.data.credit_checkout_available||error.data.checkout_available?'No exports left. See the paid options below.':'No exports left. Paid access is coming soon.');
  }
  throw Error('Couldn’t confirm access. Retry this same export; it won’t use another credit.');
 }
}
async function billing(action){
 if(billingBusy||state.kind!=='ready')return;
 billingBusy=true;stripeLink.hidden=true;report({...state,message:'Opening secure Stripe billing…'});
 try{
  const data=await api('/api/mastering-membership',{action},timeout(15000));
  const url=new URL(data.url);
  if(url.protocol!=='https:'||!['checkout.stripe.com','billing.stripe.com'].includes(url.hostname))throw Error('Unexpected billing destination');
  stripeLink.href=url.href;stripeLink.textContent=action==='portal'?'Open Stripe billing in a new tab':'Open Stripe Checkout in a new tab';
  billingBusy=false;report({...state,message:'Open the secure Stripe link below. Keep this tab open so your mix stays here.'});stripeLink.hidden=false;stripeLink.focus();
 }catch{
  billingBusy=false;
  report({...state,message:'Couldn’t open Stripe billing. Try again in a moment.'});
 }
}
buy.addEventListener('click',()=>billing('buy_credit'));
stripeLink.addEventListener('click',()=>{checkoutOpened=true;retry.hidden=false;});
window.addEventListener('focus',()=>{if(checkoutOpened)refresh()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&checkoutOpened)refresh()});
join.addEventListener('click',()=>billing('checkout'));
manage.addEventListener('click',()=>billing('portal'));
retry.addEventListener('click',refresh);
window.addEventListener('pageshow',e=>{if(e.persisted){billingBusy=false;refresh()}});
