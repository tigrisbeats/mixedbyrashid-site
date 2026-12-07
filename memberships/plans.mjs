const status=document.getElementById('enrollment-status');
if(status)try{
 const response=await fetch('/api/mastering-public-status',{cache:'no-store'});
 if(response.ok&&(await response.json()).paid_enrollment_open===true){
  status.textContent='Mastering Lab paid access is open. Mix + Master and Studio enrollment aren’t open yet.';
 }
}catch{}
