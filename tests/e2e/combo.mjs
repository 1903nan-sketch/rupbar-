// Combo com gelos de sabores diferentes: o garçom divide os 4 gelos entre sabores
// (2 coco + 1 maracujá + 1 morango) e cada sabor baixa do seu estoque.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const port = 7469;
const base = `http://127.0.0.1:${port}`;
const out = resolve(process.argv[2] ?? join(repo, 'tests/e2e/screenshots/combo'));
mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, [join(repo, 'apps/server/dist/server.cjs'), '--data-dir', mkdtempSync(join(tmpdir(), 'rupbar-combo-')), '--port', String(port)], { stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, TZ: 'America/Sao_Paulo' } });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(ready, 'servidor deve iniciar');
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
  const gelo = async (name) => (await request('POST', '/api/products', {
    name, categoryId: catId('Insumos'), measure: 'unit', stockTracked: true, menuVisible: false,
    presentations: [{ name: 'Unidade', priceCents: 300 }], initialStock: { qty: 20_000, totalCostCents: 2_000 },
  })).id;
  const flavors = { Coco: await gelo('Gelo de coco'), Maracujá: await gelo('Gelo de maracujá'), Morango: await gelo('Gelo de morango') };
  const group = await request('POST', '/api/option-groups', {
    name: 'Sabor do gelo', choices: Object.entries(flavors).map(([name, productId]) => ({ name, productId, qty: 1000 })),
  });
  await request('POST', '/api/products', {
    name: 'Combo Gin', categoryId: catId('Drinks'), measure: 'unit', stockTracked: false,
    presentations: [{ name: 'Combo', priceCents: 15_000 }], optionGroups: [{ groupId: group.id, quantity: 4 }],
  });
  await request('POST', '/api/cash/open', { openingBalanceCents: 0 });

  await page.goto(base + '/');
  await page.getByRole('button', { name: /Venda rápida.*Balcão/ }).click();
  const quick = page.locator('.quick-sale');
  await quick.locator('.menu-tile').first().waitFor();
  await quick.getByRole('button', { name: /Adicionar Combo Gin/ }).click();
  const chooser = page.locator('.option-chooser');
  const flavor = (name) => chooser.getByRole('button', { name: new RegExp(`^(\\d+×\\s*)?${name}`) });
  // Primeiro toque: os 4 de coco (como era antes).
  await flavor('Coco').click();
  await chooser.locator('.option-qty', { hasText: '4/4' }).waitFor();
  // Tocar em outros sabores passa um gelo para cada.
  await flavor('Maracujá').click();
  await flavor('Morango').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, '01-gelos-misturados.png') });
  assert.equal((await flavor('Coco').textContent()).trim().startsWith('2×'), true, 'coco fica com 2');
  // Tirar um deixa faltando e trava o botão.
  await chooser.getByRole('button', { name: 'Tirar um Morango' }).click();
  await page.getByRole('button', { name: /Falta 1 em sabor do gelo/ }).waitFor();
  await page.screenshot({ path: join(out, '02-falta-um.png') });
  await flavor('Coco').click();
  await page.getByRole('button', { name: /Adicionar R\$\s150,00/ }).click();
  await quick.locator('.cart-line').filter({ has: page.getByLabel('3× Coco · 1× Maracujá', { exact: true }) }).waitFor();
  await quick.getByPlaceholder('Ex.: Juliana').fill('Juliana');
  await quick.getByRole('radio', { name: 'Pix' }).click();
  await quick.getByRole('button', { name: /Finalizar/ }).click();
  await quick.locator('.quick-call-name', { hasText: 'Juliana' }).waitFor();

  const stock = async (id) => (await request('GET', `/api/products/${id}`)).stockQty;
  assert.equal(await stock(flavors.Coco), 17_000, '3 gelos de coco baixados');
  assert.equal(await stock(flavors.Maracujá), 19_000, '1 gelo de maracujá baixado');
  assert.equal(await stock(flavors.Morango), 20_000, 'morango não baixa');
  assert.deepEqual(errors, []);
  console.log('combo: ok');
} finally {
  await browser?.close();
  server.kill();
}
