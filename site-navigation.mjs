export function sectionTab(links,hash){
 return links.find(link=>link.getAttribute('href')==='/'+hash)||links.find(link=>link.getAttribute('href')==='/');
}

export function closeOtherMenus(groups, keep){
 for(const group of groups) if(group!==keep) group.open=false;
}

export async function addAccountMenu(nav,{request=fetch,create=tag=>document.createElement(tag),home=()=>window.location.replace('/')}={}){
 nav.querySelector('.site-auth-menu')?.remove();
 const options={credentials:'same-origin',cache:'no-store'};
 try{
  const response=await request('/api/portal-auth',options);
  if(!response.ok||!(await response.json())?.user?.id)return;
 }catch{return;}
 if(nav.querySelector('.site-auth-menu'))return;
 const form=create('form'),button=create('button'),feedback=create('span');
 form.className='site-auth-menu';
 button.type='submit';button.className='site-signout';button.textContent='Sign out';
 feedback.className='site-auth-note';feedback.setAttribute('role','status');
 form.append(button,feedback);
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(button.disabled)return;
  button.disabled=true;button.textContent='Signing out…';feedback.textContent='';
  try{
   const result=await request('/api/portal-auth',{...options,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'logout'})});
   if(!result.ok||!(await result.json())?.ok)throw new Error('Sign out failed');
   home();
  }catch{
   feedback.textContent='Could not sign out. Try again.';
   button.disabled=false;button.textContent='Sign out';
  }
 });
 nav.append(form);
}

function addMobileMenu(nav,groups){
 const header=nav.closest('.site-header');
 const book=header?.querySelector('.site-header-top .site-book');
 if(!book)return;
 const mobile=window.matchMedia('(max-width: 600px)');
 const toggle=document.createElement('button');
 toggle.type='button';toggle.className='site-menu-toggle';toggle.textContent='Menu';
 nav.id=nav.id||'site-main-nav';
 toggle.setAttribute('aria-controls',nav.id);
 toggle.setAttribute('aria-expanded','false');
 book.before(toggle);
 header.classList.add('site-menu-ready');
 const open=()=>nav.classList.contains('is-open');
 const setOpen=(show,restore=false)=>{
  if(restore)toggle.focus();
  nav.classList.toggle('is-open',show);
  toggle.setAttribute('aria-expanded',String(show));
  if(!show)closeOtherMenus(groups);
 };
 toggle.addEventListener('click',()=>setOpen(!open()));
 header.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!mobile.matches||!open())return;
  event.preventDefault();setOpen(false,true);
 });
 nav.addEventListener('click',event=>{
  if(mobile.matches&&open()&&event.target.closest('a'))setOpen(false,true);
 });
 document.addEventListener('click',event=>{
  if(mobile.matches&&open()&&!toggle.contains(event.target)&&!nav.contains(event.target))setOpen(false,nav.contains(document.activeElement));
 });
 document.addEventListener('focusin',event=>{
  if(mobile.matches&&open()&&!toggle.contains(event.target)&&!nav.contains(event.target)&&!book.contains(event.target))setOpen(false);
 });
 const reset=()=>setOpen(false);
 if(mobile.addEventListener)mobile.addEventListener('change',reset);
 else mobile.addListener(reset);
 window.addEventListener('pageshow',event=>{if(event.persisted)reset();});
}

if(typeof document!=='undefined'){
 for(const nav of document.querySelectorAll('.site-header .site-nav')){
  const groups=[...nav.querySelectorAll('.site-nav-group')];
  addMobileMenu(nav,groups);
  addAccountMenu(nav);
  window.addEventListener('pageshow',event=>{if(event.persisted)addAccountMenu(nav);});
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
