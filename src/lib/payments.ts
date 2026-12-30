/**
 * Payment types shared by the server (src/lib/xendit.ts) and the in-app
 * payment page. Safe to import in client components: no keys here.
 */

/** Name shown at the top of the payment page. */
export const CHECKOUT_DISPLAY_NAME =
  process.env.NEXT_PUBLIC_CHECKOUT_DISPLAY_NAME || "AZR PRINT'S";

/** Ways a student can pay. QR Ph, GCash and Maya are Xendit payment requests; cards use Xendit's hosted card page. */
export type PayChannel = "qrph" | "gcash" | "maya" | "card";

export const PAY_CHANNELS: PayChannel[] = ["qrph", "gcash", "maya", "card"];

export function isPayChannel(value: unknown): value is PayChannel {
  return PAY_CHANNELS.includes(value as PayChannel);
}

/**
 * pending   QR code waiting to be scanned
 * action    the student must finish on a wallet or card page (redirectUrl)
 * succeeded paid
 * failed    declined or cancelled by the student
 * expired   timed out or closed
 */
export type PaymentStatus = "pending" | "action" | "succeeded" | "failed" | "expired";

export interface PaymentState {
  /** Xendit payment request id (pr-…) or invoice id (cards). */
  ref: string;
  channel: PayChannel;
  status: PaymentStatus;
  /** QR Ph content to draw as a QR code. */
  qrString: string | null;
  /** When the QR code or card page stops working (ISO time). */
  expiresAt: string | null;
  /** Wallet or card page to send the student to. */
  redirectUrl: string | null;
  /** Why the last attempt failed, in plain words. */
  failure: string | null;
}
