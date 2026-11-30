begin;

create or replace function public.next_document_number(kind text, issue_date date default current_date)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  ym text := to_char(issue_date, 'YYYYMM');
  sequence_value integer;
  prefix_value text;
begin
  if not public.is_authorized_staff() and coalesce(auth.role(), '') <> 'service_role' then raise exception 'Not authorized'; end if;
  if kind is null or kind not in ('quotation', 'invoice', 'receipt') or issue_date is null then raise exception 'Invalid document kind'; end if;

  insert into public.document_sequences(document_kind, year_month, last_value)
  values (kind, ym, 1)
  on conflict (document_kind, year_month)
  do update set last_value = public.document_sequences.last_value + 1
  returning last_value into sequence_value;

  select case kind
    when 'quotation' then quotation_prefix
    when 'invoice' then invoice_prefix
    else receipt_prefix end
  into prefix_value from public.company_settings where id = true;

  return coalesce(prefix_value, case kind when 'quotation' then 'NSS-QT' when 'invoice' then 'NSS-INV' else 'NSS-RCP' end)
    || '-' || ym || '-' || lpad(sequence_value::text, greatest(3, length(sequence_value::text)), '0');
end;
$$;

create or replace function public.next_finance_number(kind text, issue_date date default current_date)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  ym text := to_char(issue_date, 'YYYYMM');
  sequence_value integer;
begin
  if not public.is_authorized_staff() and coalesce(auth.role(), '') <> 'service_role' then raise exception 'Not authorized'; end if;
  if kind is distinct from 'cost' or issue_date is null then raise exception 'Invalid finance document kind'; end if;
  insert into public.finance_sequences(document_kind, year_month, last_value)
  values (kind, ym, 1)
  on conflict (document_kind, year_month)
  do update set last_value = public.finance_sequences.last_value + 1
  returning last_value into sequence_value;
  return 'NSS-CST-' || ym || '-' || lpad(sequence_value::text, greatest(3, length(sequence_value::text)), '0');
end;
$$;

-- The current portal still allocates as authenticated while the new release
-- allocates as service_role. Restrict the old grants after switching the app.
grant execute on function public.next_document_number(text, date), public.next_finance_number(text, date)
to service_role;

alter table public.quotations add column delivery_reservation_until timestamptz;

-- Service-role portal writes carry the already-authenticated application actor
-- in a server-only request header. Preserve that actor in the mandatory audit
-- entry and reject forged/inactive actor identifiers.
create or replace function private.audit_business_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_data jsonb;
  request_headers jsonb := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  raw_actor text := request_headers ->> 'x-ns-actor-id';
  actor uuid := auth.uid();
  raw_id text;
  row_id uuid;
  row_number text;
  previous_value jsonb;
  event_value jsonb := jsonb_build_object('source', 'database_trigger');
begin
  if actor is null and raw_actor is not null and auth.role() = 'service_role' then
    if raw_actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Invalid audit actor';
    end if;
    actor := raw_actor::uuid;
    if not exists (
      select 1 from public.profiles
      where id = actor and is_active = true
    ) then
      raise exception 'Inactive audit actor';
    end if;
  end if;

  row_data := case when TG_OP = 'DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end;
  raw_id := nullif(row_data ->> 'id', '');
  row_id := case
    when raw_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then raw_id::uuid
    else null
  end;
  row_number := coalesce(
    row_data ->> 'quotation_number',
    row_data ->> 'invoice_number',
    row_data ->> 'receipt_number',
    row_data ->> 'cost_number',
    row_data ->> 'customer_code',
    row_data ->> 'worker_code',
    row_data ->> 'project_code',
    row_data ->> 'public_reference',
    row_data ->> 'name'
  );

  if TG_TABLE_NAME = 'outgoing_payments' and TG_OP = 'UPDATE' then
    previous_value := (to_jsonb(OLD) - 'proof_storage_path') || jsonb_build_object(
      'proof_fingerprint', encode(sha256(convert_to(OLD.proof_storage_path, 'UTF8')), 'hex')
    );
    event_value := event_value || (row_data - 'proof_storage_path')
      || jsonb_build_object(
        'proof_replaced', OLD.proof_storage_path is distinct from NEW.proof_storage_path,
        'proof_fingerprint', encode(sha256(convert_to(NEW.proof_storage_path, 'UTF8')), 'hex')
      );
  end if;

  insert into public.audit_logs (
    actor_id, action, module, record_id, record_number, old_value, new_value
  ) values (
    actor, lower(TG_OP), TG_TABLE_NAME, row_id, row_number, previous_value, event_value
  );

  return case when TG_OP = 'DELETE' then OLD else NEW end;
end;
$$;

create function public.update_invoice_serials(p_invoice_id uuid, p_items jsonb)
returns boolean
language plpgsql security invoker
set search_path = ''
as $$
declare
  locked_invoice uuid;
begin
  -- Payment and archive writes lock this same invoice row.
  select id into locked_invoice from public.invoices
  where id = p_invoice_id and archived_at is null
    and status in ('draft', 'unpaid', 'partially_paid', 'overdue')
  for update;
  if locked_invoice is null then return false; end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Expected an array of serial number updates';
  end if;
  if jsonb_array_length(p_items) > 50 then
    raise exception 'Too many serial number updates';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) as input(item)
    where jsonb_typeof(item->'serialNumbers') is distinct from 'array'
  ) then
    raise exception 'Expected an array of serial numbers for each invoice item';
  end if;

  if (select count(distinct stored.id)
      from jsonb_array_elements(p_items) as input(item)
      join public.invoice_items stored on stored.id = (input.item->>'id')::uuid
        and stored.invoice_id = locked_invoice) <> jsonb_array_length(p_items)
    or (select count(*) from public.invoice_items where invoice_id = locked_invoice) <> jsonb_array_length(p_items) then
    return false;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as input(item)
    cross join lateral jsonb_array_elements(item->'serialNumbers') as entry(serial)
    where jsonb_typeof(serial) <> 'string'
      or length(trim(serial #>> '{}')) not between 1 and 120
  ) or exists (
    select 1
    from jsonb_array_elements(p_items) as input(item)
    cross join lateral jsonb_array_elements_text(item->'serialNumbers') as entry(serial)
    group by lower(trim(serial))
    having count(*) > 1
  ) then
    raise exception 'Serial numbers must be unique, nonempty strings of at most 120 characters';
  end if;

  update public.invoice_items stored
  set serial_numbers = array(select jsonb_array_elements_text(input.item->'serialNumbers'))
  from jsonb_array_elements(p_items) as input(item)
  where stored.id = (input.item->>'id')::uuid and stored.invoice_id = locked_invoice;
  return true;
end;
$$;

revoke all on function public.update_invoice_serials(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.update_invoice_serials(uuid, jsonb) to service_role;

-- Retain a claim after a proof is replaced. Older unattached objects have no
-- trustworthy owner and require a new upload before they can be used.
lock table public.outgoing_payments in share row exclusive mode;
create table private.outgoing_proof_claims (
  proof_storage_path text primary key,
  payment_id uuid
);
revoke all on table private.outgoing_proof_claims from public, anon, authenticated, service_role;

insert into private.outgoing_proof_claims(proof_storage_path, payment_id)
select proof_storage_path, id from public.outgoing_payments;

insert into private.outgoing_proof_claims(proof_storage_path)
select name from storage.objects where bucket_id = 'finance-proofs'
on conflict do nothing;

create function private.claim_outgoing_payment_proof()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into private.outgoing_proof_claims(proof_storage_path, payment_id)
  values (NEW.proof_storage_path, NEW.id)
  on conflict do nothing;

  if not exists (
    select 1 from private.outgoing_proof_claims
    where proof_storage_path = NEW.proof_storage_path and payment_id = NEW.id
  ) then
    raise exception using errcode = 'P1001',
      message = 'This payment proof has already been claimed. Upload a new file.';
  end if;
  return NEW;
end;
$$;

revoke all on function private.claim_outgoing_payment_proof() from public, anon, authenticated, service_role;
create trigger claim_outgoing_payment_proof before insert or update of proof_storage_path
on public.outgoing_payments for each row execute function private.claim_outgoing_payment_proof();

commit;
