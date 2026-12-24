'use client';
import { formatBRL } from '@rupbar/core';
import { CircleAlert, CircleCheck, Minus, Plus, Search, Send, Trash2, X } from 'lucide-react';
import { useActionState, useEffect, useMemo, useState } from 'react';
import { cancelItem, launchItems, type ActionState } from '../acoes';

export interface SaleChoice {
  id: string;
  name: string;
  priceDeltaCents: number;
}
export interface SaleGroup {
  id: string;
  name: string;
  /** Quantas unidades o combo pede (ex.: 4 energéticos); podem ser de sabores diferentes. */
  quantity: number;
  choices: SaleChoice[];
}
export interface SaleOption {
  presentationId: string;
  name: string;
  category: string;
  priceCents: number;
  /** Escolhas pedidas ao lançar (energético, gelo…), como no PC. */
  groups?: SaleGroup[];
}
interface PickedOption {
  groupId: string;
  choiceId: string;
  quantity: number;
  label: string;
  priceDeltaCents: number;
}
interface Line {
  key: string;
  item: SaleOption;
  quantity: number;
  options: PickedOption[];
}
type Counts = Record<string, Record<string, number>>;

const unitPrice = (l: Line) => l.item.priceCents + l.options.reduce((a, o) => a + o.priceDeltaCents * o.quantity, 0);
const optionsText = (opts: PickedOption[]) => opts.map((o) => o.label).join(' · ');

/** Toque num sabor: o 1º enche o grupo; com o grupo cheio, passa uma unidade do sabor que tem mais. */
export function tapChoice(counts: Record<string, number>, choiceId: string, n: number): Record<string, number> {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (n === 1) return { [choiceId]: 1 };
  if (total === 0) return { [choiceId]: n };
  const next = { ...counts };
  if (total < n) {
    next[choiceId] = (next[choiceId] ?? 0) + 1;
    return next;
  }
  const donor = Object.entries(next).filter(([id]) => id !== choiceId).sort((a, b) => b[1] - a[1])[0];
  if (!donor) return next;
  next[donor[0]] = donor[1] - 1;
  if (next[donor[0]] === 0) delete next[donor[0]];
  next[choiceId] = (next[choiceId] ?? 0) + 1;
  return next;
}

/** Lançar itens numa comanda pelo painel: busca, escolhas do combo, quantidade e envio para o PC do bar. */
export function ItemLauncher({ comandaId, comandaLabel, options }: { comandaId: string; comandaLabel: string; options: SaleOption[] }) {
  const [state, action, busy] = useActionState<ActionState | null, FormData>(launchItems, null);
  const [q, setQ] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [choosing, setChoosing] = useState<{ item: SaleOption; counts: Counts } | null>(null);
  useEffect(() => {
    if (state?.ok) setLines([]);
  }, [state]);
  const term = q.trim().toLocaleLowerCase('pt-BR');
  const found = useMemo(() => (term ? options.filter((o) => `${o.name} ${o.category}`.toLocaleLowerCase('pt-BR').includes(term)) : options).slice(0, 40), [options, term]);
  const total = lines.reduce((a, l) => a + unitPrice(l) * l.quantity, 0);
  const count = lines.reduce((a, l) => a + l.quantity, 0);

  const addLine = (item: SaleOption, opts: PickedOption[], n = 1) => {
    const key = `${item.presentationId}|${opts.map((o) => `${o.choiceId}x${o.quantity}`).join(',')}`;
    setLines((ls) => {
      const found = ls.find((l) => l.key === key);
      if (found) return ls.map((l) => (l.key === key ? { ...l, quantity: Math.min(99, l.quantity + n) } : l));
      return [...ls, { key, item, quantity: n, options: opts }];
    });
  };
  const change = (key: string, n: number) => setLines((ls) => ls.flatMap((l) => {
    if (l.key !== key) return [l];
    const quantity = Math.min(99, l.quantity + n);
    return quantity > 0 ? [{ ...l, quantity }] : [];
  }));
  const pick = (item: SaleOption) => {
    if (item.groups?.length) setChoosing({ item, counts: {} });
    else addLine(item, []);
  };

  const groups = choosing?.item.groups ?? [];
  const totalOf = (gid: string) => Object.values(choosing?.counts[gid] ?? {}).reduce((a, b) => a + b, 0);
  const missing = groups.map((g) => ({ g, left: g.quantity - totalOf(g.id) })).find((x) => x.left > 0);
  const chosenPrice = choosing
    ? choosing.item.priceCents + groups.reduce((a, g) => a + g.choices.reduce((b, c) => b + c.priceDeltaCents * (choosing.counts[g.id]?.[c.id] ?? 0), 0), 0)
    : 0;
  const confirm = () => {
    if (!choosing || missing) return;
    const opts: PickedOption[] = groups.flatMap((g) => g.choices.filter((c) => choosing.counts[g.id]?.[c.id]).map((c) => {
      const n = choosing.counts[g.id]![c.id]!;
      return { groupId: g.id, choiceId: c.id, quantity: n, label: g.quantity > 1 ? `${n}× ${c.name}` : c.name, priceDeltaCents: c.priceDeltaCents };
    }));
    addLine(choosing.item, opts);
    setChoosing(null);
  };

  return (
    <form action={action} className="stack launcher">
      <input type="hidden" name="comandaId" value={comandaId} />
      <input type="hidden" name="comandaLabel" value={comandaLabel} />
      <input
        type="hidden"
        name="items"
        value={JSON.stringify(lines.map((l) => ({
          presentationId: l.item.presentationId, quantity: l.quantity,
          name: l.options.length ? `${l.item.name} (${optionsText(l.options)})` : l.item.name,
          options: l.options.map((o) => ({ groupId: o.groupId, choiceId: o.choiceId, quantity: o.quantity })),
        })))}
      />
      <div className="input-icon">
        <Search size={16} aria-hidden="true" />
        <input className="input" placeholder="Buscar produto (ex.: heineken, dose, combo)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar produto para lançar" />
      </div>
      {choosing ? (
        <div className="launcher-chooser" role="group" aria-label={`Escolhas de ${choosing.item.name}`}>
          <div className="launcher-chooser-head">
            <span className="strong">{choosing.item.name}</span>
            <button type="button" className="btn ghost small icon" onClick={() => setChoosing(null)} aria-label="Fechar escolhas"><X size={14} /></button>
          </div>
          {groups.map((g) => {
            const got = totalOf(g.id);
            return (
              <fieldset key={g.id} className="launcher-group">
                <legend>
                  <span className="strong">{g.name}</span>
                  <span className={`badge ${got === g.quantity ? 'green' : 'orange'}`}>{got}/{g.quantity}</span>
                  {g.quantity > 1 && <span className="tiny muted">toque em outro sabor para misturar</span>}
                </legend>
                <div className="launcher-choices">
                  {g.choices.map((c) => {
                    const n = choosing.counts[g.id]?.[c.id] ?? 0;
                    return (
                      <div key={c.id} className={`launcher-choice ${n ? 'on' : ''}`}>
                        <button
                          type="button"
                          className="launcher-choice-main"
                          aria-pressed={n > 0}
                          onClick={() => setChoosing((x) => x && { ...x, counts: { ...x.counts, [g.id]: tapChoice(x.counts[g.id] ?? {}, c.id, g.quantity) } })}
                        >
                          <span>{c.name}</span>
                          {c.priceDeltaCents > 0 && <span className="tiny">+{formatBRL(c.priceDeltaCents)}</span>}
                          {n > 0 && g.quantity > 1 && <span className="launcher-choice-count">{n}×</span>}
                        </button>
                        {n > 0 && g.quantity > 1 && (
                          <button
                            type="button"
                            className="launcher-choice-minus"
                            aria-label={`Tirar um ${c.name}`}
                            onClick={() => setChoosing((x) => {
                              if (!x) return x;
                              const cur = { ...(x.counts[g.id] ?? {}) };
                              cur[c.id] = (cur[c.id] ?? 0) - 1;
                              if (cur[c.id]! <= 0) delete cur[c.id];
                              return { ...x, counts: { ...x.counts, [g.id]: cur } };
                            })}
                          >
                            <Minus size={13} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
          <button type="button" className="btn primary block" disabled={!!missing} onClick={confirm}>
            {missing ? `${missing.left === 1 ? 'Falta 1' : `Faltam ${missing.left}`} em ${missing.g.name}` : <><Plus size={16} aria-hidden="true" /> Adicionar {formatBRL(chosenPrice)}</>}
          </button>
        </div>
      ) : (
        <ul className="launcher-results" aria-label="Produtos">
          {found.map((o) => (
            <li key={o.presentationId}>
              <button type="button" className="launcher-option" onClick={() => pick(o)} aria-label={`Adicionar ${o.name}`}>
                <span className="grow">
                  <span className="strong">{o.name}</span>
                  <span className="tiny muted">{o.groups?.length ? `${o.category} · escolher ${o.groups.map((g) => g.name).join(' e ')}` : o.category}</span>
                </span>
                <span className="num small">{formatBRL(o.priceCents)}</span>
                <Plus size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
          {!found.length && <li className="tiny muted">Nada encontrado.</li>}
        </ul>
      )}
      {lines.length > 0 && (
        <ul className="list launcher-picked" aria-label="Itens a lançar">
          {lines.map((l) => (
            <li key={l.key} className="list-item">
              <div className="launcher-stepper">
                <button type="button" className="btn ghost small icon" onClick={() => change(l.key, -1)} aria-label={`Menos ${l.item.name}`}><Minus size={14} /></button>
                <span className="num strong">{l.quantity}</span>
                <button type="button" className="btn ghost small icon" onClick={() => change(l.key, 1)} aria-label={`Mais ${l.item.name}`}><Plus size={14} /></button>
              </div>
              <span className="grow small">
                {l.item.name}
                {l.options.length > 0 && (
                  <span className="launcher-chips" aria-label={optionsText(l.options)}>
                    {l.options.map((o) => <span key={o.choiceId} className="launcher-chip">{o.label}</span>)}
                  </span>
                )}
              </span>
              <span className="num small">{formatBRL(unitPrice(l) * l.quantity)}</span>
              <button type="button" className="btn ghost small icon" onClick={() => change(l.key, -99)} aria-label={`Tirar ${l.item.name}`}><Trash2 size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      <button className="btn primary large block" type="submit" disabled={busy || !lines.length || !!choosing}>
        {busy ? <span className="spinner" aria-hidden="true" /> : <Send size={17} aria-hidden="true" />}
        {busy ? 'Enviando…' : lines.length ? `Lançar ${count} item(ns) · ${formatBRL(total)}` : 'Escolha os itens'}
      </button>
      {state && (
        <div className={`banner ${state.ok ? 'success' : 'danger'}`} role={state.ok ? 'status' : 'alert'}>
          <span className="banner-icon" aria-hidden="true">{state.ok ? <CircleCheck size={18} /> : <CircleAlert size={18} />}</span>
          <span>{state.message}</span>
        </div>
      )}
    </form>
  );
}

/** Tirar um item da comanda: pede o motivo e envia para o PC do bar. */
export function CancelItemButton({ itemId, itemLabel }: { itemId: string; itemLabel: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, busy] = useActionState<ActionState | null, FormData>(cancelItem, null);
  if (state?.ok) return <span className="tiny muted">Enviado</span>;
  if (!open) {
    return <button type="button" className="btn ghost small" onClick={() => setOpen(true)} aria-label={`Tirar ${itemLabel}`}>Tirar</button>;
  }
  return (
    <form action={action} className="cancel-item">
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="itemLabel" value={itemLabel} />
      <input className="input" name="reason" placeholder="Motivo (ex.: lançado errado)" autoFocus aria-label={`Motivo para tirar ${itemLabel}`} required minLength={3} maxLength={200} />
      <button className="btn danger small" type="submit" disabled={busy}>{busy ? <span className="spinner" aria-hidden="true" /> : 'Tirar'}</button>
      <button type="button" className="btn ghost small icon" onClick={() => setOpen(false)} aria-label="Cancelar"><X size={14} /></button>
      {state && !state.ok && <span className="tiny danger-text">{state.message}</span>}
    </form>
  );
}
