import type { Order } from "./types";

/** Problem report on an order: the shop flags it, the student answers, the shop resolves it. */
export type IssueStatus = "open" | "responded" | "resolved";

export type IssueReason =
  | "wrong_file"
  | "page_order"
  | "unreadable"
  | "missing_pages"
  | "wrong_settings"
  | "other";

export const ISSUE_REASONS: { value: IssueReason; label: string; template: string }[] = [
  {
    value: "wrong_file",
    label: "Wrong file uploaded",
    template: "The file you uploaded doesn't look like the document you meant to print. Please upload the correct file.",
  },
  {
    value: "page_order",
    label: "Pages in the wrong order",
    template: "Some pages of your file are in the wrong order. Please fix the arrangement and upload the file again.",
  },
  {
    value: "unreadable",
    label: "Blurry or unreadable",
    template: "Parts of your file are blurry or can't be read clearly when printed. Please upload a clearer copy.",
  },
  {
    value: "missing_pages",
    label: "Missing or blank pages",
    template: "Your file has missing or blank pages. Please check it and upload the complete file.",
  },
  {
    value: "wrong_settings",
    label: "Print settings don't match the file",
    template: "The print settings you chose (type, color or copies) don't match your file. Please reply so we can confirm before printing.",
  },
  {
    value: "other",
    label: "Other problem",
    template: "",
  },
];

export function isIssueReason(value: unknown): value is IssueReason {
  return ISSUE_REASONS.some((r) => r.value === value);
}

export function issueReasonLabel(reason: string | null | undefined): string {
  return ISSUE_REASONS.find((r) => r.value === reason)?.label || "Problem with the order";
}

/** Printing waits while the problem is open or the student's answer isn't checked yet. */
export function isIssueBlocking(order: Pick<Order, "issue_status">): boolean {
  return order.issue_status === "open" || order.issue_status === "responded";
}

export const ISSUE_BADGE: Record<
  IssueStatus,
  { admin: string; student: string; className: string }
> = {
  open: { admin: "Problem reported", student: "Action needed", className: "bg-red-100 text-red-800" },
  responded: { admin: "Student replied", student: "Waiting for the shop", className: "bg-blue-100 text-blue-800" },
  resolved: { admin: "Problem resolved", student: "Problem resolved", className: "bg-green-100 text-green-800" },
};

/** Raw Postgres errors from a database without migration 005, turned into an instruction. */
export function explainIssueError(message: string): string {
  if (/issue_status|issue_ticket_id|opened_by|order_id.*tickets|column .* does not exist|schema cache/i.test(message)) {
    return "Problem reports need the database update. Run supabase/migrations/005_order_issues.sql, then try again.";
  }
  return message;
}
