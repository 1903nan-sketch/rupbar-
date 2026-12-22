-- RupBar 0.12: "Estoque do dia" no painel. Para cada produto controlado que mexeu
-- no período: quanto tinha, vendeu, entrou, perdeu, ajustou e quanto ficou —
-- calculado das movimentações de estoque que o PC já envia. Só acrescenta.

create or replace function public.rupbar_stock_day(p_establishment_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  if not public.rupbar_is_owner(p_establishment_id) then
    raise exception 'Somente o proprietário' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from >= p_to or p_to - p_from > interval '62 days' then
    raise exception 'Período inválido' using errcode = '22023';
  end if;
  with mv as (
    select (data ->> 'product_id')::uuid as product_id, data ->> 'type' as type, (data ->> 'delta')::bigint as delta,
           (data ->> 'created_at')::timestamptz as at
    from sync_records
    where establishment_id = p_establishment_id and entity = 'stock_movement' and not deleted
      and data ? 'created_at' and (data ->> 'created_at')::timestamptz >= p_from
  ), agg as (
    select product_id,
      sum(delta) as after_from,
      sum(delta) filter (where at >= p_to) as after_to,
      count(*) filter (where at < p_to) as moves,
      coalesce(sum(delta) filter (where at < p_to and type in ('purchase', 'initial', 'purchase_cancel')), 0) as entries,
      coalesce(sum(delta) filter (where at < p_to and type in ('sale', 'sale_reversal', 'hookah', 'hookah_reversal')), 0) as sold,
      coalesce(sum(delta) filter (where at < p_to and type in ('loss', 'loss_reversal')), 0) as losses,
      coalesce(sum(delta) filter (where at < p_to and type in ('adjustment', 'inventory', 'correction')), 0) as adjustments
    from mv group by product_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'productId', p.id, 'name', p.data ->> 'name', 'category', coalesce(c.data ->> 'name', ''),
      'measure', p.data ->> 'measure',
      'opening', (p.data ->> 'stock_qty')::bigint - a.after_from,
      'entries', a.entries, 'sold', -a.sold, 'losses', -a.losses, 'adjustments', a.adjustments,
      'closing', (p.data ->> 'stock_qty')::bigint - coalesce(a.after_to, 0),
      'minStock', coalesce((p.data ->> 'min_stock')::bigint, 0)
    ) order by coalesce((c.data ->> 'sort_order')::int, 0), c.data ->> 'name', lower(p.data ->> 'name')), '[]'::jsonb)
  into v
  from agg a
  join sync_records p on p.establishment_id = p_establishment_id and p.entity = 'product' and p.id = a.product_id and not p.deleted
  left join sync_records c on c.establishment_id = p_establishment_id and c.entity = 'category' and c.id = (p.data ->> 'category_id')::uuid
  where a.moves > 0 and coalesce((p.data ->> 'stock_tracked')::int, 1) = 1;
  return v;
end;
$$;

revoke all on function public.rupbar_stock_day(uuid, timestamptz, timestamptz) from anon, public;
grant execute on function public.rupbar_stock_day(uuid, timestamptz, timestamptz) to authenticated;
