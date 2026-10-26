-- 0010: WhatsApp Business (official Cloud API) configuration + delivery-status receipts.
-- No secret is ever stored here: the app secret, verify token and access token live only in server environment variables.
-- This table holds non-secret identifiers. Delivery receipts arrive through api/whatsapp-webhook (signature-verified) and are written with the service role.

create table public.whatsapp_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  phone_number_id text check (phone_number_id ~ '^[0-9]{5,25}$'),
  waba_id text check (waba_id ~ '^[0-9]{5,25}$'),
  display_phone text check (display_phone ~ '^\+?[0-9 ]{8,20}$'),
  template_invoice text check (template_invoice ~ '^[a-z0-9_]{1,200}$'),
  template_reminder text check (template_reminder ~ '^[a-z0-9_]{1,200}$'),
  enabled boolean not null default false,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_settings enable row level security;
create policy whatsapp_settings_select on public.whatsapp_settings for select to authenticated using (has_perm(org_id, 'settings.manage'));

create table public.whatsapp_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete cascade,
  provider_message_id text not null,
  status text not null,
  event_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (provider_message_id, status)
);
alter table public.whatsapp_events enable row level security;
create policy whatsapp_events_select on public.whatsapp_events for select to authenticated using (org_id is not null and has_perm(org_id, 'settings.manage'));

alter table public.notification_logs add column provider_message_id text;
alter table public.notification_logs drop constraint notification_logs_status_check;
alter table public.notification_logs add constraint notification_logs_status_check check (status in ('prepared','sent','delivered','read','failed'));
create index notification_logs_provider_idx on public.notification_logs (provider_message_id) where provider_message_id is not null;

create or replace function public.save_whatsapp_settings(p_org uuid, p_phone_number_id text, p_waba_id text, p_display_phone text, p_template_invoice text, p_template_reminder text, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform require_perm(p_org, 'settings.manage');
  if p_enabled and (nullif(p_phone_number_id, '') is null or nullif(p_template_invoice, '') is null) then raise exception 'WHATSAPP_INCOMPLETE'; end if;
  insert into whatsapp_settings (org_id, phone_number_id, waba_id, display_phone, template_invoice, template_reminder, enabled, updated_by)
  values (p_org, nullif(trim(p_phone_number_id), ''), nullif(trim(p_waba_id), ''), nullif(trim(p_display_phone), ''), nullif(trim(p_template_invoice), ''), nullif(trim(p_template_reminder), ''), coalesce(p_enabled, false), auth.uid())
  on conflict (org_id) do update set phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id, display_phone = excluded.display_phone,
    template_invoice = excluded.template_invoice, template_reminder = excluded.template_reminder, enabled = excluded.enabled, updated_by = auth.uid(), updated_at = now();
  perform write_audit(p_org, 'whatsapp.settings', 'whatsapp_settings', p_org, jsonb_build_object('enabled', coalesce(p_enabled, false)));
end $$;

grant select on public.whatsapp_settings, public.whatsapp_events to authenticated;

-- Migration 0009 revoked default function access for earlier functions; do the same for this file's function.
revoke execute on function public.save_whatsapp_settings(uuid, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.save_whatsapp_settings(uuid, text, text, text, text, text, boolean) to authenticated;
