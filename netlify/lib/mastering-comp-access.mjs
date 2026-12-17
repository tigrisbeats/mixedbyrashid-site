// Only trust the authenticated, confirmed Netlify Identity email.
const email=value=>typeof value==='string'?value.trim().toLowerCase():'';
export function hasComplimentaryMastering(settings,identity) {
 const target=email(settings.complimentaryEmail);
 return settings.mode==='live' && Boolean(target && identity?.id &&
   typeof identity.confirmedAt==='string' && Number.isFinite(Date.parse(identity.confirmedAt)) &&
   email(identity.email)===target);
}
