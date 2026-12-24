-- Commit a verified mirror refresh under the same group and source locks as publication.
create or replace function public.portmgr_refresh_common_memory(
  p_group_id uuid, p_expected_version bigint, p_state jsonb, p_request_id text,
  p_request_hash text, p_source_heads jsonb
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_head jsonb;
  v_memory_id text;
begin
  if p_expected_version is null or p_expected_version < 1
    or p_request_id is null or p_request_id !~ '^verified-refresh:[a-f0-9]{64}$'
    or jsonb_typeof(p_source_heads) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'COMMON_MEMORY_INPUT_INVALID';
  end if;
  if jsonb_array_length(p_source_heads) not between 2 and 32
    or (select count(distinct h->>'memoryId') from jsonb_array_elements(p_source_heads) h)
      <> jsonb_array_length(p_source_heads) then
    raise exception using errcode = '22023', message = 'COMMON_MEMORY_INPUT_INVALID';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_group_id::text, 741));
  if exists (
    select 1 from public.portmgr_common_memory_operations
    where group_id = p_group_id and request_id = p_request_id
  ) then
    return public.portmgr_write_common_memory(p_group_id, p_expected_version, p_state, p_request_id, p_request_hash);
  end if;
  if not exists (
    select 1 from public.portmgr_common_memories
    where group_id = p_group_id and version = p_expected_version and state->>'archived' = 'false'
  ) then
    raise exception 'COMMON_MEMORY_VERSION_CHANGED';
  end if;

  for v_head in select value from jsonb_array_elements(p_source_heads) order by value->>'memoryId' loop
    v_memory_id := v_head->>'memoryId';
    perform pg_advisory_xact_lock(hashtextextended('portmgr-project-memory-ledger:' || v_memory_id, 0));
    perform 1 from public.portmgr_project_memory_heads where memory_id = v_memory_id for share;
    if not exists (
      select 1 from public.portmgr_project_memory_heads h
      join public.portmgr_project_memory_revisions r on r.id = h.head_revision_id
      where h.memory_id = v_memory_id
        and h.head_revision_id = v_head->>'revisionId'
        and r.content_hash = v_head->>'contentHash'
    ) or public.portmgr_resolve_project_memory_id(v_memory_id) <> v_memory_id
      or exists (
        select 1 from public.portmgr_project_memory_trash
        where memory_id = v_memory_id and trashed_at is not null
      ) then
      raise exception 'COMMON_MEMORY_SOURCE_CHANGED';
    end if;
  end loop;

  return public.portmgr_write_common_memory(p_group_id, p_expected_version, p_state, p_request_id, p_request_hash);
end;
$$;
revoke all on function public.portmgr_refresh_common_memory(uuid, bigint, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.portmgr_refresh_common_memory(uuid, bigint, jsonb, text, text, jsonb) to service_role;
