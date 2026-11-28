/**
 * Flutterwave automatic payment for the blue tick: PLACEHOLDER, not active yet.
 *
 * Today verification is paid manually (Orange Money screenshot + transaction ID, approved by an admin).
 * That flow does not depend on this file. When Flutterwave is ready:
 *
 *  1. Render env: FLUTTERWAVE_SECRET_KEY, FLUTTERWAVE_WEBHOOK_HASH (Dashboard → Settings → Webhooks →
 *     "Secret hash"), optional FLUTTERWAVE_CURRENCY (default SLE).
 *  2. Webhook URL in Flutterwave: https://<render-app>/api/payments/flutterwave/webhook
 *  3. Fill in the TODOs below: createCheckout() calls POST https://api.flutterwave.com/v3/payments
 *     with payment_options "mobilemoneysl,card" (Orange Money Sierra Leone + Mastercard/Visa), and the
 *     webhook verifies the transaction (GET /v3/transactions/:id/verify) before approving.
 *
 * Until FLUTTERWAVE_SECRET_KEY is set, the routes answer 501 and the app shows only the manual flow.
 */

const env = (name: string) => (process.env[name] || '').trim();

export const flutterwaveEnabled = () => Boolean(env('FLUTTERWAVE_SECRET_KEY'));

export interface CheckoutRequest { userId: string; email?: string; name: string; amount: number; redirectUrl: string }

/** Returns the Flutterwave hosted-checkout link. */
export async function createCheckout(request: CheckoutRequest): Promise<{ link: string; txRef: string }> {
  if (!flutterwaveEnabled()) throw new Error('Flutterwave is not configured yet.');
  const txRef = `echat_verify_${request.userId}_${Date.now()}`;
  // TODO(flutterwave): POST https://api.flutterwave.com/v3/payments
  //   headers: Authorization: Bearer FLUTTERWAVE_SECRET_KEY
  //   body: { tx_ref: txRef, amount: request.amount, currency: env('FLUTTERWAVE_CURRENCY') || 'SLE',
  //           redirect_url: request.redirectUrl, payment_options: 'mobilemoneysl,card',
  //           customer: { email: request.email, name: request.name }, meta: { userId: request.userId } }
  //   return { link: data.data.link, txRef }
  void txRef;
  throw new Error('Flutterwave checkout is not implemented yet.');
}

/** True when the webhook really comes from Flutterwave (the "verif-hash" header equals our secret hash). */
export function isFlutterwaveWebhook(headerHash: string | undefined): boolean {
  const expected = env('FLUTTERWAVE_WEBHOOK_HASH');
  return Boolean(expected) && headerHash === expected;
}

/**
 * Called by the webhook for a successful payment. TODO(flutterwave): verify the transaction with
 * GET /v3/transactions/:id/verify (status "successful", amount and currency match), then return the
 * userId from meta so the server can approve the blue tick exactly like a manual approval.
 */
export async function verifyFlutterwavePayment(_payload: unknown): Promise<{ userId: string; transactionId: string; amount: number } | null> {
  return null;
}
