export function resolveMasteringRuntime(values={}) {
  const context = values.CONTEXT;
  const mode = context === 'production' ? 'live' : context === 'deploy-preview' ? 'test' : null;
  const suffix = mode?.toUpperCase();
  const fromMode = (name) => String(values[suffix ? 'MASTERING_'+suffix+'_'+name : ''] || '').trim();
  const freeProduction = mode === 'live' && values.MASTERING_FREE_LAUNCH_ENABLED === 'true';
  const enabled = Boolean(mode && (values.MASTERING_LAB_ENABLED === 'true' || freeProduction));
  const existingTestKey = mode === 'test' && values.MASTERING_USE_EXISTING_STRIPE_KEY === 'true' ? String(values.STRIPE_TEST_SECRET_KEY || '').trim() : '';
  const existingLiveKey = mode === 'live' && values.MASTERING_USE_EXISTING_LIVE_STRIPE_KEY === 'true' ? String(values.STRIPE_LIVE_SECRET_KEY || '').trim() : '';
  const secretKey = fromMode('SECRET_KEY') || existingTestKey || existingLiveKey;
  const signingSecret = fromMode('SIGNING_SECRET');
  const memberPrice = fromMode('MEMBER_PRICE_ID');
  const creditPrice = fromMode('CREDIT_PRICE_ID');
  const portalConfiguration = fromMode('PORTAL_CONFIG_ID');
  const canReadStripe = Boolean(mode && new RegExp('^(sk|rk)_'+mode+'_').test(secretKey));
  const canVerifyStripe = canReadStripe && signingSecret.startsWith('whsec_');
  const taxRequested = values.MASTERING_TAX_INCLUSIVE_ENABLED === 'true';
  const memberTaxCode = String(values.MASTERING_MEMBER_TAX_CODE || '').trim();
  const creditTaxCode = String(values.MASTERING_CREDIT_TAX_CODE || '').trim();
  const taxReady = values.MASTERING_TAX_REGISTRATION_CONFIRMED === 'true' && /^txcd_\d+$/.test(memberTaxCode) && /^txcd_\d+$/.test(creditTaxCode);
  const taxResolved = mode !== 'live' || values.MASTERING_LIVE_TAX_TREATMENT_RESOLVED === 'true';
  const billingEnabled = mode === 'live' ? values.MASTERING_PAID_LAUNCH_ENABLED === 'true' : values.MASTERING_BILLING_ENABLED === 'true';
  const paid = enabled && canVerifyStripe && taxResolved && billingEnabled && (!taxRequested || taxReady);
  return {
    mode, enabled, secretKey, signingSecret, memberPrice, creditPrice, portalConfiguration,
    complimentaryEmail: mode === 'live' ? fromMode('COMPLIMENTARY_EMAIL') : '',
    complimentaryEmails: mode === 'live' ? fromMode('ADDITIONAL_COMPLIMENTARY_EMAILS') : '',
    tax_enabled:taxRequested && taxReady, memberTaxCode, creditTaxCode,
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
  for (const k of ['MASTERING_LAB_ENABLED','MASTERING_BILLING_ENABLED','MASTERING_USE_EXISTING_STRIPE_KEY','STRIPE_TEST_SECRET_KEY','MASTERING_TAX_INCLUSIVE_ENABLED','MASTERING_TAX_REGISTRATION_CONFIRMED','MASTERING_MEMBER_TAX_CODE','MASTERING_CREDIT_TAX_CODE','MASTERING_LIVE_TAX_TREATMENT_RESOLVED','MASTERING_FREE_LAUNCH_ENABLED','MASTERING_PAID_LAUNCH_ENABLED','MASTERING_USE_EXISTING_LIVE_STRIPE_KEY','STRIPE_LIVE_SECRET_KEY']) values[k] = Netlify.env.get(k);
  values.CONTEXT = Netlify.env.get('CONTEXT') || Netlify.env.get('PORTAL_CONTEXT');
  for (const mode of ['LIVE','TEST']) {
    for (const name of ['SECRET_KEY','SIGNING_SECRET','MEMBER_PRICE_ID','CREDIT_PRICE_ID','PORTAL_CONFIG_ID']) {
      const k='MASTERING_'+mode+'_'+name;
      values[k]=Netlify.env.get(k);
    }
  }
  if (values.CONTEXT === 'production') {
    for (const key of ['MASTERING_LIVE_COMPLIMENTARY_EMAIL','MASTERING_LIVE_ADDITIONAL_COMPLIMENTARY_EMAILS']) values[key]=Netlify.env.get(key);
  }
  if (values.CONTEXT === 'deploy-preview' && !sandboxDatabaseMatches(Netlify.env.get('MASTERING_TEST_DATABASE_URL'), Netlify.env.get('MASTERING_TEST_DB_HOST'))) {
    return resolveMasteringRuntime({});
  }
  return resolveMasteringRuntime(values);
}
