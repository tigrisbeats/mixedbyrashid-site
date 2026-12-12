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
function card(row){
 const box=show('article','');box.className='owner-card';
 box.append(show('h2',row.name),show('p',row.email),show('p',when.formatRange(new Date(row.start),new Date(row.end))+' CT'),
  show('p',row.hours+' hours · '+money.format(row.deposit/100)+' deposit'));
 if(row.status==='paid'){box.append(show('p','Confirmed · 50% deposit verified by Stripe.'));return box;}
 if(row.status==='declined'){box.append(show('p','Closed. Check the calendar before opening this time.'));return box;}
 if(row.status==='ready'){
  box.append(show('p','Deposit link released. Waiting for Stripe to confirm payment. If Stripe already shows this invoice as paid, verify the original payment rather than sending a new invoice.'));
  const note={sent:'Deposit email accepted for delivery.',queued:'Deposit email queued.',needs_review:'Email could not be confirmed. Check Sent before notifying the client manually.',not_enabled:'No email was sent by the site.'}[row.notification];
  if(note)box.append(show('p',note));
  return box;
 }
 const code=show('code',row.code);code.className='owner-note';
 const calEnd=when.format(new Date(Date.parse(row.end)+30*60000));
 const instructions=show('p','Add a Busy event to the shared studio calendar from '+when.format(new Date(row.start))+' through '+calEnd+' CT (includes cleanup). Use this exact event title:');
 const copy=show('button','Copy event title');copy.type='button';copy.className='btn secondary';
 copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(row.code);copy.textContent='Copied';}catch{copy.textContent='Select and copy the title above';}});
 const form=show('form',''), invoice=show('input','');invoice.type='url';invoice.required=true;invoice.id='invoice-'+row.id;
 invoice.placeholder='https://invoice.stripe.com/…';
 const label=show('label','Hosted Stripe invoice URL');label.htmlFor=invoice.id;
 const approve=show('button','Confirm and release deposit');approve.className='btn primary';approve.type='submit';
 const decline=show('button','Decline request');decline.className='btn secondary';decline.type='button';
 const feedback=show('p','');feedback.setAttribute('role','status');
 async function change(payload){
  approve.disabled=decline.disabled=true;
  try{if(await send({...payload,id:row.id}))await refresh();}
  catch(e){feedback.textContent=e.message;}
  finally{approve.disabled=decline.disabled=false;}
 }
 form.append(show('p','Create a one-off live Stripe invoice for '+money.format(row.deposit/100)+' to this customer. Do not charge a saved card. In Stripe, choose “Send invoice or payment page link manually,” then paste the payment URL here and confirm. Only share the payment link after this request is approved.'),label,invoice,approve);
 form.addEventListener('submit',e=>{e.preventDefault();change({action:'approve',invoice:invoice.value});});
 decline.addEventListener('click',()=>{if(confirm('Decline this recording request?'))change({action:'decline'});});
 box.append(instructions,code,copy,form,decline,feedback);
 return box;
}
async function refresh(){
 try{
  const data=await send({action:'queue'});if(!data)return;
  queue.replaceChildren(...data.requests.map(card));queue.hidden=false;
  status.textContent=data.requests.length?'':'No upcoming studio requests.';
 }catch(e){status.textContent=e.message;}
}
refresh();
