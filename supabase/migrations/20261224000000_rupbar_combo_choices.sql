-- RupBar 0.13: o painel recebe as escolhas dos combos (energético, gelo…) para
-- montar a mesma escolha do PC ao lançar um item. Só acrescenta.

create or replace function public.rupbar_device_push(p_device_id uuid, p_secret text, p_records jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_est uuid := public.rupbar_device_auth(p_device_id, p_secret);
  r jsonb;
  v_acked jsonb := '[]'::jsonb;
  v_rejected jsonb := '[]'::jsonb;
  v_allowed text[] := array['establishment','category','product','presentation','supplier','stock_movement','stock_alert',
    'comanda','comanda_item','order','payment','cash_session','cash_movement','loss','hookah','hookah_session',
    'hookah_consumption','user','purchase','discount_request','option_group'];
begin
  if jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) > 500 then
    raise exception 'Lote inválido' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p_records) loop
    if not (r ->> 'entity' = any (v_allowed)) or (r ->> 'id') is null or (r ->> 'version') is null then
      v_rejected := v_rejected || jsonb_build_object('outboxId', r ->> 'outboxId', 'reason', 'registro inválido');
      continue;
    end if;
    insert into public.sync_records as s (establishment_id, entity, id, version, deleted, data, source_updated_at, received_at)
    values (
      v_est, r ->> 'entity', (r ->> 'id')::uuid, (r ->> 'version')::bigint, coalesce((r ->> 'deleted')::boolean, false),
      coalesce(r -> 'data', '{}'::jsonb), nullif(r ->> 'updatedAt', '')::timestamptz, now()
    )
    on conflict (establishment_id, entity, id) do update
      set version = excluded.version, deleted = excluded.deleted, data = excluded.data,
          source_updated_at = excluded.source_updated_at, received_at = now()
      where s.version < excluded.version;
    v_acked := v_acked || to_jsonb(r ->> 'outboxId');
  end loop;
  update public.devices set last_sync_at = now(), last_seen_at = now() where id = p_device_id;
  return jsonb_build_object('acked', v_acked, 'rejected', v_rejected);
end;
$$;

create or replace view public.v_option_groups with (security_invoker = true) as
select establishment_id, id,
  data ->> 'name' as name,
  coalesce((data ->> 'active')::int, 1) = 1 as active,
  coalesce(data -> 'choices', '[]'::jsonb) as choices
from public.sync_records where entity = 'option_group' and not deleted;
revoke all on public.v_option_groups from anon;
grant select on public.v_option_groups to authenticated;

create or replace view public.v_presentations with (security_invoker = true) as
select establishment_id, id,
  (data ->> 'product_id')::uuid as product_id,
  data ->> 'name' as name,
  (data ->> 'price_cents')::bigint as price_cents,
  coalesce((data ->> 'menu_visible')::int, 1) = 1 as menu_visible,
  coalesce((data ->> 'active')::int, 1) = 1 as active,
  coalesce((data ->> 'sort_order')::int, 0) as sort_order,
  coalesce(data -> 'option_groups', '[]'::jsonb) as option_groups
from public.sync_records where entity = 'presentation' and not deleted;

create or replace view public.v_products with (security_invoker = true) as
select establishment_id, id,
  data ->> 'name' as name,
  (data ->> 'category_id')::uuid as category_id,
  data ->> 'measure' as measure,
  (data ->> 'stock_qty')::bigint as stock_qty,
  (data ->> 'min_stock')::bigint as min_stock,
  (data ->> 'package_qty')::bigint as package_qty,
  data ->> 'package_label' as package_label,
  (data ->> 'unit_cost_e4')::bigint as unit_cost_e4,
  (data ->> 'stock_tracked')::int = 1 as stock_tracked,
  (data ->> 'active')::int = 1 as active,
  (data ->> 'updated_at')::timestamptz as updated_at,
  data ->> 'unit_label' as unit_label,
  coalesce(data -> 'option_groups', '[]'::jsonb) as option_groups
from public.sync_records where entity = 'product' and not deleted;
