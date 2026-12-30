"use client";

import {
  ArrowLeft,
  CreditCard,
  Download,
  ExternalLink,
  FlaskConical,
  Loader2,
  QrCode,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import QRCode from "qrcode";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatPHP } from "@/lib/format";
import { CHECKOUT_DISPLAY_NAME, type PayChannel, type PaymentState } from "@/lib/payments";
import type { Order } from "@/lib/types";

type Stage = "loading" | "choose" | "qr" | "processing" | "redirecting" | "closed";
type OrderSummary = Pick<Order, "id" | "amount" | "file_name">;

const METHODS: { type: PayChannel; label: string; hint: string; icon: LucideIcon }[] = [
  { type: "qrph", label: "QR Ph", hint: "Scan with any bank or e-wallet app", icon: QrCode },
  { type: "gcash", label: "GCash", hint: "Pay in the GCash app or website", icon: Wallet },
  { type: "maya", label: "Maya", hint: "Pay in the Maya app or website", icon: Smartphone },
  { type: "card", label: "Card", hint: "Visa, Mastercard or JCB on Xendit's secure card page", icon: CreditCard },
];

const POLL_MS = 3000;
/** How long to wait after a wallet or card page sends the student back. */
const CONFIRM_MS = 12000;

const ATTEMPT_FAILED =
  "That payment didn't go through or has expired. Try again or choose another method.";
const ATTEMPT_UNFINISHED =
  "Your last payment wasn't finished. Continue it, or choose a method to start again; the earlier attempt will stop working.";
const QR_EXPIRED = "That QR code has expired. Choose a method to try again.";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");
}

function liveQr(payment: PaymentState | null) {
  return payment?.channel === "qrph" &&
    payment.status === "pending" &&
    payment.qrString &&
    (!payment.expiresAt || new Date(payment.expiresAt).getTime() > Date.now())
    ? payment
    : null;
}

function formatCountdown(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

type CheckoutResponse = {
  error?: string;
  paid?: boolean;
  payment?: PaymentState | null;
  order?: OrderSummary;
  channels?: PayChannel[];
  testMode?: boolean;
};

async function postCheckout(body: { orderId: string; channel?: PayChannel }) {
  const res = await fetch("/api/orders/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json: CheckoutResponse = await res.json().catch(() => ({}));
  return { res, json };
}

export default function PayOrderPage() {
  const { id: orderId } = useParams<{ id: string }>();
  const [stage, setStage] = useState<Stage>("loading");
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [channels, setChannels] = useState<PayChannel[]>([]);
  const [testMode, setTestMode] = useState(false);
  const [payment, setPayment] = useState<PaymentState | null>(null);
  const [selected, setSelected] = useState<PayChannel | null>(null);
  const [qrImage, setQrImage] = useState("");
  const [busy, setBusy] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [closedMessage, setClosedMessage] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(0);
  const confirmUntil = useRef(0);

  const finish = useCallback(() => {
    // My Orders re-checks with Xendit, then shows the "payment received" banner.
    window.location.replace(`/user/orders?paid=1&order=${encodeURIComponent(orderId)}`);
  }, [orderId]);

  const close = useCallback((message: string) => {
    setClosedMessage(message);
    setStage("closed");
  }, []);

  // Load the order and resume an open payment.
  useEffect(() => {
    let stale = false;

    (async () => {
      const params = new URLSearchParams(window.location.search);
      const returned = params.has("returned");
      const failed = params.has("failed");
      let result;
      try {
        result = await postCheckout({ orderId });
      } catch {
        if (!stale) close("We couldn't reach the server. Check your connection and try again.");
        return;
      }
      if (stale) return;
      const { res, json } = result;

      if (json.paid) {
        finish();
        return;
      }
      if (!res.ok || !json.order) {
        close(json.error || `We couldn't start this payment (${res.status}).`);
        return;
      }

      setOrder(json.order);
      setChannels(json.channels || []);
      setTestMode(Boolean(json.testMode));
      const current = json.payment ?? null;
      setPayment(current);
      setSelected(current?.channel ?? null);
      window.history.replaceState({}, "", window.location.pathname);

      if (liveQr(current)) {
        setStage("qr");
      } else if (returned && !failed && current?.status === "action") {
        // Xendit can take a moment to settle after sending the student back.
        confirmUntil.current = Date.now() + CONFIRM_MS;
        setStage("processing");
      } else {
        if (failed || current?.status === "failed") setError(current?.failure || ATTEMPT_FAILED);
        else if (current?.status === "action") setNotice(ATTEMPT_UNFINISHED);
        else if (current?.status === "expired" && current.channel === "qrph") setNotice(QR_EXPIRED);
        setStage("choose");
      }
    })();

    return () => {
      stale = true;
    };
  }, [orderId, finish, close]);

  // Coming back from a wallet page with the browser's Back button restores this
  // page frozen on "redirecting", so load the payment's real state instead.
  useEffect(() => {
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  // Watch a pending payment: QR Ph has no redirect, so this is how we learn it was paid.
  useEffect(() => {
    if (stage !== "qr" && stage !== "processing") return;

    let stale = false;
    const timer = setInterval(async () => {
      let json: { paid?: boolean; payment?: PaymentState | null } = {};
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/payment`, { cache: "no-store" });
        if (!res.ok) return; // Try again on the next tick.
        json = await res.json();
      } catch {
        return; // Network blip.
      }
      if (stale) return;

      if (json.paid) {
        finish();
        return;
      }
      const latest = json.payment ?? null;
      if (!latest) return;
      setPayment(latest);
      if (latest.status === "failed" || latest.status === "expired") {
        setError(latest.status === "failed" ? latest.failure || ATTEMPT_FAILED : "");
        if (latest.status === "expired") setNotice(latest.channel === "qrph" ? QR_EXPIRED : ATTEMPT_FAILED);
        setStage("choose");
      } else if (stage === "processing" && Date.now() > confirmUntil.current) {
        setNotice(ATTEMPT_UNFINISHED);
        setStage("choose");
      }
    }, POLL_MS);

    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [stage, orderId, finish]);

  const qr = stage === "qr" ? liveQr(payment) : null;

  // Draw the QR Ph code (Xendit sends its text, not an image).
  useEffect(() => {
    if (!qr?.qrString) return;
    let stale = false;
    QRCode.toDataURL(qr.qrString, { width: 512, margin: 1, errorCorrectionLevel: "M" })
      .then((url) => !stale && setQrImage(url))
      .catch(() => !stale && setQrImage(""));
    return () => {
      stale = true;
    };
  }, [qr?.qrString]);

  // QR countdown.
  useEffect(() => {
    if (!qr?.expiresAt) return;
    const expiresAt = new Date(qr.expiresAt).getTime();
    const tick = () => {
      const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0) {
        setNotice(QR_EXPIRED);
        setStage("choose");
      }
    };
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [qr?.expiresAt]);

  async function pay() {
    if (!selected) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { res, json } = await postCheckout({ orderId, channel: selected });
      if (json.paid) {
        finish();
        return;
      }
      const next = json.payment;
      if (!res.ok || !next) {
        setError(json.error || "Xendit couldn't start that payment. Please try again.");
        return;
      }
      setPayment(next);
      if (next.status === "succeeded") {
        finish();
      } else if (next.channel === "qrph" && next.qrString) {
        setQrImage("");
        setStage("qr");
      } else if (next.redirectUrl) {
        setStage("redirecting");
        window.location.assign(next.redirectUrl);
      } else {
        setError(next.failure || ATTEMPT_FAILED);
      }
    } catch {
      setError("We couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function simulate() {
    setSimulating(true);
    setError("");
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setError(json.error || "Couldn't simulate the payment.");
      // The status poll picks up the payment within a few seconds.
    } finally {
      setSimulating(false);
    }
  }

  const methods = METHODS.filter((m) => channels.includes(m.type));
  const unfinished =
    stage === "choose" && payment?.status === "action" && payment.redirectUrl ? payment : null;
  const description = order ? `AZR PRINT'S ${order.id} — ${order.file_name}` : "";

  return (
    <div className="mx-auto max-w-5xl">
      <div className="overflow-hidden rounded-2xl border border-pp-border bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 bg-pp-primary px-4 py-3 text-white sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/user/orders"
              aria-label="Back to My Orders"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-white/10"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden />
            </Link>
            <span
              aria-hidden
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/15 text-sm font-bold"
            >
              {initials(CHECKOUT_DISPLAY_NAME)}
            </span>
            <span className="truncate font-semibold">{CHECKOUT_DISPLAY_NAME}</span>
            {testMode && (
              <span className="shrink-0 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-950">
                Test mode
              </span>
            )}
          </div>
          <div className="sm:text-right">
            <p className="text-xs text-white/70">Reference number</p>
            <p className="break-all text-sm font-semibold tnum">{orderId}</p>
          </div>
        </header>

        {stage === "loading" && (
          <p role="status" className="flex items-center justify-center gap-2 p-12 text-sm text-pp-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Preparing your payment…
          </p>
        )}

        {stage === "closed" && (
          <div className="p-6 text-center sm:p-10">
            <TriangleAlert className="mx-auto h-8 w-8 text-amber-500" aria-hidden />
            <p role="alert" className="mx-auto mt-3 max-w-md text-sm">
              {closedMessage}
            </p>
            <Link
              href="/user/orders"
              className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-pp-accent px-4 text-sm font-semibold text-white hover:bg-pp-accent-hover"
            >
              Back to My Orders
            </Link>
          </div>
        )}

        {order && stage !== "closed" && (
          <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-2 lg:gap-10">
            <section aria-label="Order summary" className="min-w-0">
              <h1 className="break-words text-lg font-bold">{description}</h1>
              <p className="mt-2 text-4xl font-bold text-pp-accent tnum">{formatPHP(order.amount)}</p>
              <dl className="mt-5 space-y-2 border-t border-dashed border-pp-border pt-4 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-pp-muted">Subtotal</dt>
                  <dd className="tnum">{formatPHP(order.amount)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-pp-muted">Fees</dt>
                  <dd>Free</dd>
                </div>
                <div className="flex justify-between gap-4 border-t border-dashed border-pp-border pt-3 text-base font-bold">
                  <dt>Total due</dt>
                  <dd className="tnum">{formatPHP(order.amount)}</dd>
                </div>
              </dl>
            </section>

            <section
              aria-label="Payment"
              className="min-w-0 rounded-xl border border-pp-border p-4 sm:p-5"
            >
              {stage === "choose" && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void pay();
                  }}
                >
                  <fieldset disabled={busy}>
                    <legend className="text-lg font-bold">Payment method</legend>
                    <div className="mt-3 space-y-2">
                      {methods.map(({ type, label, hint, icon: Icon }) => (
                        <label
                          key={type}
                          className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-pp-border px-3 py-2 hover:bg-slate-50 has-[:checked]:border-pp-accent has-[:checked]:bg-red-50/50"
                        >
                          <input
                            type="radio"
                            name="method"
                            value={type}
                            checked={selected === type}
                            onChange={() => setSelected(type)}
                            className="h-4 w-4 shrink-0 accent-[var(--pp-accent)]"
                          />
                          <Icon className="h-5 w-5 shrink-0 text-pp-muted" aria-hidden />
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold">{label}</span>
                            <span className="block text-xs text-pp-muted">{hint}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  {notice && (
                    <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                      {notice}
                    </p>
                  )}
                  {error && (
                    <p
                      role="alert"
                      className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
                    >
                      {error}
                    </p>
                  )}

                  {unfinished && (
                    <a
                      href={unfinished.redirectUrl!}
                      className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50"
                    >
                      <ExternalLink className="h-4 w-4" aria-hidden />
                      Continue the {METHODS.find((m) => m.type === unfinished.channel)?.label} payment
                    </a>
                  )}

                  <button
                    type="submit"
                    disabled={!selected || busy}
                    className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-pp-accent px-4 text-sm font-semibold text-white hover:bg-pp-accent-hover disabled:opacity-50"
                  >
                    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                    {busy ? "Processing…" : `Pay ${formatPHP(order.amount)}`}
                  </button>
                  {selected && selected !== "qrph" && (
                    <p className="mt-2 text-center text-xs text-pp-muted">
                      You&apos;ll finish on the {selected === "card" ? "secure card" : METHODS.find((m) => m.type === selected)?.label} page, then come back here.
                    </p>
                  )}
                </form>
              )}

              {stage === "qr" && qr && (
                <div className="text-center">
                  <h2 className="text-lg font-bold">Scan to pay</h2>
                  <p className="mt-1 text-sm text-pp-muted">
                    Open your bank or e-wallet app and scan this QR Ph code.
                  </p>
                  {qrImage ? (
                    // eslint-disable-next-line @next/next/no-img-element -- QR drawn in the browser as a data URL
                    <img
                      src={qrImage}
                      alt={`QR Ph code to pay ${formatPHP(order.amount)}`}
                      className="mx-auto mt-3 h-64 w-64 max-w-full rounded-lg border border-pp-border p-2"
                    />
                  ) : (
                    <div className="mx-auto mt-3 grid h-64 w-64 max-w-full place-items-center rounded-lg border border-pp-border">
                      <Loader2 className="h-6 w-6 animate-spin text-pp-muted" aria-hidden />
                    </div>
                  )}
                  <p role="status" className="mt-2 flex items-center justify-center gap-2 text-sm font-medium">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Waiting for your payment…
                  </p>
                  {qr.expiresAt && (
                    <p className="mt-1 text-xs text-pp-muted tnum">
                      Expires in {formatCountdown(secondsLeft)}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {qrImage && (
                      <a
                        href={qrImage}
                        download={`${orderId}-qr.png`}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50"
                      >
                        <Download className="h-4 w-4" aria-hidden />
                        Save QR code
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(null);
                        setStage("choose");
                      }}
                      className="min-h-11 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50"
                    >
                      Use another method
                    </button>
                  </div>
                  {testMode && (
                    <button
                      type="button"
                      disabled={simulating}
                      onClick={() => void simulate()}
                      className="mt-3 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-amber-400 bg-amber-50 px-4 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      <FlaskConical className="h-4 w-4" aria-hidden />
                      {simulating ? "Simulating…" : "Test mode: simulate scanning this code"}
                    </button>
                  )}
                  {error && (
                    <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                      {error}
                    </p>
                  )}
                </div>
              )}

              {(stage === "processing" || stage === "redirecting") && (
                <p role="status" className="flex items-center justify-center gap-2 py-16 text-sm font-medium">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {stage === "processing"
                    ? "Confirming your payment…"
                    : "Taking you to finish your payment…"}
                </p>
              )}

              <p className="mt-4 flex gap-2 border-t border-pp-border pt-3 text-xs text-pp-muted">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                <span>
                  Payments are processed securely by{" "}
                  <a
                    href="https://www.xendit.co"
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium underline"
                  >
                    Xendit
                  </a>
                  . Card details are entered on Xendit&apos;s page and never stored by AZR PRINT&apos;S.
                </span>
              </p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
