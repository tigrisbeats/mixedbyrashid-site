export function sectionTab(links,hash){
 return links.find(link=>link.getAttribute('href')==='/'+hash)||links.find(link=>link.getAttribute('href')==='/');
}

export function closeOtherMenus(groups, keep){
 for(const group of groups) if(group!==keep) group.open=false;
}

if(typeof document!=='undefined'){
 for(const nav of document.querySelectorAll('.site-header .site-nav')){
  const groups=[...nav.querySelectorAll('.site-nav-group')];
  for(const group of groups){
   group.querySelector('summary').addEventListener('click',()=>closeOtherMenus(groups,group));
   group.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!group.open)return;
    event.preventDefault();event.stopPropagation();group.open=false;group.querySelector('summary').focus();
   });
  }
  nav.addEventListener('click',event=>{
   if(event.target.closest('.site-nav-dropdown a'))closeOtherMenus(groups);
  });
  document.addEventListener('click',event=>{
   if(!nav.contains(event.target))closeOtherMenus(groups);
  });
  document.addEventListener('focusin',event=>{
   if(!nav.contains(event.target))closeOtherMenus(groups);
  });
 }
 const header=document.querySelector('.site-home .site-header');
 if(header){
  const links=[...header.querySelectorAll('.site-nav a')];
  const updateCurrent=()=>{
   const current=sectionTab(links,window.location.hash);
   for(const link of links){
    if(link===current)link.setAttribute('aria-current',link.getAttribute('href')==='/'?'page':'location');
    else link.removeAttribute('aria-current');
   }
  };
  const updateOffset=()=>document.documentElement.style.setProperty('--site-anchor-offset',(header.offsetHeight+14)+'px');
  updateOffset();updateCurrent();
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(updateOffset).observe(header);
  else window.addEventListener('resize',updateOffset,{passive:true});
  window.addEventListener('hashchange',updateCurrent);
  window.addEventListener('pageshow',updateCurrent);
 }
}
