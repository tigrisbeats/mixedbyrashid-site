// All access writes for one account serialize on its row. Stripe objects are
// scoped by stable Identity user ID + Stripe customer mapping, not email.
const limit = 3;
export async function ensureAndLock(q, mode, userId) {
  await q`INSERT INTO quick_master_accounts (mode,user_id)
         VALUES (${mode},${userId}) ON CONFLICT DO NOTHING`;
  const [account] = await q`SELECT * FROM quick_master_accounts
         WHERE mode=${mode} AND user_id=${userId} FOR UPDATE`;
  return account;
}
export async function lockByCustomer(q, mode, customerId) {
  const [account] = await q`SELECT * FROM quick_master_accounts
         WHERE mode=${mode} AND stripe_customer_id=${customerId} FOR UPDATE`;
  return account;
}
export async function accessState(q, mode, userId, config) {
  const [r] = await q`SELECT
    COALESCE((SELECT member_until > now() FROM quick_master_accounts WHERE mode=${mode} AND user_id=${userId}), false) AS member_active,
    COALESCE((SELECT stripe_customer_id IS NOT NULL FROM quick_master_accounts WHERE mode=${mode} AND user_id=${userId}), false) AS has_customer,
    (SELECT count(*)::integer FROM quick_master_exports WHERE mode=${mode} AND user_id=${userId} AND grant_type='free') AS free_used,
    (SELECT count(*)::integer FROM quick_master_credits c WHERE c.mode=${mode} AND c.user_id=${userId} AND c.used_on IS NULL
      AND NOT EXISTS (SELECT 1 FROM quick_master_payment_holds h WHERE h.mode=c.mode AND h.stripe_payment_intent_id=c.stripe_payment_intent_id)) AS paid_remaining`;
  const free_remaining = Math.max(0, limit - r.free_used);
  return {
    free_remaining, paid_remaining:r.paid_remaining,
    member_active:r.member_active,
    complimentary:Boolean(config.complimentary),
    can_master:r.member_active || config.complimentary===true || free_remaining > 0 || r.paid_remaining > 0,
    can_manage:r.has_customer && config.portal_available,
    checkout_available:config.checkout_available,
    credit_checkout_available:config.credit_checkout_available,
    tax_included:Boolean(config.tax_enabled),
  };
}
export async function consumeExport(db, mode, userId, requestId, config) {
  return db.begin(async q => {
    await ensureAndLock(q, mode, userId);
    const [prior] = await q`SELECT request_id FROM quick_master_exports
      WHERE mode=${mode} AND user_id=${userId} AND request_id=${requestId}`;
    const state = await accessState(q, mode, userId, config);
    if (prior) return {...state, allowed:true};
    if (state.member_active || state.complimentary) {
      await q`INSERT INTO quick_master_exports (mode,user_id,request_id,grant_type) VALUES (${mode},${userId},${requestId},'member')`;
      return {...state, allowed:true};
    }
    if (!state.can_master) return {...state, allowed:false};
    if (state.free_remaining) {
      await q`INSERT INTO quick_master_exports (mode,user_id,request_id,grant_type) VALUES (${mode},${userId},${requestId},'free')`;
      return {...state, free_remaining:state.free_remaining - 1, can_master:state.free_remaining > 1 || state.paid_remaining > 0, allowed:true};
    }
    const [spent] = await q`UPDATE quick_master_credits SET used_on=now()
      WHERE mode=${mode} AND stripe_session_id=(
        SELECT c.stripe_session_id FROM quick_master_credits c WHERE c.mode=${mode} AND c.user_id=${userId} AND c.used_on IS NULL
          AND NOT EXISTS (SELECT 1 FROM quick_master_payment_holds h WHERE h.mode=c.mode AND h.stripe_payment_intent_id=c.stripe_payment_intent_id)
        ORDER BY c.created_at,c.stripe_session_id LIMIT 1
      ) RETURNING stripe_session_id`;
    if (!spent) throw new Error('Available credit changed unexpectedly');
    await q`INSERT INTO quick_master_exports (mode,user_id,request_id,grant_type) VALUES (${mode},${userId},${requestId},'paid')`;
    return {...state, paid_remaining:state.paid_remaining - 1, can_master:state.paid_remaining > 1, allowed:true};
  });
}
export async function claimEvent(q, mode, id) {
  const [row] = await q`INSERT INTO quick_master_events (mode,event_id) VALUES (${mode},${id})
    ON CONFLICT DO NOTHING RETURNING event_id`;
  return Boolean(row);
}
