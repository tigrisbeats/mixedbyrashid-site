# Mastering Lab release gate

The customer plan is three free mastered exports per verified account, then either a $10 one-export credit or a $20/month membership with Quick Master exports included. Previewing and switching Original/Mastered uses no credits. Recording, mixing, and the $20/song personal service remain separate. Audio is processed and downloaded locally, not sent to billing or storage.

## Before production

- Validate one-time and monthly Stripe prices in a dedicated test environment first: USD, 1000 cents and 2000 cents respectively, monthly with interval count one for the membership. The product labels and checkout amounts must agree with the site.
- Keep Netlify's deploy-preview variables and webhook separate from production. Run the additive migration in the test database before enabling endpoints. Avoid sending credentials in chat, committing them, or including them in deploy logs.
- Through a verified test login, render a WAV and an MP3, compare at matched level, and export a 24-bit WAV. Replaying and remastering the preview must not reduce credit balance.
- Export three times on an unused account. Verify one unit is used per new authorization. Repeat the same request and submit concurrent requests at the allowance boundary; neither retries nor races should consume extra units or grant an extra free export.
- In Stripe test mode, buy one export; verify that the credit is not granted on the success-page redirect alone, then is granted after verified payment exactly once and consumed once. Test an unpaid Checkout, a second account, webhook retries, and refund behavior.
- In Stripe test mode, start the monthly membership. Verify access after verified payment, renewal, management via Customer Portal, cancellation timing, and loss of entitlement when the paid term ends. Check that members' exports do not burn remaining free or paid credits.
- Verify the existing booking, personal-mastering order and mixing order flows still load without changing their product prices, routing, or payment flags. Do not perform a live test charge.

## Cutover and rollback

Only enable Mastering Lab checkout on production after the test checklist passes. Scope new Stripe secrets and endpoint signing secrets to Netlify Functions; do not rotate or overwrite legacy checkout credentials as part of this release. Apply the additive database migration, verify readiness in the new deployment, and preserve the previous Netlify deploy ID. If anything fails, stop new Checkout sessions without removing working member access or cancellation; keep verified webhooks and the Customer Portal reachable for existing subscribers. Do not delete customers, credits, Stripe objects, or tables as rollback.

## Tax-inclusive Quick Master prices

No tax setting is enabled by default. Confirm which offers are taxable with the applicable authority and confirm the actual seller registration before enabling Stripe Tax. For each taxable offer, use an independently verified Stripe product tax code and an inclusive USD price so the advertised gross totals stay $10 and $20. For Quick Master’s separate Checkout integration, require `MASTERING_TAX_INCLUSIVE_ENABLED`, confirmed registration, both verified product codes, actual Stripe tax-inclusive prices, and a sandbox checkout with a Texas address that confirms receipt tax treatment and unchanged gross totals. Do not change Stripe account-wide defaults or legacy services. Do not label transactions exempt without verified eligibility.

Set `MASTERING_LIVE_TAX_TREATMENT_RESOLVED=true` only after the production treatment is verified and documented. The gate does not disable signed webhooks, existing entitlements, or cancellation.
