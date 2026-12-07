const endpoint='/api/member-studio-billing';
const by=id=>document.getElementById(id);
export function studioBillingControls(status,data={}){
 const member=status===200&&data.membership_active===true;
 return {join:status===200&&data.sales_available===true&&!member,member,
  manage:status===200&&data.can_manage===true,signIn:status===401&&data.enrollment_open===true};
}
export function studioBillingRedirect(action,value){
 const u=new URL(value);
 if(u.protocol!=='https:'||u.username||u.password||u.port||
    u.hostname!==(action==='checkout'?'checkout.stripe.com':'billing.stripe.com'))throw new Error('The billing service returned an unexpected link.');
 return u.href;
}
async function request(body){
 const r=await fetch(endpoint,{credentials:'same-origin',cache:'no-store',
  ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 return {status:r.status,data:await r.json().catch(()=>({}))};
}
if(typeof document!=='undefined'&&by('studio-enrollment')){
 const status=by('studio-enrollment'), controls=by('studio-controls'), join=by('studio-join'),
  manage=by('studio-manage'), signin=by('studio-signin'), workspace=by('studio-workspace'), feedback=by('studio-feedback');
 const note=text=>{feedback.textContent=text||'';feedback.hidden=!text;};
 for(const [button,action] of [[join,'checkout'],[manage,'portal']])button.addEventListener('click',async()=>{
  button.disabled=true;note('');
  try{
   const r=await request({action});
   if(r.status!==200||!r.data.url)throw new Error(r.data.error||'Studio billing could not open right now.');
   location.assign(studioBillingRedirect(action,r.data.url));
  }catch(e){note(e.message||'Studio billing could not open right now.');}
  finally{button.disabled=false;}
 });
 const returnState=new URLSearchParams(location.search).get('studio_membership');
 try{
  const r=await request();
  const s=studioBillingControls(r.status,r.data);
  controls.hidden=!(s.join||s.manage||s.member||s.signIn);
  join.hidden=!s.join;manage.hidden=!s.manage;signin.hidden=!s.signIn;workspace.hidden=!(s.member||s.manage);
  status.textContent=s.member?'Studio membership active':s.join||s.signIn?'Enrollment open':'Enrollment not open';
  if(returnState==='success')note(s.member?'Payment verified. You can request studio time.':'Payment is being verified. Refresh in a moment before trying again.');
  if(returnState==='cancel')note('Checkout was canceled. You can return when you’re ready.');
 }catch{if(returnState==='success')note('Could not confirm membership yet. Refresh in a moment before trying again.');}
}
