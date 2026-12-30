# AZR PRINT'S — Setup & Deployment Guide

Next.js + Supabase + Xendit campus printing portal for Zamboanga Peninsula Polytechnic State University (ZPPSU).

## Deploy checklist (Vercel)

1. Run SQL migration on Supabase project `jrvkfgdqfcidnxyybrwj` (see section 2).
2. Add `SUPABASE_SERVICE_ROLE_KEY` to `.env.local` (Project Settings → API).
3. Push repo to GitHub.
4. Import on [vercel.com/new](https://vercel.com/new) → set env vars (section 4C).
5. Deploy → set `NEXT_PUBLIC_APP_URL` → redeploy.
6. Register the Xendit callback URL → set `XENDIT_CALLBACK_TOKEN` → redeploy.
7. Update Supabase Auth Site URL to the Vercel domain.
8. Sign up → promote admin via SQL → test one paid order.

---

## Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) free project
- A [Xendit](https://dashboard.xendit.co) account (a test/development key is fine)
- A [Vercel](https://vercel.com) account (Hobby / free)
- GitHub repository for this project

## 1. Local setup

```bash
git clone <your-repo-url>
cd capstoneshan
npm install
cp .env.example .env.local
```

Fill `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_or_publishable_key
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
PAYMONGO_SECRET_KEY=sk_test_...
NEXT_PUBLIC_PAYMONGO_PUBLIC_KEY=pk_test_...
PAYMONGO_WEBHOOK_SECRET=
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

**Where to find keys**

| Variable | Where |
|----------|--------|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → API → Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase → Project Settings → API → `anon` / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` (server only; never expose to the browser) |
| `XENDIT_SECRET_KEY` | Xendit Dashboard → Settings → API keys (`xnd_development_…` for test mode) |

Start the app:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## 2. Supabase database setup

> **Important:** Run this SQL on the same project as `NEXT_PUBLIC_SUPABASE_URL` in `.env.local`
> (for this capstone: `https://jrvkfgdqfcidnxyybrwj.supabase.co`).

1. Open that Supabase project → **SQL Editor**.
2. Paste and run the full script in [`supabase/migrations/001_initial.sql`](supabase/migrations/001_initial.sql).
3. Run [`supabase/migrations/002_print_queue.sql`](supabase/migrations/002_print_queue.sql) for print queue and mixed-content order fields.
4. Run [`supabase/migrations/003_tickets.sql`](supabase/migrations/003_tickets.sql) for support tickets and live chat.
5. Run [`supabase/migrations/004_notifications_avatars_attachments.sql`](supabase/migrations/004_notifications_avatars_attachments.sql) for the notification bell, profile pictures, ticket file attachments, and the CRUD permissions and data guards (section 5: students can't change prices or mark orders paid; delete/edit rules for orders, tickets, messages, announcements and print jobs). It is safe to run again; re-run it after pulling an update.
6. Run [`supabase/migrations/005_order_issues.sql`](supabase/migrations/005_order_issues.sql) for order problem reports: the shop can flag a problem with a student's file, the student is notified and can upload a corrected file or reply, and printing waits until the problem is resolved. Safe to run again.
7. Run [`supabase/migrations/006_xendit_payments.sql`](supabase/migrations/006_xendit_payments.sql) for Xendit payments (see section 3). Safe to run again.
6. Confirm tables exist: `profiles`, `pricing`, `shop_settings`, `orders`, `notifications`, `notification_reads`, `print_jobs`, `printer_settings`, `tickets`, `ticket_messages`.
7. Confirm Storage buckets exist: `order-files` (private), `ticket-files` (private), `avatars` (public).

### Auth URL configuration (local)

Supabase → **Authentication** → **URL Configuration**:

- Site URL: `http://localhost:3000`
- Redirect URLs: `http://localhost:3000/**`

Optional: disable **Confirm email** under Auth → Providers → Email while testing.

### Create the first admin

1. Sign up at `/signup` with your admin email.
2. In SQL Editor run:

```sql
update public.profiles
set role = 'admin',
    name = 'Admin',
    department = 'IT & Printing Services'
where id = (
  select id from auth.users where email = 'your-admin@email.com'
);
```

## 3. Xendit setup (payments)

Payments moved from PayMongo to Xendit in December 2026. Run
[`supabase/migrations/006_xendit_payments.sql`](supabase/migrations/006_xendit_payments.sql) first
(after 001–005; safe to run again). Orders paid with PayMongo keep their reference as history.

1. Use a **development** secret key (`xnd_development_…`) while testing: no real money moves and the
   pay page shows a **Test mode** badge. Switch to `xnd_production_…` to go live.
2. Set `XENDIT_SECRET_KEY` in `.env.local` (and in Vercel). It is server-only: never prefix it with `NEXT_PUBLIC_`.
3. After you have a public HTTPS URL, add callbacks in Xendit → Settings → Callbacks:
   - **Payment Requests**: payment succeeded / failed → `https://YOUR_DOMAIN/api/xendit/webhook`
   - **Invoices** (card payments): invoice paid → the same URL
   - Copy the **verification token** into `XENDIT_CALLBACK_TOKEN`. Callbacks without it are rejected,
     and the app always re-checks the payment with Xendit before marking an order paid.
4. Optional: `NEXT_PUBLIC_CHECKOUT_DISPLAY_NAME` (default `AZR PRINT'S`) is the name at the top of the pay page.

Payment flow:

1. Student uploads a file and creates an order.
2. `/user/orders/<order id>/pay` shows the order total and the methods: **QR Ph**, **GCash**, **Maya**, **Card**.
3. QR Ph: the app creates a Xendit payment request and draws the QR code in the page, then checks
   every few seconds until it is paid. GCash / Maya: the student is sent to the wallet page and back.
   Card: the student types the card on Xendit's secure card page (Xendit invoice limited to cards),
   so card numbers never reach this app.
4. When Xendit reports the payment as succeeded (pay page check, return to My Orders, or the callback),
   the order becomes `payment_status = paid`, `status = in_progress` and is queued for printing.
5. Switching method, cancelling or deleting the order first checks Xendit; an unpaid attempt is expired
   so it can't be paid later.

Testing with a development key: QR Ph shows **Test mode: simulate scanning this code**; GCash and Maya
open Xendit's mock wallet page where you choose success or failure; cards use the test card numbers
listed in Xendit's documentation (Testing → Cards).

## 4. Vercel deployment (step by step)

### A. Push to GitHub

```bash
git add .
git commit -m "Migrate AZR PRINT'S to Next.js, Supabase, and PayMongo"
git push -u origin main
```

### B. Import project on Vercel

1. Go to [https://vercel.com/new](https://vercel.com/new).
2. **Import** your GitHub repository.
3. Framework preset: **Next.js** (auto-detected).
4. Root Directory: `.` (repo root).
5. Build command: `npm run build` (default).
6. Output: default Next.js output.

### C. Environment variables

In Vercel → Project → **Settings** → **Environment Variables**, add for **Production** and **Preview**:

| Name | Value |
|------|--------|
| `NEXT_PUBLIC_SUPABASE_URL` | your Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (required: checkout, payment confirmation, user management) |
| `XENDIT_SECRET_KEY` | `xnd_development_...` (or `xnd_production_...` to go live) |
| `XENDIT_CALLBACK_TOKEN` | Xendit callback verification token (can add after first deploy) |
| `NEXT_PUBLIC_APP_URL` | `https://your-app.vercel.app` (update after first deploy) |
| `NEXT_PUBLIC_CHECKOUT_DISPLAY_NAME` | optional, default `AZR PRINT'S` (name on the pay page) |

### D. Deploy

1. Click **Deploy**.
2. Wait for the build to finish.
3. Copy the production URL (e.g. `https://azr-prints.vercel.app`).
4. Update `NEXT_PUBLIC_APP_URL` to that URL → **Save** → **Redeploy**.

### E. Wire Xendit callbacks

1. Xendit → Settings → Callbacks.
2. Payment Requests (succeeded / failed) and Invoices (paid): `https://your-app.vercel.app/api/xendit/webhook`
3. Copy the verification token → Vercel env `XENDIT_CALLBACK_TOKEN` → Redeploy.

### F. Wire Supabase Auth URLs (production)

Confirmation and password-reset emails use **Site URL** + your app’s `emailRedirectTo`.
If Site URL is still `http://localhost:3000`, every email will open localhost.

Supabase → Authentication → URL Configuration:

- **Site URL:** `https://azrprinting.vercel.app`
- **Redirect URLs** (add all):
  - `https://azrprinting.vercel.app/**`
  - `https://azrprinting.vercel.app/auth/callback`
  - `http://localhost:3000/**`
  - `http://localhost:3000/auth/callback`

On Vercel → Environment Variables, set:

```env
NEXT_PUBLIC_APP_URL=https://azrprinting.vercel.app
```

Then **Redeploy** so signup / forgot-password emails point at your live site ([azrprinting.vercel.app](https://azrprinting.vercel.app/login)).

## 5. Post-deploy checklist

- [ ] Open `/signup`, create a student account
- [ ] Promote one user to `admin` via SQL
- [ ] Admin can open `/admin/dashboard` and edit pricing
- [ ] Student creates an order and pays on the in-app pay page (test mode)
- [ ] After test payment, order shows `payment_status = paid`
- [ ] Admin can set job status to `completed`
- [ ] No secrets committed (`.env*` is gitignored; only `.env.example` is tracked)

## 6. Free-tier notes

| Service | Free limits (approximate) | When to upgrade |
|---------|---------------------------|-----------------|
| Supabase | 500 MB DB, 1 GB storage, 50k MAU | Large file archives or high traffic |
| Vercel Hobby | Serverless functions, bandwidth limits | Custom domains + team features still free on Hobby for many cases |
| Xendit | Test mode free; live has transaction fees | Only when accepting real money |

Upload size is capped at **10 MB** per file in the API and Storage bucket.

## 7. Security notes

- Never commit `SUPABASE_SERVICE_ROLE_KEY` or `XENDIT_SECRET_KEY`.
- Rotate Xendit keys if they were shared in chat or screenshots.
- This Supabase project may contain other tables from previous work. Ensure RLS is enabled on any sensitive tables you still use.
- Profile RLS prevents users from changing their own `role` to `admin`.
- Order guard (migration 004, `guard_order_write`): a student's insert is re-priced on the server and
  forced to unpaid; a student can only replace the file of an unpaid order or cancel it. Payment
  fields are written by the server with the service role after Xendit confirms the payment.
- Cancelling or deleting an unpaid order first asks Xendit whether it was paid, then expires the
  payment so an old QR code or link can't be paid later.

## 8. Useful scripts

```bash
npm run dev      # local development
npm run build    # production build
npm run start    # run production build locally
npm run lint     # ESLint
```

## 9. Project structure (high level)

```
src/app/                 # App Router pages + API routes
src/components/          # Shared UI (AppShell)
src/lib/supabase/        # Browser / server / admin clients + middleware helper
src/lib/paymongo.ts      # Checkout Sessions (InstaPay/QRPh preferred) + Payment Link fallback + webhook signature verify
supabase/migrations/     # SQL schema + RLS + storage policies
SETUP.md                 # This file
```

## Support contacts (business)

Use your official business email / phone in Xendit's account verification. App support email used during onboarding: configure in shop settings or the Xendit dashboard as needed.
