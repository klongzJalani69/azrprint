import crypto from "crypto";
import type { PayChannel, PaymentState, PaymentStatus } from "@/lib/payments";

/**
 * Xendit, server side only (uses the secret key).
 * - QR Ph, GCash, Maya: Payment Requests API (POST /payment_requests)
 * - Cards: Invoices API with CREDIT_CARD only, so card details are typed on
 *   Xendit's PCI-compliant page and never touch this app.
 */
const XENDIT_API = "https://api.xendit.co";

function secretKey(): string {
  const key = process.env.XENDIT_SECRET_KEY;
  if (!key) throw new Error("Payments aren't set up yet: XENDIT_SECRET_KEY is missing.");
  return key;
}

/** Development keys only move test money; the pay page then offers "simulate payment". */
export function isXenditTestMode(): boolean {
  return (process.env.XENDIT_SECRET_KEY || "").startsWith("xnd_development_");
}

function authHeader(): string {
  return "Basic " + Buffer.from(secretKey() + ":").toString("base64");
}

async function xendit<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; json: T }> {
  const res = await fetch(`${XENDIT_API}${path}`, {
    method: init.method || (init.body ? "POST" : "GET"),
    headers: {
      Authorization: authHeader(),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, json };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function errorMessage(json: any, fallback: string): string {
  return json?.message || json?.error_code || fallback;
}

const EWALLET_CODE: Record<"gcash" | "maya", string> = { gcash: "GCASH", maya: "PAYMAYA" };

/** Payment requests (QR Ph / wallets) have a pr- id; invoices (cards) don't. */
function isPaymentRequest(ref: string) {
  return ref.startsWith("pr-");
}

// ---------------------------------------------------------------------------
// Parse Xendit responses into PaymentState
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fromPaymentRequest(pr: any): PaymentState {
  const pm = pr.payment_method || {};
  const qr = pm.qr_code?.channel_properties || null;
  const channel: PayChannel =
    pm.type === "QR_CODE"
      ? "qrph"
      : pm.ewallet?.channel_code === "PAYMAYA"
        ? "maya"
        : "gcash";

  // Prefer the web page; wallets also return deep links for their apps.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const actions: any[] = Array.isArray(pr.actions) ? pr.actions : [];
  const action =
    actions.find((a) => a.url && a.url_type === "WEB") ||
    actions.find((a) => a.url && a.url_type === "MOBILE") ||
    actions.find((a) => a.url);

  const expiresAt: string | null = qr?.expires_at || null;
  let status: PaymentStatus;
  switch (String(pr.status || "").toUpperCase()) {
    case "SUCCEEDED":
      status = "succeeded";
      break;
    case "REQUIRES_ACTION":
      status = "action";
      break;
    case "PENDING":
      status = "pending";
      break;
    case "FAILED":
      status = "failed";
      break;
    default:
      // CANCELED, VOIDED, EXPIRED, UNKNOWN
      status = "expired";
  }
  if (
    status === "pending" &&
    (pm.status === "EXPIRED" || (expiresAt && new Date(expiresAt).getTime() <= Date.now()))
  ) {
    status = "expired";
  }

  return {
    ref: pr.id,
    channel,
    status,
    qrString: channel === "qrph" ? qr?.qr_string || null : null,
    expiresAt,
    redirectUrl: status === "action" ? action?.url || null : null,
    failure: pr.failure_code ? friendlyFailure(pr.failure_code) : null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fromInvoice(inv: any): PaymentState {
  const s = String(inv.status || "").toUpperCase();
  const status: PaymentStatus =
    s === "PAID" || s === "SETTLED" ? "succeeded" : s === "EXPIRED" ? "expired" : "action";
  return {
    ref: inv.id,
    channel: "card",
    status,
    qrString: null,
    expiresAt: inv.expiry_date || null,
    redirectUrl: status === "action" ? inv.invoice_url || null : null,
    failure: null,
  };
}

function friendlyFailure(code: string): string {
  const map: Record<string, string> = {
    USER_DID_NOT_AUTHORIZE_THE_PAYMENT: "The payment wasn't approved in the wallet app.",
    INSUFFICIENT_BALANCE: "Your wallet balance isn't enough for this payment.",
    ACCOUNT_ACCESS_BLOCKED: "Your wallet account is blocked. Try another method.",
    MAX_AMOUNT_LIMIT_ERROR: "This amount is over your wallet's limit. Try another method.",
    PAYMENT_METHOD_EXPIRED: "The payment expired before it was finished.",
  };
  return map[code] || "That payment didn't go through. Try again or choose another method.";
}

// ---------------------------------------------------------------------------
// Create / read / close
// ---------------------------------------------------------------------------

export async function createXenditPayment(opts: {
  orderId: string;
  amountPhp: number;
  description: string;
  channel: PayChannel;
  /** Where the wallet or card page sends the student back. */
  returnUrl: string;
  payer: { name: string; email: string };
}): Promise<PaymentState> {
  const amount = Math.round(Number(opts.amountPhp) * 100) / 100;
  if (!(amount >= 1)) throw new Error("The minimum payment is ₱1.00.");
  const referenceId = `${opts.orderId}-${Date.now()}`;
  const description = opts.description.slice(0, 255);
  const failedUrl = `${opts.returnUrl}${opts.returnUrl.includes("?") ? "&" : "?"}failed=1`;

  if (opts.channel === "card") {
    const { ok, json } = await xendit("/v2/invoices", {
      body: {
        external_id: referenceId,
        amount,
        currency: "PHP",
        description,
        payment_methods: ["CREDIT_CARD"],
        invoice_duration: 30 * 60,
        success_redirect_url: opts.returnUrl,
        failure_redirect_url: failedUrl,
        customer: opts.payer.email
          ? { given_names: opts.payer.name || "Student", email: opts.payer.email }
          : undefined,
        metadata: { order_id: opts.orderId },
      },
    });
    if (!ok) throw new Error(errorMessage(json, "Xendit couldn't start the card payment."));
    return fromInvoice(json);
  }

  const paymentMethod =
    opts.channel === "qrph"
      ? { type: "QR_CODE", reusability: "ONE_TIME_USE", qr_code: { channel_code: "QRPH" } }
      : {
          type: "EWALLET",
          reusability: "ONE_TIME_USE",
          ewallet: {
            channel_code: EWALLET_CODE[opts.channel],
            channel_properties: {
              success_return_url: opts.returnUrl,
              failure_return_url: failedUrl,
              cancel_return_url: failedUrl,
            },
          },
        };

  const { ok, json } = await xendit("/payment_requests", {
    body: {
      reference_id: referenceId,
      amount,
      currency: "PHP",
      country: "PH",
      description,
      metadata: { order_id: opts.orderId },
      payment_method: paymentMethod,
    },
  });
  if (!ok) throw new Error(errorMessage(json, "Xendit couldn't start the payment."));
  return fromPaymentRequest(json);
}

/** Current state of a saved payment; null when Xendit doesn't know it (e.g. keys were switched). */
export async function getXenditPayment(ref: string): Promise<PaymentState | null> {
  const path = isPaymentRequest(ref) ? `/payment_requests/${ref}` : `/v2/invoices/${ref}`;
  const { ok, status, json } = await xendit(path);
  if (status === 404) return null;
  if (!ok) throw new Error(errorMessage(json, "Could not check the payment with Xendit."));
  return isPaymentRequest(ref) ? fromPaymentRequest(json) : fromInvoice(json);
}

/**
 * Stop an unpaid payment so it can't be paid later (order cancelled, deleted,
 * or the student switched method). Best effort: returns false instead of throwing.
 */
export async function closeXenditPayment(ref: string): Promise<boolean> {
  if (!ref) return false;
  try {
    if (!isPaymentRequest(ref)) {
      return (await xendit(`/invoices/${ref}/expire!`, { method: "POST" })).ok;
    }
    const pr = await xendit<{ payment_method?: { id?: string } }>(`/payment_requests/${ref}`);
    const pmId = pr.json?.payment_method?.id;
    if (!pmId) return false;
    return (await xendit(`/v2/payment_methods/${pmId}/expire`, { method: "POST" })).ok;
  } catch {
    return false;
  }
}

/** Test mode only: pretend the QR Ph code was scanned and paid. */
export async function simulateXenditQrPayment(ref: string, amountPhp: number): Promise<void> {
  if (!isXenditTestMode()) throw new Error("Simulated payments only work with a Xendit test key.");
  const pr = await xendit<{ payment_method?: { id?: string; type?: string } }>(`/payment_requests/${ref}`);
  const pm = pr.json?.payment_method;
  if (!pm?.id || pm.type !== "QR_CODE") throw new Error("Only QR Ph payments can be simulated.");
  const { ok, json } = await xendit(`/v2/payment_methods/${pm.id}/payments/simulate`, {
    body: { amount: Math.round(Number(amountPhp) * 100) / 100 },
  });
  if (!ok) throw new Error(errorMessage(json, "Xendit couldn't simulate the payment."));
}

/** Xendit signs callbacks with the account's verification token (Dashboard → Settings → Callbacks). */
export function verifyXenditCallback(token: string | null): boolean {
  const expected = process.env.XENDIT_CALLBACK_TOKEN;
  if (!expected || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
