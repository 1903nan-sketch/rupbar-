import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertComboChoices } from '../src/db/migrations';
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

describe('combos antigos viram escolha por unidade (misturar sabores)', () => {
  it('Red Bull "baixa 4 latas" vira 4 unidades: 4× de um sabor ou 2× + 2×; balde e dose ficam iguais', async () => {
    const drinks = await category(owner, 'Drinks');
    const lata = async (name: string) => (await owner.ok('POST', '/api/products', {
      name, categoryId: drinks, measure: 'unit', presentations: [{ name: 'Unidade', priceCents: 1_500 }], initialStock: { qty: 24_000, totalCostCents: 12_000 },
    })).id as string;
    const trad = await lata('Red Bull Tradicional');
    const cereja = await lata('Red Bull Cereja');
    const heineken = await lata('Heineken');
    // Como estava no bar: cada sabor baixa 4 latas; Cereja custa R$ 4 a mais no combo (R$ 1 por lata).
    const energy = await owner.ok('POST', '/api/option-groups', {
      name: 'Energético combo', choices: [{ name: 'Red Bull Tradicional', productId: trad, qty: 4_000 }, { name: 'Red Bull Cereja', priceDeltaCents: 400, productId: cereja, qty: 4_000 }],
    });
    const bucket = await owner.ok('POST', '/api/option-groups', { name: 'Cerveja do balde', choices: [{ name: 'Heineken', priceDeltaCents: 4_000, productId: heineken, qty: 4_000 }] });
    const dose = await owner.ok('POST', '/api/option-groups', { name: 'Energético', choices: [{ name: 'Red Bull Tradicional', productId: trad, qty: 1_000 }] });
    const combo = await owner.ok('POST', '/api/products', {
      name: 'Combo Black Label', categoryId: drinks, measure: 'unit', stockTracked: false,
      presentations: [{ name: 'Combo', priceCents: 30_000 }], optionGroups: [{ groupId: energy.id, quantity: 1 }],
    });
    await owner.ok('POST', '/api/products', { name: 'Balde', categoryId: drinks, measure: 'unit', stockTracked: false, presentations: [{ name: 'Balde', priceCents: 0 }], optionGroups: [{ groupId: bucket.id, quantity: 1 }] });
    await owner.ok('POST', '/api/products', { name: 'Vodka com Red Bull', categoryId: drinks, measure: 'unit', stockTracked: false, presentations: [{ name: 'Dose', priceCents: 2_000 }], optionGroups: [{ groupId: dose.id, quantity: 1 }] });

    expect(convertComboChoices(env.s.db)).toBe(1);
    expect(convertComboChoices(env.s.db)).toBe(0); // rodar de novo não muda nada

    expect((await owner.ok('GET', `/api/products/${combo.id}`)).optionGroups).toEqual([{ groupId: energy.id, quantity: 4 }]);
    const groups = await owner.ok('GET', '/api/option-groups');
    const g = (id: string) => groups.find((x: { id: string }) => x.id === id);
    expect(g(energy.id).choices.map((c: { qty: number; priceDeltaCents: number }) => [c.qty, c.priceDeltaCents])).toEqual([[1_000, 0], [1_000, 100]]);
    expect(g(bucket.id).choices[0]).toMatchObject({ qty: 4_000, priceDeltaCents: 4_000 }); // balde igual
    expect(g(dose.id).choices[0]).toMatchObject({ qty: 1_000 }); // dose igual

    const menu = await owner.ok('GET', '/api/menu');
    const item = menu.items.find((i: { productName: string }) => i.productName === 'Combo Black Label');
    const choice = (name: string) => menu.optionGroups[energy.id].choices.find((c: { name: string }) => c.name === name).id;
    const c = await owner.ok('POST', '/api/comandas', { cardNumber: 5 });

    // 4 do mesmo sabor: igual a antes (R$ 300, 4 latas de Tradicional).
    await owner.ok('POST', '/api/orders', { comandaId: c.id, clientRequestId: uuid(), items: [{ presentationId: item.presentationId, quantity: 1, options: [{ groupId: energy.id, choiceId: choice('Red Bull Tradicional') }] }] });
    // 2 de cada: R$ 300 + 2 × R$ 1 da Cereja.
    await owner.ok('POST', '/api/orders', { comandaId: c.id, clientRequestId: uuid(), items: [{ presentationId: item.presentationId, quantity: 1, options: [
      { groupId: energy.id, choiceId: choice('Red Bull Tradicional'), quantity: 2 }, { groupId: energy.id, choiceId: choice('Red Bull Cereja'), quantity: 2 },
    ] }] });
    // Mais de 4 é recusado.
    expect((await owner.fail('POST', '/api/orders', { comandaId: c.id, clientRequestId: uuid(), items: [{ presentationId: item.presentationId, quantity: 1, options: [
      { groupId: energy.id, choiceId: choice('Red Bull Tradicional'), quantity: 3 }, { groupId: energy.id, choiceId: choice('Red Bull Cereja'), quantity: 2 },
    ] }] })).status).toBe(400);

    const d = await owner.ok('GET', `/api/comandas/${c.id}`);
    expect(d.items.map((i: { options: string; unitPriceCents: number }) => [i.options, i.unitPriceCents])).toEqual([
      ['4× Red Bull Tradicional', 30_000],
      ['2× Red Bull Tradicional · 2× Red Bull Cereja', 30_200],
    ]);
    const stock = async (id: string) => (await owner.ok('GET', `/api/products/${id}`)).stockQty;
    expect(await stock(trad)).toBe(18_000); // 4 + 2
    expect(await stock(cereja)).toBe(22_000); // 2
  });
});
