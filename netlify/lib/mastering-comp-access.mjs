// Only trust the authenticated, confirmed Netlify Identity email.
const email=value=>typeof value==='string'?value.trim().toLowerCase():'';
export function hasComplimentaryMastering(settings,identity) {
 const current=email(identity?.email);
 const additional=String(settings.complimentaryEmails||'').split(',').map(email);
 return settings.mode==='live' && Boolean(current && identity?.id &&
   typeof identity.confirmedAt==='string' && Number.isFinite(Date.parse(identity.confirmedAt)) &&
   (current===email(settings.complimentaryEmail) || additional.includes(current)));
}
