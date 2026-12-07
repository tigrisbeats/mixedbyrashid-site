const target=document.getElementById('private-tools');
if(target)try{
 const response=await fetch('/api/owner-workspace?view=shortcut',{credentials:'same-origin',cache:'no-store'});
 if(response.ok){
  const data=await response.json();
  if(data.available&&data.path==='/owner/'){
   const a=document.createElement('a');
   a.className='btn secondary';
   a.href=data.path;
   a.textContent='Open owner dashboard';
   target.append(a);
  }
 }
}catch{}
