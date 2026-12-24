import { presentationSuffix } from '@rupbar/core';
import { Check, Flame, Minus, Plus, Search, SplitSquareHorizontal, StickyNote, Trash2, X } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatBRL } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { useRealtime } from '../lib/realtime';
import { useBarcodeScanner } from '../lib/scanner';
import '../styles/menu.css';
import { Button, Empty, ErrorBox, Input, Loading, Modal, useToast } from './ui';

export interface MenuItem {
  presentationId: string;
  presentationName: string;
  priceCents: number;
  productId: string;
  productName: string;
  description: string | null;
  photoUrl: string | null;
  categoryId: string;
  station: string;
  /** Código de barras e código interno do produto (leitor no caixa). */
  barcode?: string | null;
  code?: string | null;
  available: number | null;
  soldOut: boolean;
  /** Escolhas pedidas ao tocar (sabor, energético, gelo…), na ordem. */
  optionGroupIds?: string[];
  /** Combos: quantas unidades da opção escolhida vão (5 gelos, 4 latas). */
  optionQty?: Record<string, number>;
  /** Meio a meio: as porções que podem ser metade (cobra a mais cara). */
  halfParts?: { presentationId: string; name: string; presentationName: string; priceCents: number; soldOut: boolean }[];
}
export interface OptionGroup {
  id: string;
  name: string;
  required: boolean;
  /** Metade do meio a meio: a opção mostra o preço da porção (não um acréscimo). */
  half?: boolean;
  choices: { id: string; name: string; priceDeltaCents: number; soldOut: boolean }[];
}
export interface Menu {
  categories: { id: string; name: string }[];
  items: MenuItem[];
  popular?: string[];
  optionGroups?: Record<string, OptionGroup>;
}
/** Opção escolhida num item do carrinho. */
export interface CartOption {
  groupId: string;
  choiceId: string;
  choice: string;
  priceDeltaCents: number;
  /** Metade do meio a meio: priceDeltaCents é o preço da porção inteira. */
  half?: boolean;
  /** Combo dividido entre sabores (2 de coco + 2 de maracujá): unidades desta opção. */
  quantity?: number;
}
export interface CartLine {
  /** Produto + escolhas: o mesmo drink com energéticos diferentes vira linhas diferentes. */
  key: string;
  item: MenuItem;
  options: CartOption[];
  quantity: number;
  notes: string;
}

export const lineKey = (item: MenuItem, options: CartOption[]) => [item.presentationId, ...options.map((o) => (o.quantity ? `${o.choiceId}x${o.quantity}` : o.choiceId))].join('|');
/** Preço da linha: meio a meio cobra a metade mais cara; as outras escolhas somam. */
export const unitPriceOf = (l: Pick<CartLine, 'item' | 'options'>) => {
  const halves = l.options.filter((o) => o.half).map((o) => o.priceDeltaCents);
  const base = halves.length ? Math.max(l.item.priceCents, ...halves) : l.item.priceCents;
  return base + l.options.filter((o) => !o.half).reduce((a, o) => a + o.priceDeltaCents, 0);
};
/**
 * Menor preço possível: meio a meio com as duas metades mais baratas e, nas
 * escolhas obrigatórias, a opção mais barata (balde: a cerveja mais barata).
 */
export const fromPriceOf = (i: MenuItem, groups: OptionGroup[] = []) => {
  const base = i.halfParts?.length ? Math.max(i.priceCents, Math.min(...i.halfParts.map((h) => h.priceCents))) : i.priceCents;
  return base + groups
    .filter((g) => g.required && !g.half)
    .reduce((a, g) => {
      const prices = g.choices.filter((c) => !c.soldOut).map((c) => c.priceDeltaCents);
      return a + (prices.length ? Math.min(...prices) : 0) * (i.optionQty?.[g.id] ?? 1);
    }, 0);
};

/** Comida (cozinha) pode ser pedida meio a meio na hora: meia batata, meia polenta. */
export const canHalf = (i: MenuItem) => i.station === 'kitchen' && !i.halfParts?.length;

/** Linha "Meio a meio": cobra a metade mais cara e baixa metade de cada no servidor. */
export function halfLine(a: MenuItem, b: MenuItem): { item: MenuItem; options: CartOption[] } {
  const main = b.priceCents > a.priceCents ? b : a;
  const half = (i: MenuItem, n: number): CartOption => ({ groupId: `half:${n}`, choiceId: i.presentationId, choice: `½ ${itemLabel(i).replace(' · ', ' ')}`, priceDeltaCents: i.priceCents, half: true });
  return {
    item: { ...main, productName: 'Meio a meio', presentationName: 'Unidade', available: null, optionGroupIds: [], halfParts: undefined },
    options: [half(a, 1), half(b, 2)],
  };
}

/** As duas metades do meio a meio viram dois grupos de escolha: 1ª e 2ª metade. */
export const halfGroups = (i: MenuItem): OptionGroup[] => (i.halfParts?.length
  ? [1, 2].map((n) => ({
      id: `half:${n}`, name: `${n}ª metade`, required: true, half: true,
      choices: i.halfParts!.map((h) => ({ id: h.presentationId, name: h.name, priceDeltaCents: h.priceCents, soldOut: h.soldOut })),
    }))
  : []);
export const optionsLabel = (options: CartOption[]) => options.map((o) => o.choice).join(' · ');

export const itemLabel = (i: { productName: string; presentationName: string }) =>
  presentationSuffix(i.productName, i.presentationName) ? `${i.productName} · ${i.presentationName}` : i.productName;

/**
 * Carrinho com identificador de envio estável: enquanto o conteúdo não muda,
 * reenviar (toque duplo, queda de rede) usa o mesmo id e não duplica nada.
 */
export function useCart() {
  const toast = useToast();
  const [lines, setLines] = useState<CartLine[]>([]);
  const requestKey = useRef<string | null>(null);
  /** Soma `delta` à linha do produto com estas escolhas (cria a linha se preciso). */
  const add = useCallback((item: MenuItem, delta: number, options: CartOption[] = []) => {
    requestKey.current = null;
    const key = lineKey(item, options);
    setLines((c) => {
      const line = c.find((l) => l.key === key);
      if (!line) return delta > 0 ? [...c, { key, item, options, quantity: delta, notes: '' }] : c;
      const quantity = Math.min(99, line.quantity + delta);
      const sameProduct = c.filter((l) => l.item.presentationId === item.presentationId).reduce((a, l) => a + l.quantity, 0) + delta;
      if (item.available !== null && delta > 0 && sameProduct > item.available) {
        toast.error(`Estoque disponível: ${item.available}`);
        return c;
      }
      return quantity <= 0 ? c.filter((l) => l !== line) : c.map((l) => (l === line ? { ...l, quantity } : l));
    });
  }, [toast]);
  /** Muda a quantidade de uma linha do carrinho (+1, −1, −tudo). */
  const changeLine = useCallback((key: string, delta: number) => {
    requestKey.current = null;
    setLines((c) => c.flatMap((l) => {
      if (l.key !== key) return [l];
      const quantity = Math.min(99, l.quantity + delta);
      return quantity <= 0 ? [] : [{ ...l, quantity }];
    }));
  }, []);
  /** Tira 1 do produto (a última linha dele), pelo "−" do bloco do cardápio. */
  const removeOne = useCallback((presentationId: string) => {
    requestKey.current = null;
    setLines((c) => {
      const idx = c.map((l) => (l.options.some((o) => o.half) ? '' : l.item.presentationId)).lastIndexOf(presentationId);
      if (idx < 0) return c;
      const l = c[idx]!;
      return l.quantity <= 1 ? c.filter((_, i) => i !== idx) : c.map((x, i) => (i === idx ? { ...x, quantity: x.quantity - 1 } : x));
    });
  }, []);
  const setNotes = useCallback((key: string, notes: string) => {
    requestKey.current = null;
    setLines((c) => c.map((l) => (l.key === key ? { ...l, notes } : l)));
  }, []);
  const clear = useCallback(() => {
    requestKey.current = null;
    setLines([]);
  }, []);
  const total = lines.reduce((a, l) => a + l.quantity * unitPriceOf(l), 0);
  const count = lines.reduce((a, l) => a + l.quantity, 0);
  const isHalf = (l: CartLine) => l.options.some((o) => o.half);
  const qtyOf = (id: string) => lines.filter((l) => l.item.presentationId === id && !isHalf(l)).reduce((a, l) => a + l.quantity, 0);
  const payload = () => lines.map((l) => ({
    presentationId: l.item.presentationId, quantity: l.quantity, notes: l.notes || null,
    options: l.options.filter((o) => !o.half).map((o) => (o.quantity ? { groupId: o.groupId, choiceId: o.choiceId, quantity: o.quantity } : { groupId: o.groupId, choiceId: o.choiceId })),
    halves: l.options.filter((o) => o.half).map((o) => o.choiceId),
  }));
  return { lines, add, changeLine, removeOne, setNotes, clear, total, count, qtyOf, payload, requestKey };
}
export type Cart = ReturnType<typeof useCart>;

/** Cardápio em blocos grandes (toque para somar), com busca, categorias e mais vendidos. */
export function MenuPicker({ cart, compact, autoFocus }: { cart: Cart; compact?: boolean; autoFocus?: boolean }) {
  const toast = useToast();
  const { data: menu, error, reload } = useLoad(() => api.get<Menu>('/api/menu'));
  useRealtime('stock.changed', () => void reload());
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  /** Meio a meio na hora: null = desligado; { first } = esperando as metades. */
  const [halving, setHalving] = useState<{ first: MenuItem | null } | null>(null);
  const groupsOf = (item: MenuItem) => [...halfGroups(item), ...(item.optionGroupIds ?? []).map((g) => menu?.optionGroups?.[g]).filter((g): g is OptionGroup => !!g)];
  /** Toque no produto: com escolhas (sabor, energético, gelo), abre a escolha; sem, soma 1. */
  const pick = (item: MenuItem) => {
    if (halving) {
      if (!halving.first) return setHalving({ first: item });
      const { item: line, options } = halfLine(halving.first, item);
      cart.add(line, 1, options);
      toast.success(`+1 meio a meio: ${options.map((o) => o.choice).join(' + ')}`);
      return setHalving(null);
    }
    if (groupsOf(item).length) setChoosing(item);
    else cart.add(item, 1);
  };

  /** Produto pelo código de barras ou código interno (o disponível primeiro). */
  const findByCode = (raw: string): MenuItem | null => {
    const code = raw.trim();
    if (!menu || !code) return null;
    const matches = menu.items.filter((i) => i.barcode === code || (!!i.code && i.code === code));
    return matches.find((i) => !i.soldOut) ?? matches[0] ?? null;
  };
  const addScanned = (item: MenuItem) => {
    if (item.soldOut) return toast.error(`${itemLabel(item)} está esgotado.`);
    if (groupsOf(item).length) return setChoosing(item);
    cart.add(item, 1);
    toast.success(`+1 ${itemLabel(item)}`);
  };
  // Leitor de código de barras: bipar o produto adiciona 1. Ticket de pedido (RB…) fica para a conferência.
  useBarcodeScanner((code) => {
    if (!menu || /^RB\d/i.test(code)) return false;
    const item = findByCode(code);
    if (item) addScanned(item);
    else toast.error(`Código ${code} não cadastrado. Cadastre em Produtos → Código de barras.`);
    return true;
  }, !!menu);
  const popular = menu?.popular ?? [];
  const [cat, setCat] = useState<string>('all');
  const [q, setQ] = useState('');
  const effectiveCat = cat === 'popular' && popular.length === 0 ? 'all' : cat;

  const items = useMemo(() => {
    if (!menu) return [];
    const term = q.trim().toLowerCase();
    if (term) return menu.items.filter((i) => `${i.productName} ${i.presentationName}`.toLowerCase().includes(term) || i.barcode === q.trim() || (!!i.code && i.code === q.trim()));
    if (effectiveCat === 'popular') {
      const order = new Map(popular.map((id, n) => [id, n]));
      return menu.items.filter((i) => order.has(i.presentationId)).sort((a, b) => order.get(a.presentationId)! - order.get(b.presentationId)!);
    }
    return menu.items.filter((i) => effectiveCat === 'all' || i.categoryId === effectiveCat);
  }, [menu, effectiveCat, q, popular]);
  const shown = halving ? items.filter(canHalf) : items;
  const hasFood = !!menu?.items.some(canHalf);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!menu) return <Loading />;
  const cats = menu.categories.filter((c) => menu.items.some((i) => i.categoryId === c.id));

  return (
    <div className={`menu-picker ${compact ? 'compact' : ''}`}>
      <div className="menu-search input-group">
        <Search size={17} className="prefix" />
        <Input
          placeholder="Buscar produto ou bipar o código…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} aria-label="Buscar produto"
          onKeyDown={(e) => {
            // Código digitado (ou leitor lento) + Enter: adiciona direto.
            if (e.key !== 'Enter') return;
            const item = findByCode(q);
            if (!item) return;
            e.preventDefault();
            addScanned(item);
            setQ('');
          }}
        />
        {q && <button type="button" className="menu-search-clear" aria-label="Limpar busca" onClick={() => setQ('')}><X size={16} /></button>}
      </div>
      {!q && (
        <div className="scroll-x menu-cats" role="tablist" aria-label="Categorias">
          {popular.length > 0 && (
            <button type="button" role="tab" aria-selected={effectiveCat === 'popular'} className={`chip ${effectiveCat === 'popular' ? 'active' : ''}`} onClick={() => setCat('popular')}>
              <Flame size={14} /> Mais pedidos
            </button>
          )}
          <button type="button" role="tab" aria-selected={effectiveCat === 'all'} className={`chip ${effectiveCat === 'all' ? 'active' : ''}`} onClick={() => setCat('all')}>Todos</button>
          {cats.map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={effectiveCat === c.id} className={`chip ${effectiveCat === c.id ? 'active' : ''}`} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
          {hasFood && (
            <button type="button" aria-pressed={!!halving} className={`chip half-chip ${halving ? 'active' : ''}`} onClick={() => setHalving(halving ? null : { first: null })}>
              <SplitSquareHorizontal size={14} /> Meio a meio
            </button>
          )}
        </div>
      )}
      {halving && (
        <div className="half-banner pop-in" role="status">
          <SplitSquareHorizontal size={18} />
          <span className="grow">
            {halving.first ? <>1ª metade: <strong>{itemLabel(halving.first)}</strong>. Toque na 2ª metade.</> : <>Meio a meio: toque na <strong>1ª metade</strong>. Cobra a porção mais cara.</>}
          </span>
          <Button size="small" variant="plain" onClick={() => setHalving(null)}>Cancelar</Button>
        </div>
      )}
      <div className="menu-grid">
        {shown.length === 0 && <Empty title="Nada encontrado">{halving ? 'Meio a meio é só para comida (porções da cozinha).' : 'Tente outro nome ou categoria.'}</Empty>}
        {shown.map((i) => {
          const n = cart.qtyOf(i.presentationId);
          return (
            <div key={i.presentationId} className={`menu-tile ${n ? 'in-cart' : ''} ${i.soldOut ? 'sold-out' : ''} ${halving?.first?.presentationId === i.presentationId ? 'half-first' : ''}`}>
              <button
                type="button"
                className="menu-tile-main"
                disabled={i.soldOut}
                onClick={() => pick(i)}
                aria-label={`Adicionar ${itemLabel(i)} (${formatBRL(fromPriceOf(i, groupsOf(i)))})`}
              >
                {i.photoUrl && <img className="menu-tile-photo" src={i.photoUrl} alt="" loading="lazy" />}
                <span className="menu-tile-name">{i.productName}</span>
                {presentationSuffix(i.productName, i.presentationName) && <span className="menu-tile-pres">{i.presentationName}</span>}
                <span className="menu-tile-price num">{groupsOf(i).length ? 'a partir de ' : ''}{formatBRL(fromPriceOf(i, groupsOf(i)))}</span>
                {i.soldOut ? <span className="menu-tile-flag danger">Esgotado</span> : i.available !== null && i.available <= 5 ? <span className="menu-tile-flag">restam {i.available}</span> : null}
              </button>
              {n > 0 && (
                <>
                  <span className="menu-tile-qty pop-in" aria-hidden>{n}</span>
                  <button type="button" className="menu-tile-minus" aria-label={`Tirar um ${itemLabel(i)}`} onClick={() => cart.removeOne(i.presentationId)}><Minus size={16} /></button>
                </>
              )}
            </div>
          );
        })}
      </div>
      {choosing && (
        <OptionChooser
          item={choosing}
          groups={groupsOf(choosing)}
          onClose={() => setChoosing(null)}
          onAdd={(options) => {
            cart.add(choosing, 1, options);
            setChoosing(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Escolhas do item (ex.: sabor do gin → energético → gelo): toque numa opção
 * de cada grupo. Opção única disponível já vem marcada; esgotadas não entram.
 * Nos combos com várias unidades (4 gelos) dá para dividir entre sabores: o
 * primeiro toque leva todas; tocar em outro sabor passa uma unidade para ele;
 * o "−" tira uma.
 */
export function OptionChooser({ item, groups, onClose, onAdd }: {
  item: MenuItem; groups: OptionGroup[]; onClose: () => void; onAdd: (options: CartOption[]) => void;
}) {
  const qtyOf = (g: OptionGroup) => (g.half ? 1 : item.optionQty?.[g.id] ?? 1);
  /** Por grupo: opção → unidades escolhidas. */
  const [picked, setPicked] = useState<Record<string, Record<string, number>>>(() => {
    const init: Record<string, Record<string, number>> = {};
    for (const g of groups) {
      const available = g.choices.filter((c) => !c.soldOut);
      if (g.required && available.length === 1) init[g.id] = { [available[0]!.id]: qtyOf(g) };
    }
    return init;
  });
  const totalOf = (g: OptionGroup) => Object.values(picked[g.id] ?? {}).reduce((a, n) => a + n, 0);

  const tap = (g: OptionGroup, choiceId: string) => setPicked((p) => {
    const n = qtyOf(g);
    const cur = { ...(p[g.id] ?? {}) };
    const on = (cur[choiceId] ?? 0) > 0;
    if (n === 1) {
      if (on && !g.required) return { ...p, [g.id]: {} };
      return { ...p, [g.id]: { [choiceId]: 1 } };
    }
    const total = Object.values(cur).reduce((a, x) => a + x, 0);
    if (total === 0) return { ...p, [g.id]: { [choiceId]: n } }; // primeiro toque: todos do mesmo sabor
    if (total < n) cur[choiceId] = (cur[choiceId] ?? 0) + 1;
    else {
      // Cheio: passa uma unidade do sabor que tem mais para este.
      const from = Object.entries(cur).filter(([id, q]) => id !== choiceId && q > 0).sort((a, b) => b[1] - a[1])[0];
      if (!from) return p;
      cur[from[0]] = from[1] - 1;
      if (!cur[from[0]]) delete cur[from[0]];
      cur[choiceId] = (cur[choiceId] ?? 0) + 1;
    }
    return { ...p, [g.id]: cur };
  });
  const minus = (g: OptionGroup, choiceId: string) => setPicked((p) => {
    const cur = { ...(p[g.id] ?? {}) };
    cur[choiceId] = (cur[choiceId] ?? 0) - 1;
    if (cur[choiceId]! <= 0) delete cur[choiceId];
    return { ...p, [g.id]: cur };
  });

  const options: CartOption[] = groups.flatMap((g) => {
    const n = qtyOf(g);
    const entries = g.choices.map((c) => [c, picked[g.id]?.[c.id] ?? 0] as const).filter(([, q]) => q > 0);
    if (g.half) return entries.map(([c]) => ({ groupId: g.id, choiceId: c.id, choice: `½ ${c.name}`, priceDeltaCents: c.priceDeltaCents, half: true }));
    if (n === 1) return entries.map(([c]) => ({ groupId: g.id, choiceId: c.id, choice: c.name, priceDeltaCents: c.priceDeltaCents }));
    // Um sabor só: igual a antes (sem dividir). Vários: cada um com a sua quantidade.
    if (entries.length === 1 && entries[0]![1] === n) {
      const c = entries[0]![0];
      return [{ groupId: g.id, choiceId: c.id, choice: `${n}× ${c.name}`, priceDeltaCents: c.priceDeltaCents * n }];
    }
    return entries.map(([c, q]) => ({ groupId: g.id, choiceId: c.id, choice: `${q}× ${c.name}`, priceDeltaCents: c.priceDeltaCents * q, quantity: q }));
  });
  // Falta escolher: obrigatória sem a conta fechada, ou opcional começada pela metade.
  const missing = groups.filter((g) => {
    const t = totalOf(g);
    return g.required ? t !== qtyOf(g) : t > 0 && t !== qtyOf(g);
  });
  const price = unitPriceOf({ item, options });
  const missingLabel = (g: OptionGroup) => {
    const left = qtyOf(g) - totalOf(g);
    return qtyOf(g) > 1 && totalOf(g) > 0 ? `${left === 1 ? 'Falta 1' : `Faltam ${left}`} em ${g.name.toLocaleLowerCase('pt-BR')}` : `Escolha ${g.name.toLocaleLowerCase('pt-BR')}`;
  };
  return (
    <Modal
      title={itemLabel(item)}
      onClose={onClose}
      footer={<>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="primary" size="large" disabled={missing.length > 0} icon={<Plus size={18} />} onClick={() => onAdd(options)}>
          {missing.length ? missingLabel(missing[0]!) : `Adicionar ${formatBRL(price)}`}
        </Button>
      </>}
    >
      <div className="option-chooser stack">
        {groups.some((g) => g.half) && <p className="small muted">Meio a meio: cobra o preço da metade mais cara.</p>}
        {groups.map((g) => {
          const n = qtyOf(g);
          const multi = n > 1;
          const total = totalOf(g);
          return (
            <div key={g.id} className="option-group" role={multi ? 'group' : 'radiogroup'} aria-label={g.name}>
              <div className="option-group-title">
                <strong>{g.name}</strong>
                {multi && <span className="option-qty">{total}/{n}</span>}
                <span className="tiny muted">{multi ? 'toque em outro sabor para misturar' : g.required ? 'obrigatório' : 'opcional'}</span>
              </div>
              <div className="option-choices">
                {g.choices.map((c) => {
                  const q = picked[g.id]?.[c.id] ?? 0;
                  const on = q > 0;
                  return (
                    <div key={c.id} className="option-choice-wrap">
                      <button
                        type="button" role={multi ? undefined : 'radio'} aria-checked={multi ? undefined : on} aria-pressed={multi ? on : undefined}
                        disabled={c.soldOut && !on}
                        className={`option-choice ${on ? 'active' : ''}`}
                        onClick={() => tap(g, c.id)}
                      >
                        {on && (multi ? <span className="option-choice-count num">{q}×</span> : <Check size={16} />)}
                        <span className="option-choice-name">{c.name}</span>
                        {c.soldOut ? <span className="tiny danger-text">esgotado</span> : g.half ? <span className="option-choice-price num">{formatBRL(c.priceDeltaCents)}</span> : c.priceDeltaCents > 0 ? <span className="option-choice-price num">{item.priceCents > 0 ? '+' : ''}{formatBRL(c.priceDeltaCents * (multi ? Math.max(q, 1) : 1))}{multi && !on ? ' cada' : ''}</span> : null}
                      </button>
                      {multi && on && (
                        <button type="button" className="option-choice-minus" aria-label={`Tirar um ${c.name}`} onClick={() => minus(g, c.id)}>
                          <Minus size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/** Itens escolhidos, com quantidade e observação. */
export function CartLines({ cart, empty = 'Toque nos produtos para adicionar.' }: { cart: Cart; empty?: string }) {
  const [noteFor, setNoteFor] = useState<string | null>(null);
  if (!cart.lines.length) return <div className="cart-empty small muted">{empty}</div>;
  return (
    <div className="cart-lines">
      {cart.lines.map((l) => (
        <div key={l.key} className="cart-line pop-in">
          <div className="cart-line-head">
            <span className="cart-line-name" title={itemLabel(l.item)}>{itemLabel(l.item)}</span>
            <span className="num strong">{formatBRL(l.quantity * unitPriceOf(l))}</span>
          </div>
          {l.options.length > 0 && (
            <div className="cart-line-options" aria-label={optionsLabel(l.options)}>
              {l.options.map((o, i) => <span key={`${o.choiceId}-${i}`} className="cart-option-chip">{o.choice}</span>)}
            </div>
          )}
          <div className="row cart-line-actions">
            <div className="stepper small">
              <button type="button" aria-label="Menos" onClick={() => cart.changeLine(l.key, -1)}><Minus size={14} /></button>
              <span>{l.quantity}</span>
              <button type="button" aria-label="Mais" onClick={() => cart.add(l.item, 1, l.options)}><Plus size={14} /></button>
            </div>
            <span className="grow" />
            <Button size="small" variant="plain" icon={<StickyNote size={15} />} aria-label="Observação" onClick={() => setNoteFor(noteFor === l.key ? null : l.key)} />
            <Button size="small" variant="plain" icon={<Trash2 size={15} />} aria-label="Remover" onClick={() => cart.changeLine(l.key, -l.quantity)} />
          </div>
          {(noteFor === l.key || l.notes) && (
            <Input
              style={{ marginTop: 6 }}
              placeholder="Observação (ex.: sem cebola, bem gelada)"
              maxLength={140}
              value={l.notes}
              autoFocus={noteFor === l.key}
              onChange={(e) => cart.setNotes(l.key, e.target.value)}
            />
          )}
        </div>
      ))}
    </div>
  );
}
