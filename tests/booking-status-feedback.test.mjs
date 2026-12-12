import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const html=await readFile(new URL('../booking.html',import.meta.url),'utf8');
const code=html.match(/async function checkBooking\(quiet=false\)\{[\s\S]*?\n  \}/)[0];
const fixture=()=>{
 const ctx={refresh:{textContent:'Check Booking Status'},statusRetry:{hidden:true},paymentNote:{},checkFeedback:{},access:'saved-booking',bookingId:null,bookingState:null,
  AbortController,setTimeout,clearTimeout,checkedTime:{format:()=>'1:47:10 AM'},showBooking(data){ctx.rendered=data.status;ctx.statusRetry.hidden=true;}};
 return {ctx,run:()=>vm.runInNewContext(code+';checkBooking()',ctx)};
};
test('tap shows activity immediately and confirms a pending response even when nothing changed',async()=>{
 const {ctx,run}=fixture();
 let resolve;
 ctx.send=()=>new Promise(r=>{resolve=r;});
 const pending=run();
 assert.equal(ctx.refresh.disabled,true);
 assert.match(ctx.checkFeedback.textContent,/Checking/);
 resolve({status:'requested'});
 await pending;
 assert.equal(ctx.refresh.disabled,false);
 assert.equal(ctx.rendered,'requested');
 assert.match(ctx.checkFeedback.textContent,/Still awaiting studio confirmation.+1:47:10 AM/);
});
test('tap reports failure without replacing the last confirmed status and allows retry',async()=>{
 const {ctx,run}=fixture();
 ctx.send=async()=>{throw Error('offline');};
 await run();
 assert.match(ctx.checkFeedback.textContent,/Could not refresh/);
 assert.equal(ctx.refresh.disabled,false);
 assert.equal(ctx.rendered,undefined);
 assert.equal(ctx.statusRetry.hidden,false);
 assert.equal(ctx.statusRetry.disabled,false);
 assert.match(ctx.paymentNote.textContent,/couldn’t load/);
 ctx.send=async()=>({status:'paid'});
 await run();
 assert.match(ctx.checkFeedback.textContent,/Deposit paid and booking confirmed/);
 assert.equal(ctx.rendered,'paid');
 assert.equal(ctx.statusRetry.hidden,true);
});

test('a missing booking does not offer a network retry',async()=>{
 const {ctx,run}=fixture();
 ctx.send=async()=>{throw Object.assign(new Error('missing'),{status:404});};
 await run();
 assert.equal(ctx.statusRetry.hidden,true);
 assert.match(ctx.checkFeedback.textContent,/My Studio Bookings/);
});
