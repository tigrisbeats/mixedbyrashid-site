const by=id=>document.getElementById(id);
const panel=by('studio-bookings'),count=by('studio-bookings-count'),list=by('studio-bookings-list');
const fmt=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Chicago'});
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const make=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
try{
 const response=await fetch('/api/retail-studio-booking',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({action:'history'})});
 if(response.status!==401){
  panel.hidden=false;
  if(!response.ok)throw new Error();
  const data=await response.json();
  count.textContent=data.confirmed+' confirmed studio '+(data.confirmed===1?'booking':'bookings')+(data.member_confirmed?' · '+data.member_confirmed+' through your studio membership':'');
  if(!data.bookings.length)list.append(make('p','No recording requests linked to this account yet.'));
  for(const b of data.bookings){
   const row=make('div'),content=make('div');row.className='action-card';
   content.append(make('strong',fmt.formatRange(new Date(b.start),new Date(b.end))+' CT'));
   const status={paid:'Confirmed · deposit paid',ready:'Deposit due',closing:'Studio reviewing hold',requested:'Awaiting studio confirmation',expired:'Expired',declined:'Closed'}[b.status]||'Pending';
   content.append(make('small',b.hours+' hours · '+money.format(b.deposit/100)+' deposit · '+status));
   const a=make('a',b.status==='paid'?'Check Booking Status':b.status==='ready'?'Pay Deposit':'View Request');
   a.className='btn secondary';a.href='/book?booking='+encodeURIComponent(b.id);
   row.append(content,a);list.append(row);
  }
  if(location.hash==='#studio-bookings')panel.scrollIntoView();
 }
}catch{panel.hidden=false;count.textContent='Studio bookings are temporarily unavailable. Reload to try again.';}
