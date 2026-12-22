import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

const HOUR = 3_600_000;

describe('estoque do dia', () => {
  it('tinha 20, vendeu 10, entrou 6, quebrou 1 → ficou 15; a conta bate com o saldo e sai no fechamento do caixa', async () => {
    await owner.ok('POST', '/api/printers', { name: 'Caixa', transport: 'network', host: '192.168.0.210', printReceipts: true, paper: 80 });
    const beer = await owner.ok('POST', '/api/products', {
      name: 'Heineken long neck', categoryId: await category(owner, 'Cervejas'), measure: 'unit', minStock: 16_000,
      presentations: [{ name: 'Unidade', priceCents: 1_200 }], initialStock: { qty: 20_000, totalCostCents: 10_000 },
    });
    const pres = (await owner.ok('GET', `/api/products/${beer.id}`)).presentations[0].id;
    // Produto parado no dia não aparece.
    await owner.ok('POST', '/api/products', {
      name: 'Água', categoryId: await category(owner, 'Cervejas'), measure: 'unit',
      presentations: [{ name: 'Unidade', priceCents: 500 }], initialStock: { qty: 10_000, totalCostCents: 1_000 },
    });

    env.clock.advance(HOUR); // começa o dia de hoje com 20 (o saldo inicial entrou antes)
    const opened = await owner.ok('POST', '/api/cash/open', { openingBalanceCents: 0 });
    expect(opened).toBeTruthy();
    const c = await owner.ok('POST', '/api/comandas', { customerName: 'Lia' });
    await owner.ok('POST', '/api/orders', { comandaId: c.id, clientRequestId: uuid(), items: [{ presentationId: pres, quantity: 10 }] });
    await owner.ok('POST', '/api/stock/purchases', { items: [{ productId: beer.id, qty: 6_000, totalCostCents: 3_000 }] });
    await owner.ok('POST', '/api/losses', { productId: beer.id, qty: 1_000, unit: 'un', reason: 'broken', clientRequestId: uuid() });

    const r = await owner.ok('GET', `/api/reports/stock-day?from=${new Date(env.clock.t - 10 * 60_000).toISOString()}&to=${new Date(env.clock.t + 60_000).toISOString()}`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ name: 'Heineken long neck', opening: 20_000, sold: 10_000, entries: 6_000, losses: 1_000, adjustments: 0, closing: 15_000 });
    expect((await owner.ok('GET', `/api/products/${beer.id}`)).stockQty).toBe(15_000);

    // Dia inteiro (05:00 às 05:00): inclui o saldo inicial cadastrado hoje.
    const day = await owner.ok('GET', '/api/reports/stock-day');
    expect(day.rows.find((x: { name: string }) => x.name === 'Heineken long neck')).toMatchObject({ opening: 0, entries: 26_000, sold: 10_000, closing: 15_000 });

    // Fechar o caixa imprime o fechamento e o estoque do período do caixa.
    await owner.ok('POST', '/api/payments', { comandaId: c.id, method: 'pix', amountCents: 12_000, clientRequestId: uuid() });
    env.clock.advance(60_000);
    await owner.ok('POST', '/api/cash/close', { countedCashCents: 0 });
    await env.s.printing.processQueue();
    const texts = env.printed.map((p) => Buffer.from(p.bytes).toString('latin1'));
    const stock = texts.find((t) => t.includes('ESTOQUE DO DIA'));
    expect(stock).toBeTruthy();
    expect(stock).toContain('Heineken long neck');
    expect(stock).toContain('Tinha');
    expect(stock).toContain('Vendeu');
    expect(stock).toMatch(/FICOU \(BAIXO\)\s+15/);

    // Imprimir na hora pelo relatório.
    const before = env.printed.length;
    await owner.ok('POST', '/api/reports/stock-day/print', {});
    await env.s.printing.processQueue();
    expect(env.printed.length).toBe(before + 1);
  });
});
