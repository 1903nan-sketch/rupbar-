// Atualização de um PC com combos antigos ("1 sabor de Red Bull = 4 latas"):
// depois de atualizar, o garçom escolhe os 4 sabores um a um (4× ou 2× + 2×),
// cada lata baixa do seu sabor, e itens vendidos antes continuam certos.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const port = 7471;
const base = `http://127.0.0.1:${port}`;
const out = resolve(process.argv[2] ?? join(repo, 'tests/e2e/screenshots/combo-upgrade'));
mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'rupbar-upgrade-'));
let server;
const start = async () => {
  server = spawn(process.execPath, [join(repo, 'apps/server/dist/server.cjs'), '--data-dir', dataDir, '--port', String(port)], { stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, TZ: 'America/Sao_Paulo' } });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('servidor deve iniciar');
};
const stop = async () => {
  const done = new Promise((r) => server.once('exit', r));
  server.kill();
  await done;
};
let browser;
try {
  await start();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const request = async (method, path, data) => {
    const res = await page.request.fetch(base + path, { method, headers: { 'x-rupbar': '1' }, data });
    assert(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`);
    return res.json();
  };
  await request('POST', '/api/setup', { identity: { tradeName: 'Bar de teste', primaryColor: '#ff375f', secondaryColor: '#222538' }, owner: { name: 'Marina Souza', email: 'marina@example.com', password: 'Lua-Cheia-2026' } });
  const cats = await request('GET', '/api/categories');
  const catId = (name) => (cats.find((c) => c.name === name) ?? cats[0]).id;
  const item = async (name) => (await request('POST', '/api/products', {
    name, categoryId: catId('Insumos'), measure: 'unit', stockTracked: true, menuVisible: false,
    presentations: [{ name: 'Unidade', priceCents: 1_500 }], initialStock: { qty: 24_000, totalCostCents: 2_000 },
  })).id;
  const rb = { tradicional: await item('Red Bull lata tradicional'), cereja: await item('Red Bull lata cereja'), tropical: await item('Red Bull lata tropical') };
  const ice = { coco: await item('Gelo coco caixinha'), maracuja: await item('Gelo maracujá caixinha') };
  // Como está cadastrado no bar hoje: cada sabor "sai 4", o combo "vai 1".
  const energy = await request('POST', '/api/option-groups', { name: 'energetico red bull', choices: [
    { name: 'red bull tradicional', productId: rb.tradicional, qty: 4_000 }, { name: 'red bull cereja', productId: rb.cereja, qty: 4_000 }, { name: 'red bull tropical', productId: rb.tropical, qty: 4_000 },
  ] });
  const gelo = await request('POST', '/api/option-groups', { name: 'gelo caixinha', choices: [
    { name: 'coco', productId: ice.coco, qty: 4_000 }, { name: 'maracuja', productId: ice.maracuja, qty: 4_000 },
  ] });
  await request('POST', '/api/products', {
    name: 'combo black label', categoryId: catId('Drinks'), measure: 'unit', stockTracked: false,
    presentations: [{ name: 'Combo', priceCents: 35_000 }], optionGroups: [{ groupId: energy.id, quantity: 1 }, { groupId: gelo.id, quantity: 1 }],
  });
  // Garrafa com as escolhas na apresentação (não no produto).
  await request('POST', '/api/products', {
    name: 'Tanqueray 750 ml', categoryId: catId('Drinks'), measure: 'unit', stockTracked: false,
    presentations: [{ name: 'Garrafa', priceCents: 25_000, components: [], optionGroups: [{ groupId: energy.id, quantity: 1 }] }],
  });
  await request('POST', '/api/cash/open', { openingBalanceCents: 0 });
  // Venda antes de atualizar: 1 sabor = 4 latas.
  const menu0 = await request('GET', '/api/menu');
  const combo0 = menu0.items.find((i) => i.productName === 'combo black label');
  const choice0 = (g, name) => menu0.optionGroups[g].choices.find((c) => c.name === name).id;
  const old = await request('POST', '/api/comandas', { customerName: 'Mesa antiga' });
  await request('POST', '/api/orders', { comandaId: old.id, clientRequestId: crypto.randomUUID(), items: [{ presentationId: combo0.presentationId, quantity: 1, options: [
    { groupId: energy.id, choiceId: choice0(energy.id, 'red bull cereja') }, { groupId: gelo.id, choiceId: choice0(gelo.id, 'coco') },
  ] }] });
  const stock = async (id) => (await request('GET', `/api/products/${id}`)).stockQty;
  assert.equal(await stock(rb.cereja), 20_000, 'antes: 1 escolha baixava 4 latas');

  // "Atualiza" o PC: a migração dos combos ainda não rodou neste banco.
  await stop();
  const db = new DatabaseSync(join(dataDir, 'rupbar.db'));
  db.exec('DELETE FROM schema_migrations WHERE id IN (16, 17); DROP TRIGGER sync_option_groups_ins; DROP TRIGGER sync_option_groups_upd;');
  db.close();
  await start();

  await page.goto(base + '/');
  await page.getByRole('button', { name: /Venda rápida.*Balcão/ }).click();
  const quick = page.locator('.quick-sale');
  await quick.locator('.menu-tile').first().waitFor();
  await quick.getByRole('button', { name: /Adicionar combo black label/ }).click();
  const chooser = page.locator('.option-chooser');
  const pick = (name) => chooser.getByRole('button', { name: new RegExp(`^(\\d+×\\s*)?${name}$`) });
  const counts = async () => (await chooser.locator('.option-qty').allTextContents()).map((t) => t.trim());
  assert.deepEqual(await counts(), ['0/4', '0/4'], 'combo pede 4 energéticos e 4 gelos');
  // Energético: 2 tradicional + 2 cereja.
  await pick('red bull tradicional').click();
  await pick('red bull cereja').click();
  await pick('red bull cereja').click();
  // Gelo: 4 do mesmo sabor.
  await pick('coco').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, '01-escolha-2x-2x-e-4x.png') });
  assert.match((await pick('red bull tradicional').textContent()).trim(), /^2×/);
  assert.match((await pick('red bull cereja').textContent()).trim(), /^2×/);
  assert.match((await pick('coco').textContent()).trim(), /^4×/);
  // Não passa de 4: tocar de novo só troca de sabor.
  await pick('red bull tropical').click();
  assert.deepEqual(await counts(), ['4/4', '4/4']);
  await chooser.getByRole('button', { name: 'Tirar um red bull tropical' }).click();
  await page.getByRole('button', { name: /Falta 1 em energetico red bull/ }).waitFor();
  await pick('red bull cereja').click();
  await page.getByRole('button', { name: /Adicionar R\$\s350,00/ }).click();
  const line = quick.locator('.cart-line', { hasText: 'combo black label' });
  await line.waitFor();
  assert.equal(await line.locator('.cart-line-options').getAttribute('aria-label'), '1× red bull tradicional · 3× red bull cereja · 4× coco');
  assert.deepEqual(await line.locator('.cart-option-chip').allTextContents(), ['1× red bull tradicional', '3× red bull cereja', '4× coco']);
  // Garrafa (escolha na apresentação): 4× tropical.
  await quick.getByRole('button', { name: /Adicionar Tanqueray 750 ml/ }).click();
  await pick('red bull tropical').click();
  await page.getByRole('button', { name: /Adicionar R\$\s250,00/ }).click();
  await quick.locator('.cart-line').filter({ has: page.getByLabel('4× red bull tropical', { exact: true }) }).waitFor();
  assert.equal(await quick.locator('.cart-line').count(), 2);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(out, '02-carrinho.png') });
  await quick.getByPlaceholder('Ex.: Juliana').fill('Juliana');
  await quick.getByRole('radio', { name: 'Pix' }).click();
  await quick.getByRole('button', { name: /Finalizar/ }).click();
  await quick.locator('.quick-call-name', { hasText: 'Juliana' }).waitFor();

  assert.equal(await stock(rb.tradicional), 23_000, '1 tradicional');
  assert.equal(await stock(rb.cereja), 17_000, '4 antes + 3 agora');
  assert.equal(await stock(rb.tropical), 20_000, '4 da garrafa');
  assert.equal(await stock(ice.coco), 16_000, '4 antes + 4 agora');
  assert.equal(await stock(ice.maracuja), 24_000);

  // Cancelar o item vendido antes da atualização devolve as 4 latas de antes.
  const d = await request('GET', `/api/comandas/${old.id}`);
  await request('POST', `/api/comanda-items/${d.items[0].id}/cancel`, { reason: 'Lançado errado' });
  assert.equal(await stock(rb.cereja), 21_000, 'devolveu 4 cereja');
  assert.equal(await stock(ice.coco), 20_000, 'devolveu 4 coco');

  // Reiniciar não converte de novo.
  await stop();
  await start();
  const menu1 = await request('GET', '/api/menu');
  const groups1 = await request('GET', '/api/option-groups');
  assert.deepEqual(groups1.find((g) => g.id === energy.id).choices.map((c) => c.qty), [1_000, 1_000, 1_000]);
  assert.equal(menu1.items.find((i) => i.productName === 'combo black label').optionQty[energy.id], 4);
  assert.equal(menu1.items.find((i) => i.productName === 'Tanqueray 750 ml').optionQty[energy.id], 4);
  assert.deepEqual(errors, []);
  console.log('combo-upgrade: ok');
} finally {
  await browser?.close();
  if (server && server.exitCode === null) server.kill();
}
