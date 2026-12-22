import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatBRL, formatQty, PAYMENT_METHODS } from '@rupbar/core';
import {
  remoteCashCloseSchema, remoteCashMovementSchema, remoteCashOpenSchema, remoteComandaCloseSchema, remoteComandaOpenSchema, remoteDiscountDecisionSchema, remoteDiscountSchema, remoteItemCancelSchema,
  remoteOrderSchema, remoteProductActiveSchema, remoteStockEntrySchema, remoteUserRemoveSchema,
} from '@rupbar/core/schemas';
import { Db } from '../db/db';
import { migrate, pendingMigrations } from '../db/migrations';
import { SecretBox } from '../lib/crypto';
import { EventBus } from '../lib/events';
import { silentLogger, type Logger } from '../lib/log';
import { systemClock, type Clock } from '../lib/time';
import { AdminService } from './admin';
import { AttachmentsService } from './attachments';
import { AuthService } from './auth';
import { CashService } from './cash';
import { CatalogService } from './catalog';
import { ComandasService } from './comandas';
import { Ctx, type ServerConfig } from './context';
import { HookahService } from './hookah';
import { ImportService } from './imports';
import { KitchenService } from './kitchen';
import { LossesService } from './losses';
import { NetworkService } from './network';
import { NotificationsService, type HttpSender } from './notifications';
import { PrintingService, type PrinterTransport } from './printing';
import { ReportsService } from './reports';
import { ResetService } from './reset';
import { SalesService } from './sales';
import { SettingsService } from './settings';
import { SetupService } from './setup';
import { StockService } from './stock';
import { SyncService, type CloudApi } from './sync';
import { TvService } from './tv';
import { TvMediaService } from './tv-media';
import { UsersService } from './users';

export interface CreateOptions {
  config: ServerConfig;
  dbPath?: string;
  clock?: Clock;
  log?: Logger;
  printerTransport?: PrinterTransport;
  cloudApi?: CloudApi;
  httpSender?: HttpSender;
  masterKey?: Buffer;
}

/** Chave mestra do cofre de segredos: criada na primeira execução. */
function loadMasterKey(dataDir: string): Buffer {
  const file = join(dataDir, 'master.key');
  if (existsSync(file)) return Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  const key = randomBytes(32);
  writeFileSync(file, key.toString('base64'), { mode: 0o600, flag: 'wx' });
  return key;
}

export type Services = ReturnType<typeof createServices>;

export function createServices(opts: CreateOptions) {
  const { config } = opts;
  for (const dir of [config.dataDir, config.attachmentsDir, config.logsDir, config.backupsDir]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  const db = new Db(opts.dbPath ?? join(config.dataDir, 'rupbar.db'));
  // Atualização de versão: cópia de segurança antes de alterar o esquema.
  const pending = pendingMigrations(db);
  if (pending.length && !opts.dbPath) {
    const file = join(config.backupsDir, `pre-migracao-${pending.join('-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.backupTo(file);
    opts.log?.info('backup antes da migração', { file, pending });
  }
  migrate(db);
  const ctx = new Ctx(db, new EventBus(), opts.clock ?? systemClock, opts.log ?? silentLogger, config, new SecretBox(opts.masterKey ?? loadMasterKey(config.dataDir)));

  const settings = new SettingsService(ctx);
  const auth = new AuthService(ctx);
  const users = new UsersService(ctx, auth);
  const catalog = new CatalogService(ctx);
  const stock = new StockService(ctx, settings);
  catalog.bind(stock);
  const comandas = new ComandasService(ctx, settings, stock);
  const cash = new CashService(ctx, settings, comandas);
  const sales = new SalesService(ctx, comandas, cash);
  const admin = new AdminService(ctx, comandas, cash, stock);
  const kitchen = new KitchenService(ctx, settings);
  const losses = new LossesService(ctx, stock);
  const hookah = new HookahService(ctx, settings, stock, comandas);
  comandas.endHookahs = (actor, comandaId, outcome) => hookah.endForComanda(actor, comandaId, outcome);
  const printing = new PrintingService(ctx, settings, comandas, opts.printerTransport);
  const tvMedia = new TvMediaService(ctx);
  const tv = new TvService(ctx, settings, kitchen, tvMedia);
  const notifications = new NotificationsService(ctx, settings, opts.httpSender);
  const sync = new SyncService(ctx, settings, losses, opts.cloudApi);
  const network = new NetworkService(ctx);
  const reports = new ReportsService(ctx);
  const attachments = new AttachmentsService(ctx);
  const setup = new SetupService(ctx, settings, users, catalog, auth);
  const imports = new ImportService(ctx, catalog, stock);
  const reset = new ResetService(ctx);

  // Ligações entre módulos (evita dependências circulares).
  stock.onAlertOpened = (alertId, productId) => notifications.enqueueStockAlert(alertId, productId);
  comandas.onOrderCreated = (orderId) => {
    if (settings.operation().autoPrintOrders) printing.enqueueOrderTickets(orderId);
  };
  kitchen.onReprint = (ticketId, actor) => {
    const orderId = db.value<string>('SELECT order_id FROM order_tickets WHERE id = ?', ticketId);
    if (orderId) printing.enqueueOrderTickets(orderId, { reprint: true, ticketId, manual: true, createdBy: actor.userId });
  };
  cash.onSessionClosed = (sessionId) => {
    printing.printCashClose(sessionId, null);
    // Junto do fechamento sai o estoque do período do caixa: tinha, vendeu, entrou, ficou.
    try {
      printing.printStockDayForSession(sessionId, (from, to, label) => reports.stockDay(auth.ownerActor('Fechamento do caixa'), { from, to, label }));
    } catch (err) {
      ctx.log.warn('estoque do caixa não impresso', { error: err instanceof Error ? err.message : String(err) });
    }
    notifications.enqueueCashClosed(sessionId);
  };
  sales.onCompleted = ({ comandaId, orderId, printReceipt }, actor) => {
    // Liga/desliga lembrados: ticket e comprovante da venda rápida.
    const sw = printing.switches();
    const tickets = sw.quickTicket ? printing.enqueuePickupTicket(orderId, { createdBy: actor.userId }).length : 0;
    if (printReceipt ?? sw.quickReceipt) {
      try {
        printing.printBill(actor, comandaId);
      } catch (err) {
        // Sem impressora de contas a venda continua válida; só não sai o comprovante.
        ctx.log.warn('comprovante da venda rápida não impresso', { error: (err as Error).message });
      }
    }
    return tickets;
  };

  // Comandos do painel online: aplicados pelo proprietário (nome de quem enviou no histórico).
  const remote = (payload: unknown) => {
    const name = typeof (payload as { registeredByName?: unknown })?.registeredByName === 'string' ? String((payload as { registeredByName: string }).registeredByName) : '';
    return auth.ownerActor(name);
  };
  sync.register('comanda.open', (commandId, payload) => {
    const input = remoteComandaOpenSchema.parse(payload);
    const c = comandas.open(remote(payload), { ...input, clientRequestId: commandId });
    return { status: 'applied', message: `Comanda ${c.displayNumber ?? c.number} aberta.`, comandaId: c.id };
  });
  sync.register('order.create', (commandId, payload) => {
    const input = remoteOrderSchema.parse(payload);
    const o = comandas.createOrder(remote(payload), { comandaId: input.comandaId, clientRequestId: commandId, items: input.items, notes: null });
    return { status: 'applied', message: `Pedido ${o.number} lançado na comanda ${o.comandaDisplayNumber ?? o.comandaNumber}.`, orderId: o.id };
  });
  sync.register('comanda_item.cancel', (_commandId, payload) => {
    const input = remoteItemCancelSchema.parse(payload);
    // Apagar pela Lixeira (com a tranca) manda a senha; confere antes de mexer.
    if (input.pin !== undefined && input.pin !== settings.operation().deletePin) {
      return { status: 'rejected', message: 'Senha da lixeira incorreta.' };
    }
    comandas.cancelItem(remote(payload), input.itemId, { reason: input.reason, returnToStock: input.returnToStock });
    return {
      status: 'applied',
      message: input.returnToStock ? 'Item tirado da comanda (estoque devolvido).' : 'Item apagado — consumo/cortesia (estoque mantido baixado).',
    };
  });
  sync.register('cash.open', (_commandId, payload) => {
    const input = remoteCashOpenSchema.parse(payload);
    const s = cash.open(remote(payload), input);
    return { status: 'applied', message: `Caixa ${s.number} aberto.`, sessionId: s.id };
  });
  sync.register('cash.close', (_commandId, payload) => {
    const input = remoteCashCloseSchema.parse(payload);
    cash.close(remote(payload), input);
    return { status: 'applied', message: 'Caixa fechado.' };
  });
  sync.register('cash.movement', (commandId, payload) => {
    const input = remoteCashMovementSchema.parse(payload);
    // O id do comando serve de chave: se o PC receber duas vezes, lança uma só.
    const r = cash.movement(remote(payload), { ...input, clientRequestId: commandId });
    const [what, a] = input.type === 'withdrawal' ? ['Sangria', 'a'] : ['Suprimento', 'o'];
    return { status: 'applied', message: r.duplicate ? `${what} já estava registrad${a}.` : `${what} de ${formatBRL(input.amountCents)} registrad${a} (${input.reason}).` };
  });
  sync.register('user.remove', (_commandId, payload) => {
    const input = remoteUserRemoveSchema.parse(payload);
    const u = users.remove(remote(payload), input.userId);
    return { status: 'applied', message: `${u.name} excluído(a).` };
  });
  sync.register('comanda.discount', (_commandId, payload) => {
    const input = remoteDiscountSchema.parse(payload);
    const c = comandas.applyDiscount(remote(payload), input.comandaId, input.discountCents, input.reason);
    return {
      status: 'applied',
      message: input.discountCents ? `Desconto de ${formatBRL(input.discountCents)} na ${c.label} (fica ${formatBRL(c.total)}).` : `Desconto tirado da ${c.label}.`,
    };
  });
  // Encerrar pelo painel: recebe o que falta e encerra. Se a comanda mudou desde que o
  // proprietário viu (item novo, outro pagamento), nada é feito e ele confere de novo.
  sync.register('comanda.close', (_commandId, payload) => {
    const input = remoteComandaCloseSchema.parse(payload);
    const actor = remote(payload);
    const before = comandas.detail(actor, input.comandaId);
    const sent = input.payments.reduce((a, p) => a + p.amountCents, 0);
    const due = before.kind === 'staff' ? 0 : Math.max(0, before.remaining);
    if (before.status !== 'open') return { status: 'rejected', message: `A ${before.label} já foi ${before.status === 'canceled' ? 'cancelada' : 'encerrada'}.` };
    if (sent !== due) {
      return { status: 'conflict', message: `A ${before.label} mudou: falta ${formatBRL(due)}, não ${formatBRL(sent)}. Confira e envie de novo.` };
    }
    for (const p of input.payments) cash.pay(actor, { comandaId: input.comandaId, method: p.method, amountCents: p.amountCents, clientRequestId: ctx.id() });
    const version = Number(db.value('SELECT version FROM comandas WHERE id = ?', input.comandaId));
    const c = comandas.close(actor, input.comandaId, { expectedVersion: version });
    const how = input.payments.map((p) => `${PAYMENT_METHODS[p.method]} ${formatBRL(p.amountCents)}`).join(' + ');
    return { status: 'applied', message: `${before.label} encerrada${how ? ` (${how})` : ''}. Total ${formatBRL(c.total)}.` };
  });
  // Estoque e produtos pelo painel: entrada, contagem e alteração rápida (preços, mínimo).
  const stockOf = (productId: string) => db.get<{ name: string; stock_qty: number; measure: 'unit' | 'volume' | 'mass' }>('SELECT name, stock_qty, measure FROM products WHERE id = ?', productId);
  sync.register('stock.entry', (_commandId, payload) => {
    const input = remoteStockEntrySchema.parse(payload);
    stock.purchase(remote(payload), {
      invoiceNumber: input.invoiceNumber, notes: 'Pelo painel online',
      items: [{ productId: input.productId, qty: input.qty, totalCostCents: input.totalCostCents }],
    });
    const p = stockOf(input.productId)!;
    return { status: 'applied', message: `Entrada de ${formatQty(input.qty, p.measure)} de ${p.name} (${formatBRL(input.totalCostCents)}). Saldo: ${formatQty(p.stock_qty, p.measure)}.` };
  });
  sync.register('stock.adjust', (_commandId, payload) => {
    const before = stockOf(String((payload as { productId?: unknown }).productId ?? ''));
    stock.adjust(remote(payload), payload);
    const p = stockOf(String((payload as { productId: string }).productId))!;
    return { status: 'applied', message: `Saldo de ${p.name} corrigido: ${formatQty(before?.stock_qty ?? 0, p.measure)} → ${formatQty(p.stock_qty, p.measure)}.` };
  });
  sync.register('product.update', (_commandId, payload) => {
    const r = catalog.quickUpdate(remote(payload), payload);
    const parts = [
      ...r.prices.map((x) => `${x.name} ${formatBRL(x.from)} → ${formatBRL(x.to)}`),
      ...(r.minStock ? [`mínimo ${formatQty(r.minStock.from, r.measure)} → ${formatQty(r.minStock.to, r.measure)}`] : []),
    ];
    return { status: 'applied', message: parts.length ? `${r.name}: ${parts.join(' · ')}.` : `${r.name}: nada mudou.` };
  });
  for (const [type, approve] of [['discount.approve', true], ['discount.reject', false]] as const) {
    sync.register(type, (_commandId, payload) => {
      const input = remoteDiscountDecisionSchema.parse(payload);
      const r = comandas.decideDiscount(remote(payload), input.requestId, approve, input.note);
      return { status: r.applied ? 'applied' : 'rejected', message: r.message };
    });
  }
  sync.register('product.set_active', (_commandId, payload) => {
    const input = remoteProductActiveSchema.parse(payload);
    const p = catalog.setActive(remote(payload), input.productId, input.active);
    return { status: 'applied', message: input.active ? `${p.name} voltou à venda.` : `${p.name} saiu da venda.` };
  });

  let kitchenSweep: NodeJS.Timeout | null = null;
  return {
    ctx, db, settings, auth, users, catalog, stock, comandas, cash, sales, admin, kitchen, losses, hookah, printing, tv, tvMedia, notifications, sync,
    network, reports, attachments, setup, imports, reset,
    startWorkers() {
      printing.start();
      kitchenSweep = setInterval(() => kitchen.sweepReady(), 30_000);
      kitchenSweep.unref?.();
      notifications.start();
      sync.start();
      network.start();
      void tv.detectTts();
    },
    stopWorkers() {
      printing.stop();
      if (kitchenSweep) clearInterval(kitchenSweep);
      notifications.stop();
      sync.stop();
      network.stop();
    },
    close() {
      this.stopWorkers();
      db.close();
    },
  };
}
