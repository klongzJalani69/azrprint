import { NextResponse } from "next/server";
import { explainIssueError, isIssueBlocking } from "@/lib/order-issues";
import { countPagesOnServer, resolvePageCounts } from "@/lib/order-pages";
import { calculateOrderAmount } from "@/lib/pricing";
import { serviceClientOrError } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { Order, Pricing } from "@/lib/types";

export const runtime = "nodejs";

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * The student uploads a corrected file for an order the print shop flagged.
 * Multipart body: file. The price was set from the first file, so the new one
 * may not cost more than the order's amount; pages are recounted on the server.
 */
export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: found, error: orderError } = await supabase
    .from("orders")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (orderError) {
    return NextResponse.json({ error: explainIssueError(orderError.message) }, { status: 500 });
  }
  const order = found as Order | null;
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (!isIssueBlocking(order)) {
    return NextResponse.json(
      { error: "The print shop hasn't asked for a new file on this order." },
      { status: 409 }
    );
  }

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Choose the corrected file to upload." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File too large (max 10MB)" }, { status: 400 });
  }
  if (file.type && !ALLOWED.has(file.type)) {
    return NextResponse.json(
      { error: "Unsupported file type. Upload a PDF, Word file or image." },
      { status: 400 }
    );
  }

  const { data: pricing } = await supabase.from("pricing").select("*").eq("id", 1).single();
  if (!pricing) {
    return NextResponse.json({ error: "Pricing not configured" }, { status: 500 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const server = await countPagesOnServer(buffer);
  const counts = resolvePageCounts(
    { pages: order.pages, documentPages: order.document_pages, photoPages: order.photo_pages },
    server,
    order.type
  );
  const amount = calculateOrderAmount(
    pricing as Pricing,
    order.type,
    order.color,
    counts.pages,
    order.copies,
    counts.documentPages,
    counts.photoPages
  );

  if (amount > Number(order.amount) + 0.001) {
    const what = order.payment_status === "paid" ? "you paid for" : "this order was priced for";
    return NextResponse.json(
      {
        error: `The corrected file has ${counts.pages} pages, more than the ${order.pages} ${what}. Remove the extra pages, or place a new order for them.`,
      },
      { status: 409 }
    );
  }

  // Orders are locked for students once paid, so the file is swapped with the service role.
  const privileged = serviceClientOrError("upload the corrected file");
  if ("error" in privileged) return privileged.error;
  const db = privileged.admin;

  const safeName = file.name.replace(/[^\w.\-]+/g, "_").slice(0, 120);
  const filePath = `${order.user_id}/${order.id}-fix-${Date.now()}-${safeName}`;
  const { error: uploadError } = await db.storage
    .from("order-files")
    .upload(filePath, buffer, {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    });
  if (uploadError) {
    return NextResponse.json({ error: uploadError.message || "Upload failed" }, { status: 500 });
  }

  const { data: updated, error: updateError } = await db
    .from("orders")
    .update({ file_name: file.name, file_path: filePath, issue_status: "responded" })
    .eq("id", order.id)
    .select("*")
    .single();

  if (updateError || !updated) {
    await db.storage.from("order-files").remove([filePath]);
    return NextResponse.json(
      { error: explainIssueError(updateError?.message || "Could not save the new file") },
      { status: 500 }
    );
  }

  if (order.file_path && order.file_path !== filePath) {
    await db.storage.from("order-files").remove([order.file_path]);
  }

  // Migration 005's trigger tells the shop ("Corrected file for …").
  return NextResponse.json({ order: updated });
}
