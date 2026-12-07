import {refreshStudioSongs,studioSongRegistration} from './songs.mjs';
const $=s=>document.getElementById(s);
const owner=new URLSearchParams(location.search).get('view')==='owner';
const local=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const human=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'});
const show=t=>$('status').textContent=t;
if(owner)$('login').href='/login?next='+encodeURIComponent('/studio-membership/?view=owner');
const endpoint='/api/member-studio-requests';
let pending=null,busy=false;
const notes={studio_requests_closed:'Studio requests aren’t open yet.',studio_calendar_unavailable:'Calendar verification is temporarily unavailable. Nothing was reserved.',
 studio_conflict:'This time conflicts with another request or calendar block.',owner_required:'Only the studio owner can review requests.',
 active_paid_studio_term_required:'An active paid Studio membership is required for this date.',calendar_block_mismatch:'The linked Busy block did not match the time and 30-minute buffer.',
 outside_paid_term:'The session must end within your active paid period.',minimum_notice:'Choose a time at least 12 hours from now.',
 invalid_duration:'Choose a session between 2 and 4 hours.',crosses_local_day:'Keep the session within one Dallas calendar day.',
 daily_cap:'That would exceed 4 hours in one Dallas day.',weekly_day_cap:'That would exceed 3 Dallas studio days this week.',
 not_confirmed_ended:'Only an ended, confirmed session can be marked completed.',
 not_cancelable:'Only an upcoming, verified booking can be canceled here.',
 calendar_block_still_busy:'The original Busy block is still on the calendar. Remove it there first, then retry.'};
function convertDallas(v){
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v))return null;
 const possibilities=['-05:00','-06:00'].map(o=>new Date(v+o)).filter(x=>Number.isFinite(+x)&&(()=>{
  const p=Object.fromEntries(local.formatToParts(x).map(v=>[v.type,v.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`===v;
 })());
 return possibilities.length===1?possibilities[0].toISOString():null;
}
function text(tag,s){const el=document.createElement(tag);el.textContent=s;return el}
function button(label,handler){const b=text('button',label);b.type='button';b.className='btn secondary';b.addEventListener('click',handler);return b}
async function api(body){
 const r=await fetch(endpoint+(owner?'?view=owner':''),{cache:'no-store',credentials:'same-origin',
  ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const d=await r.json();
 if(r.status===401)$('login').hidden=false;
 if(!r.ok)throw Error(notes[d.code]||(r.status===401?'Sign in to view Studio requests.':'Could not complete the Studio action. No new reservation was confirmed.'));
 return d;
}
function render(requests){
 const root=$('requests');root.replaceChildren();
 if(!requests.length){root.append(text('p','No studio requests to show.'));return;}
 for(const r of requests){
  const card=document.createElement('article');
  card.append(text('h2',human.format(new Date(r.start))+' to '+human.format(new Date(r.end))+' Dallas time'),
   text('p',r.status==='requested'?'Pending review · not reserved':r.status==='confirmed'?'Confirmed by the studio owner':r.status));
  if(owner){
   card.append(text('p','Member ID: '+r.memberId));
   if(r.status==='requested'){
    const code=text('code',r.blockCode||'');
    card.append(text('p','Paste this title onto the Busy block:'),code,
      button('Copy block title',async()=>{try{await navigator.clipboard.writeText(code.textContent);show('Block title copied.');}catch{show('Select and copy the title shown on the request.');}}),
      button('Verify block and approve',()=>act({action:'approve',requestId:r.id},'Request approved after calendar verification.')),
      button('Decline request',()=>act({action:'decline',requestId:r.id},'Request declined.')));
   }
   if(r.status==='confirmed'&&Date.parse(r.start)>Date.now()){
    card.append(text('p','To cancel, remove the Busy block titled '+r.blockCode+' from the linked Studio calendar first.'),
      button('Verify removal and cancel',()=>{if(window.confirm('Cancel this appointment and release its Studio time allowance?'))act({action:'cancel',requestId:r.id},'Appointment canceled and Studio time released.');}));
   }
   if(r.status==='confirmed'&&Date.parse(r.end)<=Date.now()){
    const label=text('label','I confirm this member session actually occurred.');
    const check=document.createElement('input');check.type='checkbox';label.prepend(check);
    const confirm=button('Mark completed',()=>act({action:'complete',requestId:r.id,attestSessionOccurred:check.checked},'Session completed.'));
    confirm.disabled=true;check.addEventListener('change',()=>confirm.disabled=!check.checked);card.append(label,confirm);
   }
   if(r.status==='completed'){const form=studioSongRegistration(r.id);if(form)card.append(form);}
  }
  root.append(card);
 }
}
async function refresh(){const result=await api();try{await refreshStudioSongs()}catch{}render(result.requests);$('member-form').hidden=owner;}
async function act(body,message){
 if(busy)return;
 busy=true;show('Checking Studio requests…');
 try{await api(body);if(body.action==='request'){pending=null;$('member-form').reset();}show(message);
  try{await refresh()}catch{show(message+' Reload to refresh the request list.');}
 }catch(e){show(e.message)}finally{busy=false}
}
if(owner)$('instructions').textContent='Review pending times. On the linked studio calendar, enter an exact Busy block from session start through 30 minutes after session end. Use the request’s block title, with visibility set to Default. Keep guest details out of the title. Approval verifies the block; it does not create an event, send an invitation or charge a deposit.';
$('member-form').addEventListener('submit',e=>{
 e.preventDefault();const start=convertDallas($('start-time').value),end=convertDallas($('end-time').value);
 if(!start||!end){show('Choose valid, unambiguous Dallas times.');return;}
 if(!pending||pending.start!==start||pending.end!==end)pending={action:'request',requestKey:crypto.randomUUID(),start,end};
 act(pending,'Request sent for owner review. This is not a reservation.');
});
try{await refresh();show('');}catch(e){show(e.message);}
