import { NextResponse } from "next/server";
import {
  explainIssueError,
  isIssueBlocking,
  isIssueReason,
  issueReasonLabel,
} from "@/lib/order-issues";
import { requireAdmin } from "@/lib/require-admin";
import { serviceClientOrError } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const MAX_MESSAGE = 2000;

/**
 * Report a problem with an order and tell the student.
 * Body: { reason: IssueReason, message: string }
 * Opens a support ticket linked to the order (or adds to the open one), cancels
 * queued print jobs and blocks printing until the problem is resolved.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const reason = body.reason;
  const message = String(body.message || "").trim();

  if (!isIssueReason(reason)) {
    return NextResponse.json({ error: "Choose what the problem is." }, { status: 400 });
  }
  if (!message) {
    return NextResponse.json(
      { error: "Write a message so the student knows what to fix." },
      { status: 400 }
    );
  }
  if (message.length > MAX_MESSAGE) {
    return NextResponse.json(
      { error: `Keep the message under ${MAX_MESSAGE} characters.` },
      { status: 400 }
    );
  }

  // Tickets belong to the student, so they are written with the service role.
  const privileged = serviceClientOrError("report a problem to the student");
  if ("error" in privileged) return privileged.error;
  const db = privileged.admin;

  const { data: order, error: orderError } = await db
    .from("orders")
    .select("id, user_id, file_name, issue_status, issue_ticket_id")
    .eq("id", id)
    .maybeSingle();

  if (orderError) {
    return NextResponse.json({ error: explainIssueError(orderError.message) }, { status: 500 });
  }
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const { data: printing } = await db
    .from("print_jobs")
    .select("id")
    .eq("order_id", id)
    .eq("status", "printing")
    .limit(1);
  if (printing?.length) {
    return NextResponse.json(
      { error: "This order is printing right now. Cancel the job on the printer first, then report the problem." },
      { status: 409 }
    );
  }

  const label = issueReasonLabel(reason);
  let ticketId: string | null = isIssueBlocking(order) ? order.issue_ticket_id : null;
  let createdTicket = false;

  if (ticketId) {
    // Same problem still open: continue the same conversation.
    await db.from("tickets").update({ status: "in_progress" }).eq("id", ticketId);
  } else {
    const { data: ticket, error: ticketError } = await db
      .from("tickets")
      .insert({
        user_id: order.user_id,
        subject: `Problem with order ${order.id}: ${label}`.slice(0, 200),
        category: "order_issue",
        status: "in_progress",
        order_id: order.id,
        opened_by: "admin",
      })
      .select("id")
      .single();
    if (ticketError || !ticket) {
      return NextResponse.json(
        { error: explainIssueError(ticketError?.message || "Could not open a ticket") },
        { status: 500 }
      );
    }
    ticketId = ticket.id as string;
    createdTicket = true;
  }

  const { error: msgError } = await db.from("ticket_messages").insert({
    ticket_id: ticketId,
    sender_id: auth.user.id,
    sender_role: "admin",
    body: `${label}\n\n${message}`,
  });
  if (msgError) {
    if (createdTicket) await db.from("tickets").delete().eq("id", ticketId);
    return NextResponse.json({ error: msgError.message }, { status: 500 });
  }

  // Nothing waiting in the queue should print the wrong file.
  await db
    .from("print_jobs")
    .update({ status: "cancelled", last_error: `Stopped: ${label}` })
    .eq("order_id", id)
    .eq("status", "queued");

  const reopen = order.issue_status === "open";
  const { data: updated, error: updateError } = await db
    .from("orders")
    .update({
      // Moving back to "open" from "responded" notifies the student again.
      issue_status: "open",
      issue_reason: reason,
      issue_note: message,
      issue_ticket_id: ticketId,
      issue_reported_at: new Date().toISOString(),
      issue_resolved_at: null,
    })
    .eq("id", id)
    .select("*")
    .single();

  if (updateError || !updated) {
    return NextResponse.json(
      { error: explainIssueError(updateError?.message || "Could not update the order") },
      { status: 500 }
    );
  }

  // Already "open": the status didn't change, so no trigger notice. The ticket
  // message above has notified the student instead (it isn't the first one).
  return NextResponse.json({ order: updated, ticketId, notifiedAgain: reopen });
}

/** Mark the problem resolved: printing is allowed again and the student is told. */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const { data: order, error } = await auth.supabase
    .from("orders")
    .select("id, issue_status, issue_ticket_id")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: explainIssueError(error.message) }, { status: 500 });
  }
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (!isIssueBlocking(order)) {
    return NextResponse.json({ error: "This order has no open problem." }, { status: 409 });
  }

  const { data: updated, error: updateError } = await auth.supabase
    .from("orders")
    .update({ issue_status: "resolved", issue_resolved_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();

  if (updateError || !updated) {
    return NextResponse.json(
      { error: explainIssueError(updateError?.message || "Could not update the order") },
      { status: 500 }
    );
  }

  if (order.issue_ticket_id) {
    await auth.supabase.from("tickets").update({ status: "resolved" }).eq("id", order.issue_ticket_id);
  }

  return NextResponse.json({ order: updated });
}
