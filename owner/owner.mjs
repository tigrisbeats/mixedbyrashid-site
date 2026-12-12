const by=id=>document.getElementById(id);
const meta={
 members:{path:'/member-work/',title:'Mix + Master',copy:'Open submitted songs, download stems, and send each mix and master.',action:'Open member uploads'},
 studio:{path:'/studio-membership/?view=owner',title:'Studio bookings and songs',copy:'Review requests, verify the calendar, and deliver songs recorded in covered sessions.',action:'Review Studio workspace'},
 direct:{path:'/admin',title:'Direct orders and uploads',copy:'See standalone orders, source files, references, reviews, and deliveries.',action:'Open direct orders'},
};
const el=(name,text,cls)=>{const node=document.createElement(name);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
const count=(n,singular,plural)=>Number.isSafeInteger(n)&&n>=0?n+' '+(n===1?singular:plural):null;
function metric(key,v){
 if(key==='members')return count(v?.open_member_projects,'active song','active songs');
 if(key==='studio'){
  const cells=[count(v?.pending_studio_requests,'request to review','requests to review'),count(v?.upcoming_studio_sessions,'upcoming booking','upcoming bookings')].filter(Boolean);
  return cells.join(' · ');
 }
 return null;
}
function showOwnerAlerts(rows){
 const list=by('owner-alerts'),status=by('owner-alerts-status');
 if(!Array.isArray(rows)){status.textContent='Site activity is temporarily unavailable.';return;}
 if(!rows.length){status.textContent='No new requests, payments, or sign-ups yet.';return;}
 const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'});
 const allowed=new Set(['/owner/','/owner/recording/','/admin','/member-work/','/studio-membership/?view=owner']);
 const items=rows.flatMap(row=>{
  if(!allowed.has(row?.path)||typeof row.title!=='string'||!Number.isFinite(Date.parse(row.at)))return [];
  const li=el('li'),title=el('a',row.title),stamp=el('time',date.format(new Date(row.at))+' CT');
  title.href=row.path;
  stamp.dateTime=row.at;
  li.append(title,stamp);
  if(row.detail)li.append(el('small',row.detail));
  return [li];
 });
 list.replaceChildren(...items);list.hidden=!items.length;status.hidden=Boolean(items.length);
 if(!items.length)status.textContent='No new site activity yet.';
}
function showExportCounts(values){
 const keys=['recent','total','free','paid','member'];
 const available=keys.every(key=>Number.isSafeInteger(values?.[key])&&values[key]>=0);
 by('export-count-status').hidden=available;
 by('export-counts').hidden=!available;
 if(!available){by('export-count-status').textContent='Export counts are temporarily unavailable.';return;}
 for(const key of keys)by('export-'+key).textContent=values[key].toLocaleString();
}
try{
 const result=await fetch('/api/owner-workspace',{credentials:'same-origin',cache:'no-store'});
 if(result.status===401){location.replace('/login?next=%2Fowner%2F');}
 else if(result.status===404){by('workspace-status').textContent='This page isn’t available for this account.';}
 else if(!result.ok){by('workspace-status').textContent='Could not check your access. Please refresh and try again.';}
 else{
  const data=await result.json(), cards=[];
  for(const v of data.workspaces||[]){
   const m=meta[v.key];if(!m||v.path!==m.path)continue;
   const block=el('article','', 'owner-card'), a=el('a',m.action,'btn secondary');a.href=m.path;
   block.append(el('h2',m.title),el('p',m.copy));const metricText=metric(v.key,data.overview);if(metricText)block.append(el('p',metricText,'metric'));
   block.append(a);cards.push(block);
  }
  if(cards.length!==3)throw Error('Incomplete owner workspace.');
 const retail=el('article','','owner-card');
  const retailLink=el('a','Open recording requests','btn secondary');retailLink.href='/owner/recording/';
  retail.append(el('h2','Recording session requests'),el('p','Confirm dates and release the 50% deposit link for non-member sessions.'),retailLink);cards.push(retail);
  showExportCounts(data.quick_master_exports);showOwnerAlerts(data.notifications);
  by('owner-cards').replaceChildren(...cards);by('workspace-status').hidden=true;by('owner-view').hidden=false;
 }
}catch{by('workspace-status').textContent='Could not check your access. Please refresh and try again.';}
