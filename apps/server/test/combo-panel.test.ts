import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../src/db/migrations';
import { SYNCED_TABLES } from '../src/db/sync-tables';
import { category, Client, createEnv, setupEstablishment, uuid, type TestEnv } from './helpers';

let env: TestEnv;
let owner: Client;
beforeEach(async () => {
  env = await createEnv();
  owner = await setupEstablishment(env);
});
afterEach(async () => {
  await env.app.close();
  env.s.close();
});

const send = (payload: Record<string, unknown>) =>
  env.s.sync.applyCommand({ id: uuid(), type: 'order.create', payload: { ...payload, registeredByName: 'Dono (painel online)' }, createdAt: new Date().toISOString(), createdBy: null });
const serialize = (entity: string, id: string) => {
  const t = SYNCED_TABLES.find((x) => x.entity === entity)!;
  return t.serialize(env.s.db, env.s.db.get(`SELECT * FROM ${t.table} WHERE id = ?`, id)!);
};

describe('combo pelo painel: escolhas vão para a nuvem e o PC aplica', () => {
  it('envia grupos e vínculos; lança 2× + 2× pelo painel; recusa mais de 4', async () => {
    const drinks = await category(owner, 'Drinks');
    const lata = async (name: string) => (await owner.ok('POST', '/api/products', {
      name, categoryId: drinks, measure: 'unit', presentations: [{ name: 'Unidade', priceCents: 1_500 }], initialStock: { qty: 24_000, totalCostCents: 12_000 },
    })).id as string;
    const trad = await lata('Red Bull Tradicional');
    const cereja = await lata('Red Bull Cereja');
    const g = await owner.ok('POST', '/api/option-groups', { name: 'Energético', choices: [{ name: 'Tradicional', productId: trad, qty: 1_000 }, { name: 'Cereja', priceDeltaCents: 100, productId: cereja, qty: 1_000 }] });
    const combo = await owner.ok('POST', '/api/products', {
      name: 'Combo Black', categoryId: drinks, measure: 'unit', stockTracked: false,
      presentations: [{ name: 'Combo', priceCents: 30_000 }], optionGroups: [{ groupId: g.id, quantity: 4 }],
    });
    const detail = await owner.ok('GET', `/api/products/${combo.id}`);
    const pres = detail.presentations[0].id as string;

    // O que vai para a nuvem.
    expect(serialize('product', combo.id)).toMatchObject({ option_groups: [{ group_id: g.id, quantity: 4 }] });
    expect(serialize('presentation', pres)).toMatchObject({ option_groups: [] });
    const og = serialize('option_group', g.id) as { name: string; choices: { id: string; name: string; price_delta_cents: number; qty: number }[] };
    expect(og.name).toBe('Energético');
    expect(og.choices.map((c) => [c.name, c.price_delta_cents, c.qty])).toEqual([['Tradicional', 0, 1_000], ['Cereja', 100, 1_000]]);
    const tradId = og.choices[0]!.id;
    const cerejaId = og.choices[1]!.id;

    // Com a nuvem ligada, mudar o grupo entra na fila de envio.
    env.s.ctx.setMeta('sync_enabled', '1');
    await owner.ok('PUT', `/api/option-groups/${g.id}`, { name: 'Energético combo', required: true, active: true, choices: [
      { id: tradId, name: 'Tradicional', productId: trad, qty: 1_000, active: true }, { id: cerejaId, name: 'Cereja', priceDeltaCents: 100, productId: cereja, qty: 1_000, active: true },
    ] });
    expect(env.s.db.value("SELECT COUNT(*) FROM sync_outbox WHERE entity = 'option_group'")).toBeGreaterThan(0);

    await owner.ok('POST', '/api/cash/open', { openingBalanceCents: 0 });
    const c = await owner.ok('POST', '/api/comandas', { cardNumber: 7 });
    const ok = await send({ comandaId: c.id, items: [{ presentationId: pres, quantity: 1, options: [
      { groupId: g.id, choiceId: tradId, quantity: 2 }, { groupId: g.id, choiceId: cerejaId, quantity: 2 },
    ] }] });
    expect(ok.status).toBe('applied');
    const bad = await send({ comandaId: c.id, items: [{ presentationId: pres, quantity: 1, options: [
      { groupId: g.id, choiceId: tradId, quantity: 3 }, { groupId: g.id, choiceId: cerejaId, quantity: 2 },
    ] }] });
    expect(bad.status).toBe('rejected');
    const missing = await send({ comandaId: c.id, items: [{ presentationId: pres, quantity: 1 }] });
    expect(missing.status).toBe('rejected');

    const d = await owner.ok('GET', `/api/comandas/${c.id}`);
    expect(d.items.map((i: { options: string; unitPriceCents: number }) => [i.options, i.unitPriceCents])).toEqual([['2× Tradicional · 2× Cereja', 30_200]]);
    expect((await owner.ok('GET', `/api/products/${trad}`)).stockQty).toBe(22_000);
    expect((await owner.ok('GET', `/api/products/${cereja}`)).stockQty).toBe(22_000);
  });

  it('a atualização reenvia grupos, produtos e apresentações quando a nuvem está ligada', () => {
    const m = MIGRATIONS.find((x) => x.id === 17)!;
    env.s.ctx.setMeta('sync_enabled', '1');
    env.s.db.run('DELETE FROM sync_outbox');
    env.s.db.tx(() => m.run!(env.s.db));
    const n = (e: string) => Number(env.s.db.value('SELECT COUNT(*) FROM sync_outbox WHERE entity = ?', e));
    expect(n('product')).toBe(Number(env.s.db.value('SELECT COUNT(*) FROM products WHERE deleted_at IS NULL')));
    expect(n('presentation')).toBe(Number(env.s.db.value('SELECT COUNT(*) FROM presentations')));
  });
});
