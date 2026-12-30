-- 005: Order problem reports (panel revision, December 2026)
--
-- The print shop can flag a problem with a submitted order (wrong file, pages
-- in the wrong order, unreadable, ...). Reporting opens a support ticket linked
-- to the order so the shop and the student can talk, and printing is blocked
-- until the problem is resolved. The student can upload a corrected file
-- (POST/PUT /api/orders/[id]/issue, service role) or reply in the ticket.
--
-- Run after 001–004. Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
alter table public.orders
  add column if not exists issue_status text,
  add column if not exists issue_reason text,
  add column if not exists issue_note text,
  add column if not exists issue_ticket_id uuid references public.tickets (id) on delete set null,
  add column if not exists issue_reported_at timestamptz,
  add column if not exists issue_resolved_at timestamptz;

do $$
begin
  alter table public.orders
    add constraint orders_issue_status_check
    check (issue_status is null or issue_status in ('open', 'responded', 'resolved'));
exception when duplicate_object then null;
end $$;

create index if not exists orders_open_issue_idx
  on public.orders (issue_status, issue_reported_at desc)
  where issue_status in ('open', 'responded');

alter table public.tickets
  add column if not exists order_id text references public.orders (id) on delete set null,
  add column if not exists opened_by text not null default 'user';

do $$
begin
  alter table public.tickets
    add constraint tickets_opened_by_check check (opened_by in ('user', 'admin'));
exception when duplicate_object then null;
end $$;

create index if not exists tickets_order_id_idx on public.tickets (order_id) where order_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Students can't fake who opened a ticket or link someone else's order
-- ---------------------------------------------------------------------------
create or replace function public.guard_ticket_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  new.opened_by := 'user';
  if new.order_id is not null and not exists (
    select 1 from public.orders o where o.id = new.order_id and o.user_id = new.user_id
  ) then
    new.order_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_ticket_insert on public.tickets;
create trigger trg_guard_ticket_insert
  before insert on public.tickets
  for each row execute function public.guard_ticket_insert();

create or replace function public.guard_ticket_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if new.status is distinct from old.status and new.status not in ('open', 'closed') then
    raise exception 'You can close or reopen your ticket. Staff set the other statuses.'
      using errcode = '42501';
  end if;
  if new.created_at is distinct from old.created_at then
    raise exception 'The ticket date can''t be changed.' using errcode = '42501';
  end if;
  if new.order_id is distinct from old.order_id or new.opened_by is distinct from old.opened_by then
    raise exception 'The linked order of a ticket can''t be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Notifications
--    open      -> the student: "Action needed"
--    responded -> the shop:    corrected file uploaded
--    resolved  -> the student: problem resolved
-- ---------------------------------------------------------------------------
create or replace function public.notify_order_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if new.issue_status is not distinct from old.issue_status then
    return new;
  end if;

  if new.issue_status = 'open' then
    insert into public.notifications (user_id, audience, type, title, message, link)
    values (
      new.user_id, 'all', 'warning', format('Action needed on %s', new.id),
      format('The print shop found a problem with %s: %s', new.file_name,
        coalesce(nullif(left(btrim(new.issue_note), 160), ''), 'please check your order.')),
      '/user/orders?issue=' || new.id
    );
  elsif new.issue_status = 'responded' then
    select coalesce(nullif(p.name, ''), 'A student') into v_name
    from public.profiles p where p.id = new.user_id;
    insert into public.notifications (user_id, audience, type, title, message, link)
    values (
      null, 'admin', 'info', format('Corrected file for %s', new.id),
      format('%s uploaded %s. Check it, then mark the problem resolved.', coalesce(v_name, 'A student'), new.file_name),
      '/admin/orders?order=' || new.id
    );
  elsif new.issue_status = 'resolved' then
    insert into public.notifications (user_id, audience, type, title, message, link)
    values (
      new.user_id, 'all', 'success', format('Problem resolved on %s', new.id),
      format('The print shop marked the problem with %s as resolved.', new.id),
      '/user/orders'
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_notify_order_issue on public.orders;
create trigger trg_notify_order_issue
  after update of issue_status on public.orders
  for each row execute function public.notify_order_issue();

-- Tickets the shop opens for an order problem are announced by the order
-- notice above, so skip the generic "New support ticket" notice for them.
create or replace function public.notify_ticket_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if new.opened_by = 'admin' then
    return new;
  end if;

  select coalesce(nullif(p.name, ''), 'A student') into v_name
  from public.profiles p where p.id = new.user_id;

  insert into public.notifications (user_id, audience, type, title, message, link)
  values (
    null, 'admin', 'info', 'New support ticket',
    format('%s: %s', coalesce(v_name, 'A student'), new.subject),
    '/admin/tickets?id=' || new.id::text
  );
  return new;
end;
$$;

-- Same for the shop's opening message on such a ticket.
create or replace function public.notify_ticket_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_subject text;
  v_opened_by text;
  v_name text;
  v_count int;
  v_preview text;
begin
  select t.user_id, t.subject, t.opened_by into v_owner, v_subject, v_opened_by
  from public.tickets t where t.id = new.ticket_id;

  select count(*) into v_count from public.ticket_messages m where m.ticket_id = new.ticket_id;

  v_preview := case
    when length(btrim(new.body)) > 0 then left(btrim(new.body), 120)
    else 'Sent an attachment: ' || coalesce(new.attachment_name, 'file')
  end;

  if new.sender_role = 'admin' then
    if v_opened_by = 'admin' and v_count <= 1 then
      return new;
    end if;
    insert into public.notifications (user_id, audience, type, title, message, link)
    values (
      v_owner, 'all', 'info', 'New reply from support',
      format('Re: %s — %s', v_subject, v_preview),
      '/user/tickets/' || new.ticket_id::text
    );
  else
    -- A student's opening message is covered by the "New support ticket" notice.
    if v_count > 1 or v_opened_by = 'admin' then
      select coalesce(nullif(p.name, ''), 'A student') into v_name
      from public.profiles p where p.id = new.sender_id;
      insert into public.notifications (user_id, audience, type, title, message, link)
      values (
        null, 'admin', 'info', 'New ticket message',
        format('%s on "%s": %s', coalesce(v_name, 'A student'), v_subject, v_preview),
        '/admin/tickets?id=' || new.ticket_id::text
      );
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. No printing while a problem report is open (new jobs and retries)
-- ---------------------------------------------------------------------------
create or replace function public.guard_print_job_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'queued' then
    return new;
  end if;
  if exists (
    select 1 from public.orders o
    where o.id = new.order_id and o.issue_status in ('open', 'responded')
  ) then
    raise exception 'This order has an open problem report. Resolve it before printing.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

do $$
begin
  if to_regclass('public.print_jobs') is not null then
    drop trigger if exists trg_guard_print_job_issue on public.print_jobs;
    create trigger trg_guard_print_job_issue
      before insert or update of status on public.print_jobs
      for each row execute function public.guard_print_job_issue();
  end if;
end $$;
