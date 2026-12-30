import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueuePrintJobForOrder } from "@/lib/print-queue";
import type { Order } from "@/lib/types";
import { closeXenditPayment, getXenditPayment } from "@/lib/xendit";

type CheckoutFields = Pick<Order, "id" | "payment_status" | "payment_ref">;

/**
 * Before an unpaid order is cancelled or deleted: if the student already paid
 * on Xendit, record the payment (service role) and report it; otherwise close
 * the payment so it can't be paid later. Returns true when the order turned
 * out to be paid, in which case the caller must not cancel or delete it.
 */
export async function closeCheckoutOrRecordPayment(
  admin: SupabaseClient,
  order: CheckoutFields
): Promise<boolean> {
  if (!order.payment_ref || order.payment_status === "paid") return false;

  if (await isPaidOnXendit(order.payment_ref)) {
    await recordPayment(admin, order.id);
    return true;
  }
  await closeXenditPayment(order.payment_ref);
  // It could have been paid in the moment before it closed.
  if (await isPaidOnXendit(order.payment_ref)) {
    await recordPayment(admin, order.id);
    return true;
  }
  return false;
}

async function isPaidOnXendit(ref: string): Promise<boolean> {
  try {
    return (await getXenditPayment(ref))?.status === "succeeded";
  } catch {
    // Xendit unreachable or not configured: treat as unpaid.
    return false;
  }
}

/** Xendit confirmed the payment: mark the order paid and queue it for printing. */
export async function recordPayment(admin: SupabaseClient, orderId: string) {
  await admin
    .from("orders")
    .update({ payment_status: "paid", status: "in_progress" })
    .eq("id", orderId)
    .neq("payment_status", "paid");
  await enqueuePrintJobForOrder(admin, orderId);
}

export const PAID_MEANWHILE =
  "Xendit shows this order as paid, so it can't be cancelled or deleted. It's now in the print queue.";

/** Remove an order's file from storage. Best effort: the order row is already gone. */
export async function removeOrderFile(supabase: SupabaseClient, filePath: string | null) {
  if (!filePath) return;
  await supabase.storage.from("order-files").remove([filePath]);
}
