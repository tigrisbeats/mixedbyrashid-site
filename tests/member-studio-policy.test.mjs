import test from 'node:test';
import assert from 'node:assert/strict';
import {memberStudioRequest} from '../netlify/lib/member-studio-policy.mjs';
const day=(d,h,m='00')=>'2026-12-'+d+'T'+h+':'+m+':00-06:00';
const request=(start,end,more={})=>memberStudioRequest({start,end,now:day('06','09'),paidUntil:day('30','12'),...more});
const occupied=(d,status='confirmed')=>({start:day(d,'09'),end:day(d,'11'),status});
test('studio membership uses Dallas civil days and Monday-based quotas',()=>{
 assert.deepEqual(request(day('07','09'),day('07','13')),{ok:true,minutes:240,serviceDate:'2026-12-07',weekStart:'2026-12-07',occupiedDays:1,remainingMinutesForDay:0});
 assert.equal(request(day('10','09'),day('10','13'),{memberBookings:['07','08','09'].map(d=>occupied(d))}).code,'weekly_day_cap');
 assert.equal(request(day('14','09'),day('14','13'),{memberBookings:['07','08','09'].map(d=>occupied(d))}).ok,true);
});
test('same-day requests share the four-hour cap and cancelled requests do not fill a day',()=>{
 assert.equal(request(day('07','15'),day('07','18'),{memberBookings:[occupied('07')]}).code,'daily_cap');
 assert.equal(request(day('07','15'),day('07','17'),{memberBookings:[occupied('07')]}).remainingMinutesForDay,0);
 assert.equal(request(day('10','09'),day('10','13'),{memberBookings:[occupied('07'),occupied('08'),occupied('09','canceled')]}).ok,true);
});
test('preserves notice, time buffer, paid term, and rejects ambiguous timestamps',()=>{
 assert.equal(request(day('07','11','29'),day('07','13','29'),{studioBookings:[occupied('07')]}).code,'studio_conflict');
 assert.equal(request(day('07','11','30'),day('07','13','30'),{studioBookings:[occupied('07')]}).ok,true);
 assert.equal(request(day('06','20'),day('06','22')).code,'minimum_notice');
 assert.equal(request(day('07','08','59'),day('07','10','59')).code,'minimum_notice');
 assert.equal(request(day('07','09'),day('07','11')).ok,true);
 assert.equal(request(day('30','11'),day('30','13')).code,'outside_paid_term');
 assert.equal(request('2026-12-07T09:00:00',day('07','13')).code,'invalid_time');
 assert.equal(request('2026-02-31T09:00:00-06:00',day('07','13')).code,'invalid_time');
 assert.equal(request(day('07','24'),day('08','04')).code,'invalid_time');
});

import {studioSongEntitlement} from '../netlify/lib/member-studio-policy.mjs';
test('only engineer-verified songs on completed, covered sessions get the pair',()=>{
 const base={userId:'client',songId:'song-a',session:{id:'s1',userId:'client',status:'completed',source:'studio_membership'},roster:[{sessionId:'s1',songId:'song-a',recordedDuringSession:true,verifiedBy:'engineer'}]};
 assert.deepEqual(studioSongEntitlement(base),{ok:true,songId:'song-a',includes:['mix','master']});
 assert.equal(studioSongEntitlement({...base,songId:'outside'}).code,'song_not_verified');
 assert.equal(studioSongEntitlement({...base,session:{...base.session,status:'requested'}}).code,'no_covered_session');
 assert.equal(studioSongEntitlement({...base,alreadyRedeemed:true}).code,'no_song_entitlement');
});
