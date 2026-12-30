"use client";

import { AlertTriangle, MessageSquare, Upload } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { useToast } from "@/components/ui/feedback";
import { ISSUE_BADGE, issueReasonLabel } from "@/lib/order-issues";
import type { Order } from "@/lib/types";

const ACCEPT =
  ".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.gif,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*";

/**
 * Student side of a problem report: what the shop said, upload a corrected
 * file, or reply in the linked conversation.
 */
export function OrderIssueFix({
  order,
  onFixed,
}: {
  order: Order;
  onFixed: (order: Order) => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  if (order.issue_status !== "open" && order.issue_status !== "responded") return null;
  const waiting = order.issue_status === "responded";
  const badge = ISSUE_BADGE[order.issue_status];

  async function upload(file: File) {
    setBusy(true);
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.id)}/issue`, {
        method: "PUT",
        body: form,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error("Couldn't upload the corrected file", json.error);
        return;
      }
      toast.success("Corrected file sent", "The print shop will check it and continue printing.");
      onFixed(json.order as Order);
    } catch {
      toast.error("Couldn't reach the server", "Check your connection and try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div
      role={waiting ? "status" : "alert"}
      className={`rounded-lg border p-3 text-sm ${
        waiting ? "border-blue-200 bg-blue-50 text-blue-900" : "border-red-200 bg-red-50 text-red-900"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-semibold">
          <AlertTriangle className="h-4 w-4" aria-hidden />
          {waiting ? "Corrected file sent" : `The print shop found a problem: ${issueReasonLabel(order.issue_reason)}`}
        </p>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.student}</span>
      </div>
      {order.issue_note && !waiting && <p className="mt-2 whitespace-pre-line">{order.issue_note}</p>}
      <p className="mt-2 text-xs opacity-80">
        {waiting
          ? "The shop will check your new file. Printing continues once they mark the problem resolved."
          : "Printing is on hold. Upload a corrected file, or reply to the shop if something is unclear."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          id={`fix-${order.id}`}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-pp-primary px-4 text-sm font-semibold text-white hover:bg-pp-primary-dark disabled:opacity-50"
        >
          <Upload className="h-4 w-4" aria-hidden />
          {busy ? "Uploading…" : waiting ? "Upload a different file" : "Upload corrected file"}
        </button>
        {order.issue_ticket_id && (
          <Link
            href={`/user/tickets/${order.issue_ticket_id}`}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-pp-border bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50"
          >
            <MessageSquare className="h-4 w-4" aria-hidden />
            Reply to the shop
          </Link>
        )}
      </div>
    </div>
  );
}
