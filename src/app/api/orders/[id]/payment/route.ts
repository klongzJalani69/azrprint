import { NextResponse } from "next/server";
import { recordPayment } from "@/lib/order-actions";
import { serviceClientOrError } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getXenditPayment, isXenditTestMode, simulateXenditQrPayment } from "@/lib/xendit";

export const runtime = "nodejs";

async function loadOwnOrder(id: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: order } = await supabase
    .from("orders")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!order) return { error: NextResponse.json({ error: "Order not found" }, { status: 404 }) };
  return { order };
}

/**
 * The pay page polls this while a QR code is shown or a wallet/card payment
 * is finishing. Paid payments are recorded here too, so the order doesn't
 * wait for Xendit's callback (which can't reach localhost).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const loaded = await loadOwnOrder(id);
  if ("error" in loaded) return loaded.error;
  const { order } = loaded;

  if (order.payment_status === "paid") return NextResponse.json({ paid: true });
  if (!order.payment_ref) return NextResponse.json({ payment: null });

  let payment;
  try {
    payment = await getXenditPayment(order.payment_ref);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not check the payment." },
      { status: 502 }
    );
  }
  if (payment?.status === "succeeded") {
    const privileged = serviceClientOrError("record the payment");
    if ("error" in privileged) return privileged.error;
    await recordPayment(privileged.admin, order.id);
    return NextResponse.json({ paid: true });
  }
  return NextResponse.json({ payment });
}

/** Test mode only. Body { action: "simulate" }: pay the open QR Ph code with test money. */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  if (body.action !== "simulate") {
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
  if (!isXenditTestMode()) {
    return NextResponse.json({ error: "Simulated payments only work in test mode." }, { status: 403 });
  }
  const loaded = await loadOwnOrder(id);
  if ("error" in loaded) return loaded.error;
  const { order } = loaded;
  if (!order.payment_ref || order.payment_channel !== "qrph") {
    return NextResponse.json({ error: "There's no QR Ph code to pay on this order." }, { status: 409 });
  }
  try {
    await simulateXenditQrPayment(order.payment_ref, Number(order.amount));
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Couldn't simulate the payment." },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true });
}
