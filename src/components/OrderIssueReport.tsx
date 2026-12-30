"use client";

import { AlertTriangle, CheckCircle2, MessageSquare } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useConfirm, useToast } from "@/components/ui/feedback";
import {
  ISSUE_BADGE,
  ISSUE_REASONS,
  isIssueBlocking,
  issueReasonLabel,
  type IssueReason,
} from "@/lib/order-issues";
import type { Order } from "@/lib/types";

/**
 * Inside the admin's order details: report a problem with the student's file
 * (opens a linked ticket and notifies them), or follow up / resolve one.
 */
export function OrderIssueReport({
  order,
  onChanged,
}: {
  order: Order;
  onChanged: (order: Order) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const blocking = isIssueBlocking(order);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<IssueReason>("page_order");
  const [message, setMessage] = useState(ISSUE_REASONS.find((r) => r.value === "page_order")!.template);
  const [busy, setBusy] = useState(false);

  function pickReason(next: IssueReason) {
    const prevTemplate = ISSUE_REASONS.find((r) => r.value === reason)?.template ?? "";
    setReason(next);
    // Swap the suggested text unless the admin already wrote their own.
    if (!message.trim() || message === prevTemplate) {
      setMessage(ISSUE_REASONS.find((r) => r.value === next)?.template ?? "");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim()) {
      toast.error("Add a message", "Tell the student what to fix.");
      return;
    }
    setBusy(true);
    const res = await fetch(`/api/admin/orders/${order.id}/issue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, message }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      toast.error("Couldn't report the problem", json.error);
      return;
    }
    toast.success("Student notified", "Printing is on hold until you mark the problem resolved.");
    setOpen(false);
    onChanged(json.order as Order);
  }

  async function resolve() {
    const ok = await confirm({
      title: `Mark the problem on ${order.id} resolved?`,
      message: "The student is told the problem is fixed, and the order can be sent to the printer again.",
      confirmLabel: "Mark resolved",
    });
    if (!ok) return;
    setBusy(true);
    const res = await fetch(`/api/admin/orders/${order.id}/issue`, { method: "DELETE" });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      toast.error("Couldn't update the order", json.error);
      return;
    }
    toast.success("Problem resolved", "You can send the order to the printer now.");
    onChanged(json.order as Order);
  }

  const reportForm = (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg border border-pp-border bg-slate-50 p-3">
      <div>
        <label htmlFor="issue-reason" className="mb-1 block text-xs font-semibold text-pp-muted">
          What&apos;s wrong?
        </label>
        <select
          id="issue-reason"
          value={reason}
          disabled={busy}
          onChange={(e) => pickReason(e.target.value as IssueReason)}
          className="min-h-11 w-full rounded-lg border border-pp-border bg-white px-3"
        >
          {ISSUE_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="issue-message" className="mb-1 block text-xs font-semibold text-pp-muted">
          Message to the student
        </label>
        <textarea
          id="issue-message"
          value={message}
          disabled={busy}
          maxLength={2000}
          rows={4}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Explain what to fix, e.g. pages 3 and 4 are swapped."
          className="w-full rounded-lg border border-pp-border bg-white px-3 py-2"
        />
        <p className="mt-1 text-xs text-pp-muted">
          The student gets a notification and can reply or upload a corrected file. Waiting print jobs are cancelled.
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpen(false)}
          className="min-h-11 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          <AlertTriangle className="h-4 w-4" aria-hidden />
          {busy ? "Sending…" : "Notify student"}
        </button>
      </div>
    </form>
  );

  if (!blocking) {
    return (
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-pp-muted">Problem with the file?</h3>
        {order.issue_status === "resolved" && (
          <p className="mb-2 flex items-center gap-1.5 text-xs text-green-700">
            <CheckCircle2 className="h-4 w-4" aria-hidden />
            Earlier problem ({issueReasonLabel(order.issue_reason)}) resolved
            {order.issue_resolved_at ? ` on ${new Date(order.issue_resolved_at).toLocaleString()}` : ""}.
          </p>
        )}
        {open ? (
          reportForm
        ) : (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-red-200 bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50"
          >
            <AlertTriangle className="h-4 w-4" aria-hidden />
            Report a problem to the student
          </button>
        )}
      </section>
    );
  }

  const badge = ISSUE_BADGE[order.issue_status as "open" | "responded"];
  return (
    <section
      className={`rounded-lg border p-3 ${
        order.issue_status === "open" ? "border-red-200 bg-red-50" : "border-blue-200 bg-blue-50"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <AlertTriangle className="h-4 w-4 text-red-600" aria-hidden />
          {issueReasonLabel(order.issue_reason)}
        </h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.admin}</span>
      </div>
      {order.issue_note && <p className="mt-2 whitespace-pre-line text-sm">{order.issue_note}</p>}
      <p className="mt-2 text-xs text-pp-muted">
        {order.issue_status === "open"
          ? "Waiting for the student to reply or upload a corrected file."
          : "The student uploaded a corrected file. Check it above, then mark the problem resolved."}
        {order.issue_reported_at ? ` Reported ${new Date(order.issue_reported_at).toLocaleString()}.` : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {order.issue_ticket_id && (
          <Link
            href={`/admin/tickets?id=${order.issue_ticket_id}`}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50"
          >
            <MessageSquare className="h-4 w-4" aria-hidden />
            Open conversation
          </Link>
        )}
        {!open && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setOpen(true)}
            className="min-h-11 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"
          >
            Send another note
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void resolve()}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-green-600 px-4 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
        >
          <CheckCircle2 className="h-4 w-4" aria-hidden />
          Mark resolved
        </button>
      </div>
      {open && reportForm}
    </section>
  );
}
