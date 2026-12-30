-- 006: Xendit payments (replaces PayMongo, December 2026)
--
-- New payments are stored in provider-neutral columns. The old
-- paymongo_link_id / paymongo_checkout_url columns are kept untouched as the
-- history of orders paid with PayMongo.
--
--   payment_provider  'xendit' (null for older orders)
--   payment_ref       Xendit payment request id (pr-...) for QR Ph / GCash / Maya,
--                     or Xendit invoice id for card payments
--   payment_channel   the method the student picked: qrph | gcash | maya | card
--   payment_url       where to finish the payment (wallet or card page), if any
--
-- Students can't write these columns: guard_order_write (migration 004)
-- rejects any student change outside file_name, file_path and status.
-- Run after 001–005. Safe to run more than once.

alter table public.orders
  add column if not exists payment_provider text,
  add column if not exists payment_ref text,
  add column if not exists payment_channel text,
  add column if not exists payment_url text;

create index if not exists orders_payment_ref_idx
  on public.orders (payment_ref)
  where payment_ref is not null;
