import { NextResponse } from "next/server";
import { recordPayment } from "@/lib/order-actions";
import { createAdminClient } from "@/lib/supabase/admin";
import { getXenditPayment, verifyXenditCallback } from "@/lib/xendit";

export const runtime = "nodejs";

/**
 * Xendit callbacks (Dashboard → Settings → Callbacks):
 *  - Payment Requests: "payment.succeeded" / "payment.failed" etc.
 *  - Invoices (cards): "Invoices paid"
 * Set XENDIT_CALLBACK_TOKEN to the dashboard's verification token. The body is
 * never trusted on its own: the order's payment is re-read from Xendit before
 * anything is recorded.
 */
export async function POST(request: Request) {
  if (!verifyXenditCallback(request.headers.get("x-callback-token"))) {
    return NextResponse.json({ error: "Invalid callback token" }, { status: 401 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const payload: any = await request.json().catch(() => null);
  if (!payload) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

  const data = payload.data || payload;
  const refs = [data.payment_request_id, data.id, payload.id].filter(
    (v): v is string => typeof v === "string" && v.length > 0
  );
  const orderId: string | undefined =
    data.metadata?.order_id || payload.metadata?.order_id ||
    String(data.reference_id || payload.external_id || "").match(/^(ORD-\d+)/)?.[1];

  const admin = createAdminClient();
  let order: { id: string; payment_ref: string | null; payment_status: string } | null = null;
  if (refs.length) {
    const { data: rows } = await admin
      .from("orders")
      .select("id, payment_ref, payment_status")
      .in("payment_ref", refs)
      .limit(1);
    order = rows?.[0] ?? null;
  }
  if (!order && orderId) {
    const { data: row } = await admin
      .from("orders")
      .select("id, payment_ref, payment_status")
      .eq("id", orderId)
      .maybeSingle();
    order = row;
  }
  if (!order?.payment_ref) return NextResponse.json({ received: true, matched: false });
  if (order.payment_status === "paid") return NextResponse.json({ received: true, matched: true });

  const payment = await getXenditPayment(order.payment_ref).catch(() => null);
  if (payment?.status === "succeeded") {
    await recordPayment(admin, order.id);
  } else if (payment?.status === "failed") {
    await admin
      .from("orders")
      .update({ payment_status: "failed" })
      .eq("id", order.id)
      .neq("payment_status", "paid");
  }
  // Student + admin notifications come from the notify_order_events trigger (migration 004).
  return NextResponse.json({ received: true, matched: true, orderId: order.id });
}
