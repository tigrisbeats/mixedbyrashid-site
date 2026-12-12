const runtimeEnv=key=>globalThis.Netlify?.env?.get(key);
const production=get=>(get('CONTEXT')||get('PORTAL_CONTEXT'))==='production';
const netlifyId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function additionalLiveOwnerIds(get=runtimeEnv){
 if(!production(get))return [];
 return [...new Set(String(get('PORTAL_LIVE_ADDITIONAL_OWNER_IDS')||'').split(',').map(id=>id.trim()).filter(id=>netlifyId.test(id)))];
}

// The original owner still needs to match both existing allowlists.
// Additional production owners are pinned to exact Identity IDs, never emails or roles.
export function isWebsiteOwner(user,get=runtimeEnv){
 if(typeof user?.id!=='string'||!user.id||user.id.length>160||!production(get))return false;
 const mix=String(get('MIX_MASTER_LIVE_STAFF_OWNER_ID')||'').trim();
 const studio=String(get('STUDIO_MEMBER_LIVE_OWNER_IDS')||'').split(',').map(x=>x.trim()).filter(Boolean);
 return Boolean((mix&&mix===user.id&&studio.includes(user.id))||additionalLiveOwnerIds(get).includes(user.id));
}
