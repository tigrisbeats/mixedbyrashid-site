import { createStripeWebhookHandler } from '../lib/stripe-webhooks.mjs';

import { handleStripeCheckoutEvent } from '../lib/stripe-orders.mjs';
import { syncRetailStudioInvoice } from '../lib/retail-studio-invoices.mjs';

import {retailStudioPurpose,syncRetailStudioCheckout} from '../lib/retail-studio-checkout.mjs';

export default createStripeWebhookHandler('live',{
 processEvent:(event,mode)=>['invoice.payment_succeeded','invoice.voided'].includes(event.type)
  ?syncRetailStudioInvoice(event,mode):event.data?.object?.metadata?.purpose===retailStudioPurpose
   ?syncRetailStudioCheckout(event,mode):handleStripeCheckoutEvent(event,mode)
});

export const config = { path: '/api/stripe-webhook' };
