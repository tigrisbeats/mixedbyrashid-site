// Website owner identity is the intersection of the server-managed role
// already used for the Mix + Master queue and the Studio booking approver list.
export function isWebsiteOwner(user,get=k=>globalThis.Netlify?.env?.get(k)){
 if(typeof user?.id!=='string'||!user.id||user.id.length>160)return false;
 const context=get('CONTEXT')||get('PORTAL_CONTEXT');
 if(context!=='production')return false;
 const mix=String(get('MIX_MASTER_LIVE_STAFF_OWNER_ID')||'').trim();
 const studio=String(get('STUDIO_MEMBER_LIVE_OWNER_IDS')||'').split(',').map(x=>x.trim()).filter(Boolean);
 return Boolean(mix&&mix===user.id&&studio.includes(user.id));
}
