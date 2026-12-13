const by=id=>document.getElementById(id), status=by('queue-note'), queue=by('queue');
const show=(tag,text)=>{const x=document.createElement(tag);x.textContent=text;return x;};
const when=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'});
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
async function send(body){
 const res=await fetch('/api/retail-studio-booking',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 if(res.status===401){location.replace('/login?next=%2Fowner%2Frecording%2F');return null;}
 const data=await res.json();
 if(!res.ok)throw new Error(data.error||'Could not load requests.');
 return data;
}
function card(row,automaticCheckout,automaticHold){
 const box=show('article','');box.className='owner-card';
 box.append(show('h2',row.name),show('p',row.email),show('p',when.formatRange(new Date(row.start),new Date(row.end))+' CT'),
  show('p',row.hours+' hours · '+money.format(row.deposit/100)+' deposit'));
 if(row.status==='paid'){box.append(show('p','Confirmed · 50% deposit verified by Stripe.'));return box;}
 if(row.manual_calendar_release){box.append(show('p','Checkout closed. Remove only the Busy hold with this exact title from the shared studio calendar:'),show('code',row.code));return box;}
 if(row.status==='declined'){box.append(show('p','Closed. Check the calendar before opening this time.'));return box;}
 if(row.status==='ready'||row.status==='closing'){
  box.append(show('p',row.status==='closing'?'New checkout is paused while this hold is being released.':'Deposit available in the client’s account. If Stripe already shows payment, verify it before requesting any further payment.'));
  const note={sent:'Deposit email accepted for delivery.',queued:'Deposit email queued.',needs_review:'Email could not be confirmed. Check Sent before notifying the client manually.',not_enabled:'No email was sent by the site.'}[row.notification];
  if(note&&row.status==='ready')box.append(show('p',note));
  if(row.release_available){
   const release=show('button',row.status==='closing'?'Retry release':'Release unpaid hold');release.type='button';release.className='btn secondary';
   release.addEventListener('click',async()=>{
    if(row.status!=='closing'&&!confirm('Close this unpaid checkout and release the time?'))return;
    release.disabled=true;status.textContent='Checking Stripe and the calendar…';
    try{
     const result=await send({action:'release',id:row.id});
     if(result){
      await refresh();
      status.textContent=result.status==='released'?'Unpaid hold released.':'Checkout closed. See the matching calendar hold below.';
     }
    }catch(e){
     await refresh();
     status.textContent=e.message;
    }finally{release.disabled=false;}
   });
   box.append(release);
  }
  return box;
 }
 const code=show('code',row.code);code.className='owner-note';
 const calEnd=when.format(new Date(Date.parse(row.end)+30*60000));
 const instructions=show('p','Add a Busy event to the shared studio calendar from '+when.format(new Date(row.start))+' through '+calEnd+' CT (includes cleanup). Use this exact event title:');
 const copy=show('button','Copy event title');copy.type='button';copy.className='btn secondary';
 copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(row.code);copy.textContent='Copied';}catch{copy.textContent='Select and copy the title above';}});
 const form=show('form','');
 const approve=show('button','Confirm and release deposit');approve.className='btn primary';approve.type='submit';
 const decline=show('button','Decline request');decline.className='btn secondary';decline.type='button';
 const feedback=show('p','');feedback.setAttribute('role','status');
 async function change(payload){
  approve.disabled=decline.disabled=true;
  try{if(await send({...payload,id:row.id}))await refresh();}
  catch(e){feedback.textContent=e.message;}
  finally{approve.disabled=decline.disabled=false;}
 }
 let invoice;
 if(!automaticCheckout){
  invoice=show('input','');invoice.type='url';invoice.required=true;invoice.id='invoice-'+row.id;
  invoice.placeholder='https://invoice.stripe.com/…';
  const label=show('label','Hosted Stripe invoice URL');label.htmlFor=invoice.id;
  form.append(show('p','In Stripe, choose “Send invoice or payment page link manually,” then paste the payment URL here. Only share it after this request is approved.'),label,invoice);
 }else{
  form.append(show('p',(automaticHold?'Approval checks availability and holds this time on the studio calendar. ':'After the calendar hold is in place, approve this request. ')+'The client can pay the '+money.format(row.deposit/100)+' deposit from My Studio Bookings. No invoice to create or send.'));
 }
 form.append(approve);
 form.addEventListener('submit',e=>{e.preventDefault();change(invoice?{action:'approve',invoice:invoice.value}:{action:'approve'});});
 decline.addEventListener('click',()=>{if(confirm('Decline this recording request?'))change({action:'decline'});});
 if(!automaticHold)box.append(instructions,code,copy);
 box.append(form,decline,feedback);
 return box;
}
async function refresh(){
 try{
  const data=await send({action:'queue'});if(!data)return;
  queue.replaceChildren(...data.requests.map(row=>card(row,data.automatic_checkout,data.automatic_hold)));queue.hidden=false;
  status.textContent=data.requests.length?'':'No upcoming studio requests.';
 }catch(e){status.textContent=e.message;}
}
refresh();
