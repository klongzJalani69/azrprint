import { NextResponse } from "next/server";
import { closeCheckoutOrRecordPayment, recordPayment } from "@/lib/order-actions";
import { isPayChannel, PAY_CHANNELS, type PaymentState } from "@/lib/payments";
import { serviceClientOrError } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  closeXenditPayment,
  createXenditPayment,
  getXenditPayment,
  isXenditTestMode,
} from "@/lib/xendit";

export const runtime = "nodejs";

const ALREADY_PAID = "Xendit shows this order as already paid. It's now in the print queue.";

/**
 * In-app payment page.
 * Body { orderId }          -> the order, the payer and the open payment (if any)
 * Body { orderId, channel } -> start a payment with that method (qrph | gcash | maya | card),
 *                              closing the order's previous unpaid attempt first
 * Each order has at most one open Xendit payment, kept in orders.payment_ref.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as {
      orderId?: string;
      channel?: string;
    } | null;
    if (!body) {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      return NextResponse.json({ error: "orderId is required" }, { status: 400 });
    }
    if (body.channel !== undefined && !isPayChannel(body.channel)) {
      return NextResponse.json({ error: "Choose a payment method." }, { status: 400 });
    }

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message || "Could not load order" }, { status: 500 });
    }
    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (order.payment_status === "paid") {
      return NextResponse.json({ error: ALREADY_PAID, paid: true }, { status: 409 });
    }
    if (order.status === "cancelled") {
      return NextResponse.json(
        { error: "This order was cancelled. Place a new order to print this file." },
        { status: 400 }
      );
    }
    if (!("payment_ref" in order)) {
      return NextResponse.json(
        { error: "Payments need the database update. Ask the shop to run migration 006." },
        { status: 503 }
      );
    }

    // Payment fields are locked for students (migration 004), so the server
    // writes them with the service role after the ownership check above.
    const privileged = serviceClientOrError("start the Xendit payment");
    if ("error" in privileged) return privileged.error;
    const db = privileged.admin;

    const { data: profile } = await supabase
      .from("profiles")
      .select("name")
      .eq("id", user.id)
      .maybeSingle();
    const payer = { name: profile?.name || user.email || "Student", email: user.email || "" };

    const respond = (payment: PaymentState | null) =>
      NextResponse.json({
        payment,
        order: { id: order.id, amount: order.amount, file_name: order.file_name },
        channels: PAY_CHANNELS,
        testMode: isXenditTestMode(),
      });
    const respondPaid = () => NextResponse.json({ error: ALREADY_PAID, paid: true }, { status: 409 });

    const prior: string | null = order.payment_ref ?? null;
    let current: PaymentState | null = null;
    if (prior) {
      try {
        current = await getXenditPayment(prior);
      } catch (e) {
        return NextResponse.json(
          { error: e instanceof Error ? e.message : "Could not check the payment." },
          { status: 502 }
        );
      }
      if (current?.status === "succeeded") {
        await recordPayment(db, order.id);
        return respondPaid();
      }
    }

    // Just opening the page: show the attempt that's still open, if any.
    if (!body.channel) {
      const open = current && (current.status === "pending" || current.status === "action");
      return respond(open ? current : current ? { ...current, redirectUrl: null } : null);
    }

    // Starting a new attempt: the previous one must stop working first.
    if (prior && current && (current.status === "pending" || current.status === "action")) {
      if (await closeCheckoutOrRecordPayment(db, order)) return respondPaid();
    }

    let payment: PaymentState;
    try {
      payment = await createXenditPayment({
        orderId: order.id,
        amountPhp: Number(order.amount),
        description: `AZR PRINT'S ${order.id} — ${order.file_name}`,
        channel: body.channel,
        returnUrl: `${new URL(request.url).origin}/user/orders/${encodeURIComponent(order.id)}/pay?returned=1`,
        payer,
      });
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : "Xendit payment failed" },
        { status: 502 }
      );
    }

    // Save it only if nothing else did first (a second tab, say), so an order
    // never has two payments open at once.
    const update = db
      .from("orders")
      .update({
        payment_provider: "xendit",
        payment_ref: payment.ref,
        payment_channel: payment.channel,
        payment_url: payment.redirectUrl,
      })
      .eq("id", order.id)
      .eq("user_id", user.id);
    const { data: saved, error: updateError } = await (prior
      ? update.eq("payment_ref", prior)
      : update.is("payment_ref", null)
    ).select("id");

    if (updateError || !saved?.length) {
      await closeXenditPayment(payment.ref);
      return NextResponse.json(
        {
          error: updateError
            ? updateError.message
            : "This payment was changed in another tab. Reload the page and try again.",
        },
        { status: 409 }
      );
    }

    return respond(payment);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Checkout failed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
