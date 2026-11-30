begin;

create table private.portal_idle_sessions (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);

revoke all on private.portal_idle_sessions from public, anon, authenticated, service_role;

create function public.portal_session_idle(
  p_session_id uuid,
  p_user_id uuid,
  p_action text,
  p_activity_age_ms integer default 0
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  checked_at timestamptz := clock_timestamp();
  deadline timestamptz;
begin
  case p_action
    when 'start' then
      delete from private.portal_idle_sessions where expires_at <= checked_at;
      insert into private.portal_idle_sessions(session_id, user_id, expires_at)
      values (p_session_id, p_user_id, checked_at + interval '5 minutes')
      on conflict (session_id) do nothing;
      select expires_at into deadline from private.portal_idle_sessions
      where session_id = p_session_id and user_id = p_user_id;
    when 'check' then
      select expires_at into deadline from private.portal_idle_sessions
      where session_id = p_session_id and user_id = p_user_id and expires_at > checked_at;
    when 'touch' then
      update private.portal_idle_sessions
      set expires_at = greatest(expires_at, checked_at + interval '5 minutes'
        - greatest(0, least(p_activity_age_ms, 10000)) * interval '1 millisecond')
      where session_id = p_session_id and user_id = p_user_id and expires_at > checked_at
      returning expires_at into deadline;
    when 'close' then
      delete from private.portal_idle_sessions where user_id = p_user_id;
    else
      raise exception 'Invalid staff session action';
  end case;

  if deadline is null or deadline <= checked_at then return null; end if;
  return floor(extract(epoch from deadline - checked_at) * 1000)::integer;
end;
$$;

revoke all on function public.portal_session_idle(uuid, uuid, text, integer)
from public, anon, authenticated;
grant execute on function public.portal_session_idle(uuid, uuid, text, integer) to service_role;

commit;
