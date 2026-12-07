export function resolveMasteringRuntime(values={}) {
  const context = values.CONTEXT;
  const mode = context === 'production' ? 'live' : context === 'deploy-preview' ? 'test' : null;
  const suffix = mode?.toUpperCase();
  const fromMode = (name) => String(values[suffix ? 'MASTERING_'+suffix+'_'+name : ''] || '').trim();
  const enabled = Boolean(mode && values.MASTERING_LAB_ENABLED === 'true');
  const existingTestKey = mode === 'test' && values.MASTERING_USE_EXISTING_STRIPE_KEY === 'true' ? String(values.STRIPE_TEST_SECRET_KEY || '').trim() : '';
  const secretKey = fromMode('SECRET_KEY') || existingTestKey;
  const signingSecret = fromMode('SIGNING_SECRET');
  const memberPrice = fromMode('MEMBER_PRICE_ID');
  const creditPrice = fromMode('CREDIT_PRICE_ID');
  const portalConfiguration = fromMode('PORTAL_CONFIG_ID');
  const canReadStripe = Boolean(mode && new RegExp('^(sk|rk)_'+mode+'_').test(secretKey));
  const canVerifyStripe = canReadStripe && signingSecret.startsWith('whsec_');
  const paid = enabled && canVerifyStripe && values.MASTERING_BILLING_ENABLED === 'true';
  return {
    mode, enabled, secretKey, signingSecret, memberPrice, creditPrice, portalConfiguration,
    webhook_enabled: Boolean(canVerifyStripe && (memberPrice.startsWith('price_') || creditPrice.startsWith('price_'))),
    // Existing customer lifecycle continues when new sales are disabled.
    checkout_available: Boolean(paid && memberPrice.startsWith('price_') && portalConfiguration.startsWith('bpc_')),
    portal_available: Boolean(enabled && canReadStripe && portalConfiguration.startsWith('bpc_')),
    credit_checkout_available: Boolean(paid && creditPrice.startsWith('price_')),
  };
}
export function sandboxDatabaseMatches(connection, host) {
  if (!host) return false;
  try {
    const value = new URL(connection).hostname;
    const pool = host.replace(/^([^.]+)/, '$1-pooler');
    return value === host || value === pool;
  } catch { return false; }
}
export function masteringRuntimeConfig() {
  const values = {};
  for (const k of ['MASTERING_LAB_ENABLED','MASTERING_BILLING_ENABLED','MASTERING_USE_EXISTING_STRIPE_KEY','STRIPE_TEST_SECRET_KEY']) values[k] = Netlify.env.get(k);
  values.CONTEXT = Netlify.env.get('CONTEXT') || Netlify.env.get('PORTAL_CONTEXT');
  for (const mode of ['LIVE','TEST']) {
    for (const name of ['SECRET_KEY','SIGNING_SECRET','MEMBER_PRICE_ID','CREDIT_PRICE_ID','PORTAL_CONFIG_ID']) {
      const k='MASTERING_'+mode+'_'+name;
      values[k]=Netlify.env.get(k);
    }
  }
  if (values.CONTEXT === 'deploy-preview' && !sandboxDatabaseMatches(Netlify.env.get('DATABASE_URL'), Netlify.env.get('MASTERING_TEST_DB_HOST'))) {
    return resolveMasteringRuntime({});
  }
  return resolveMasteringRuntime(values);
}
