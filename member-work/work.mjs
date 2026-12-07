const get=id=>document.getElementById(id);
const status=get('work-status'), queue=get('work-projects'), staff='/api/member-song-staff',delivery='/api/member-song-delivery';
const announce=x=>{status.textContent=x||''};
const keys=new Map();
let view='active',nextOffset=null,loadId=0;
const memo=k=>{if(!keys.has(k))keys.set(k,crypto.randomUUID());return keys.get(k)};
async function api(url,b){
 const res=await fetch(url,b?{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}:{credentials:'same-origin',cache:'no-store'});
 let reply;try{reply=await res.json();}catch{reply={};}
 if(!res.ok)throw Object.assign(new Error(reply.error||'That step couldn’t be completed.'),{status:res.status});
 return reply;
}
function signedR2(url){
 const u=new URL(url);
 if(u.protocol!=='https:'||u.username||u.password||u.port||!/^[a-f\d]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname))throw new Error('Unexpected private storage link.');
 return u;
}
function action(label,run){
 const b=document.createElement('button');b.type='button';b.className='cta';b.textContent=label;
 b.addEventListener('click',async()=>{b.disabled=true;try{announce('');await run();}catch(e){announce(e.message);}finally{b.disabled=false;}});
 return b;
}
async function source(id,file){
 const cap=await api(staff,{action:'source_download',project_id:id,file_id:file.id});
 const etag=cap.headers?.['if-match'];
 if(!/^"[a-f\d]{32}"$/i.test(etag||''))throw new Error('The source couldn’t be verified.');
 const r=await fetch(signedR2(cap.url),{headers:{'if-match':etag},credentials:'omit',redirect:'error'});
 if(!r.ok)throw new Error('The download expired. Try again.');
 const local=URL.createObjectURL(await r.blob()),a=document.createElement('a');
 a.href=local;a.download=file.name;a.hidden=true;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(local),60000);
}
function card(p){
 const li=document.createElement('li'),title=document.createElement('h2');
 title.textContent=p.title;li.append(title);
 const caption=document.createElement('p');caption.textContent=p.on_hold?'On payment hold':`Mix: ${p.mix_state} · Master: ${p.master_state}`;
 li.append(caption);
 if(p.on_hold)return li;
 for(const f of p.sources||[])li.append(action('Download '+f.name,()=>source(p.id,f)));
 if(p.state==='complete')return li;
 const start=p.mix_state==='queued'?'start_mix':p.mix_state==='approved'&&['queued','blocked'].includes(p.master_state)?'start_master':null;
 if(start)li.append(action(start==='start_mix'?'Start mixing':'Start mastering',async()=>{
  const k=p.id+start;await api(staff,{action:start,project_id:p.id,request_id:memo(k)});await refresh();announce('Stage started.');
 }));
 const stage=p.mix_state==='in_progress'?'mixing':p.master_state==='in_progress'?'mastering':null;
 if(stage){
  const row=document.createElement('div');row.className='draft-actions';
  const inFile=document.createElement('input');inFile.type='file';inFile.accept='.wav,.wave,.aif,.aiff,.flac,.mp3,.m4a';inFile.setAttribute('aria-label','Completed '+stage+' file');
  const up=action(stage==='mixing'?'Upload and send mix':'Upload and send master',async()=>{
   const file=inFile.files[0];if(!file)throw new Error('Choose the completed audio file first.');
   if(!window.confirm('Send this file to the member’s private project?'))return;
   const k=JSON.stringify([p.id,stage,file.name,file.size,file.lastModified]);
   const r=await api(delivery,{action:'reserve',project_id:p.id,stage,name:file.name,size:file.size,request_id:memo(k)});
   if(!r.published){
    const put=await fetch(signedR2(r.url),{method:'PUT',headers:{'content-type':'application/octet-stream','if-none-match':'*'},body:file,credentials:'omit',redirect:'error'});
    if(!put.ok&&put.status!==412)throw new Error('The file did not finish uploading. Retry the same file.');
    await api(delivery,{action:'publish',project_id:p.id,file_id:r.file_id});
   }
   keys.delete(k);await refresh();announce('File sent to the member’s private project.');
  });
  row.append(inFile,up);li.append(row);
 }
 return li;
}
async function refresh({append=false}={}){
 const current=++loadId,more=get('work-more');more.disabled=true;
 try{
  const offset=append?nextOffset:0;
  if(offset===null)return;
  if(!append){queue.replaceChildren();more.hidden=true;}
  const r=await api(staff+'?'+new URLSearchParams({view,offset:String(offset)}));
  if(current!==loadId)return;
  const cards=(r.projects||[]).map(card);
  if(append)queue.append(...cards);else queue.replaceChildren(...cards);
  nextOffset=Number.isSafeInteger(r.next_offset)&&r.next_offset>offset?r.next_offset:null;
  get('work-filters').hidden=false;more.hidden=nextOffset===null;
  if(!queue.children.length)announce(view==='history'?'No completed songs yet.':'No member projects are in the queue.');else announce('');
 }catch(e){if(current!==loadId)return;if(e.status===401)get('work-login').hidden=false;announce(e.status===403?'This page isn’t available for this account.':e.message);}
 finally{if(current===loadId)more.disabled=false;}
}
function select(v){
 if(view===v)return;
 view=v;nextOffset=null;
 get('work-active').setAttribute('aria-pressed',String(v==='active'));
 get('work-history').setAttribute('aria-pressed',String(v==='history'));
 refresh();
}
get('work-active').addEventListener('click',()=>select('active'));
get('work-history').addEventListener('click',()=>select('history'));
get('work-more').addEventListener('click',()=>refresh({append:true}));
refresh();
