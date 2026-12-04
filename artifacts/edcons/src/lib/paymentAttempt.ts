export type PaymentAttempt = { payload: string; key: string };

/** A response-loss retry of one form command reuses its idempotency key.
 * Editing the command or deliberately starting a new form creates a new key.
 */
export function paymentAttempt(
  previous: PaymentAttempt | null,
  payload: string,
  createKey: () => string = () => crypto.randomUUID(),
): PaymentAttempt {
  return previous?.payload === payload ? previous : { payload, key: createKey() };
}
