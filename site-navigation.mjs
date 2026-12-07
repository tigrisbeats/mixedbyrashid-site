export function sectionTab(links,hash){
 return links.find(link=>link.getAttribute('href')==='/'+hash)||links.find(link=>link.getAttribute('href')==='/');
}

if(typeof document!=='undefined'){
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
