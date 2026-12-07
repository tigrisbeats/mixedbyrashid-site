const by=id=>document.getElementById(id);
const billing='/api/member-song-billing',intake='/api/member-song-intake',delivery='/api/member-song-delivery';
const area=by('mix-workspace'),feedback=by('mix-feedback'),cache=new Map();
const message=s=>{feedback.textContent=s||'';};
const onlyTrusted=(raw,check)=>{
 const u=new URL(raw);
 if(u.protocol!=='https:'||u.username||u.password||u.port||!check(u))throw new Error('The service returned an unexpected link.');
 return u;
};
async function request(path,body){
 const opts={credentials:'same-origin',cache:'no-store'};
 if(body){opts.method='POST';opts.headers={'Content-Type':'application/json'};opts.body=JSON.stringify(body);}
 const res=await fetch(path,opts);
 let data={};
 try{data=await res.json();}catch{}
 if(!res.ok)throw Object.assign(new Error(data.error||'That step couldn’t be completed. Try again.'),{status:res.status,enrollmentOpen:data.enrollment_open===true});
 return data;
}
function button(label,run){
 const b=document.createElement('button');
 b.className='cta';b.type='button';b.textContent=label;
 b.addEventListener('click',()=>busy(b,run));
 return b;
}
async function busy(b,run){
 b.disabled=true;
 try{message('');await run();}catch(e){message(e.message||'Try again.');}finally{b.disabled=false;}
}
async function billingAction(action){
 const {url}=await request(billing,{action});
 const u=onlyTrusted(url,u=>['checkout.stripe.com','billing.stripe.com'].includes(u.hostname));
 location.assign(u.href);
}
function draftEl(draft,provider){
 const li=document.createElement('li'),label=document.createElement('strong');
 label.textContent=draft.title;li.append(label);
 if(draft.state!=='draft')return li;
 const actions=document.createElement('div');actions.className='draft-actions';li.append(actions);
 if(provider==='r2'){
  const files=document.createElement('input');files.type='file';files.multiple=true;
  files.accept='.wav,.wave,.aif,.aiff,.flac,.mp3,.m4a';
  files.setAttribute('aria-label','Source audio for '+draft.title);
  actions.append(files,button('Upload audio',async()=>{
   if(!files.files.length)throw new Error('Choose at least one audio file.');
   for(const [i,f] of Array.from(files.files).entries()){
    message('Uploading '+(i+1)+' of '+files.files.length+' for '+draft.title+'…');
    const key=JSON.stringify([draft.id,f.name,f.size,f.lastModified,i]);
    const id=cache.get(key)||crypto.randomUUID();
    cache.set(key,id);
    const data=await request(intake,{action:'reserve_r2_upload',song_id:draft.id,request_id:id,name:f.name,size:f.size});
    const u=onlyTrusted(data.upload_url,u=>/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname));
    const result=await fetch(u,{method:'PUT',headers:{'content-type':'application/octet-stream','if-none-match':'*'},body:f,credentials:'omit',redirect:'error'});
    if(!result.ok&&result.status!==412)throw new Error('One of the uploads didn’t finish. Select the same files to retry.');
   }
   message('Upload finished. Submit the song when you’re ready.');
  }));
 }else{
  actions.append(button('Get private upload link',async()=>{
   const {upload_url}=await request(intake,{action:'open_upload',song_id:draft.id});
   const url=onlyTrusted(upload_url,u=>['www.dropbox.com','dropbox.com'].includes(u.hostname)&&u.pathname.startsWith('/request/'));
   const a=document.createElement('a');a.className='cta';a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='Open private upload';actions.append(a);a.focus();
  }));
 }
 actions.append(button('Submit song',async()=>{
  const k='redeem:'+draft.id,id=cache.get(k)||crypto.randomUUID();
  cache.set(k,id);
  await request(intake,{action:'redeem',song_id:draft.id,request_id:id});
  await refresh();message('Song submitted for mixing and mastering.');
 }));
 actions.append(button('Discard draft',async()=>{
  if(!window.confirm('Discard this unsubmitted draft? It will not use a song pair.'))return;
  await request(intake,{action:'discard',song_id:draft.id});
  await refresh();message('Draft discarded.');
 }));
 return li;
}
async function receiveMixFile(project,record){
 const result=await request(delivery,{action:'download',project_id:project.id,file_id:record.id});
 const u=onlyTrusted(result.url,u=>/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname));
 const etag=result.headers?.['if-match'];
 if(typeof etag!=='string'||!/^"[a-f0-9]{32}"$/i.test(etag))throw new Error('The private download couldn’t be verified.');
 const file=await fetch(u,{headers:{'if-match':etag},credentials:'omit',redirect:'error'});
 if(!file.ok)throw new Error('The private download expired. Try again.');
 const blob=await file.blob();
 const local=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=local;a.download=record.name;a.hidden=true;document.body.append(a);a.click();a.remove();
 window.setTimeout(()=>URL.revokeObjectURL(local),60000);
}
async function displayDeliveries(project,list){
 const {files}=await request(delivery,{action:'files',project_id:project.id});
 list.replaceChildren();
 for(const file of files){
  const row=document.createElement('div');row.className='draft-actions';
  const label=document.createElement('span');label.textContent=file.name;row.append(label);
  row.append(button('Download '+(file.stage==='mixing'?'mix':'master'),()=>receiveMixFile(project,file)));
  if(file.stage==='mixing'&&file.state==='published')row.append(button('Approve this mix',async()=>{
   if(!window.confirm('Approve this mix so Rashid can start mastering?'))return;
   await request(delivery,{action:'approve_mix',project_id:project.id,file_id:file.id});
   await displayDeliveries(project,list);message('Mix approved. It’s ready for mastering.');
  }));
  list.append(row);
 }
 if(!files.length)list.textContent='No files have been delivered yet.';
}
async function refresh(){
 let b;
 try{b=await request(billing);}catch(e){
  if(e.status===401&&(e.enrollmentOpen||new URLSearchParams(location.search).get('mixmaster')==='success')){
   by('mix-controls').hidden=false;by('mix-signin').hidden=false;
   if(e.enrollmentOpen)by('mix-enrollment').textContent='Enrollment is open';
   if(new URLSearchParams(location.search).get('mixmaster')==='success')message('Sign in to check your Mix + Master status.');
  }
  return;
 }
 by('mix-controls').hidden=!(b.sales_available||b.can_manage);
 by('mix-join').hidden=!b.sales_available||b.membership_active;
 by('mix-manage').hidden=!b.can_manage;
 const status=by('mix-enrollment');
 if(b.membership_active){
  status.textContent='Your Mix + Master membership is active';
 }else if(b.sales_available){
  status.textContent='Enrollment is open';
 }
 let result;
 try{result=await request(intake);}catch(e){if(b.membership_active)message('Mix + Master projects are temporarily unavailable.');return;}
 if(!result.allowance&&!(result.projects?.length))return;
 area.hidden=false;
 by('mix-draft-form').hidden=!result.allowance?.remaining;
 by('mix-allowance').textContent=result.allowance?`${result.allowance.remaining} of 10 song pairs available this billing cycle.`:'No active song allowance.';
 const drafts=result.allowance?(result.drafts||[]).filter(d=>d.state==='draft'):[];
 const titles=new Map((result.drafts||[]).map(d=>[d.id,d.title]));
 by('mix-drafts').replaceChildren(...drafts.map(d=>draftEl(d,result.provider)));
 by('mix-projects').replaceChildren(...(result.projects||[]).map(p=>{
  const li=document.createElement('li');
  li.textContent=`${titles.get(p.song_id)||'Submitted song'} · Mix: ${p.mix_state||'pending'} · Master: ${p.master_state||'pending'}`;
  if(['in_progress','complete'].includes(p.state)){
   const files=document.createElement('div');
   li.append(button('Review delivered files',()=>displayDeliveries(p,files)),files);
  }
  return li;
 }));
}
if(area){
 by('mix-join').addEventListener('click',e=>busy(e.currentTarget,()=>billingAction('checkout')));
 by('mix-manage').addEventListener('click',e=>busy(e.currentTarget,()=>billingAction('portal')));
 by('mix-draft-form').addEventListener('submit',e=>{
  e.preventDefault();
  const form=e.currentTarget,b=form.querySelector('button'),input=by('mix-song-title');
  const name=input.value,k='draft:'+name,id=cache.get(k)||crypto.randomUUID();
  cache.set(k,id);
  busy(b,async()=>{
   await request(intake,{action:'create_draft',request_id:id,title:name});
   cache.delete(k);form.reset();await refresh();message('Draft created. Add your source files.');
  });
 });
 refresh();
}
