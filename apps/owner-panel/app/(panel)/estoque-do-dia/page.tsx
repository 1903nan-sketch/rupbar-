import { stockQtyLabel, type StockDayRow } from '@rupbar/core';
import { ClipboardCheck, PackageSearch } from 'lucide-react';
import { Badge, Card, Empty, PageHeader, PeriodForm } from '@/components/ui';
import { currentEstablishment, periodFrom } from '@/lib/data';

export const metadata = { title: 'Estoque do dia' };

export default async function StockDayPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { sb, est } = await currentEstablishment();
  if (!est) return null;
  const p = periodFrom(params, 1);
  const { data, error } = await sb.rpc('rupbar_stock_day', { p_establishment_id: est.id, p_from: p.from, p_to: p.to });
  const rows = (data as StockDayRow[] | null) ?? [];
  const q = (r: StockDayRow, n: number, sign = '') => (n ? `${sign}${stockQtyLabel(n, r.measure)}` : '—');

  return (
    <div className="stack-l">
      <PageHeader
        title="Estoque do dia"
        eyebrow="Estoque"
        icon={ClipboardCheck}
        subtitle="Quanto tinha, quanto vendeu, o que entrou e quanto ficou de cada produto. O dia do bar vai das 05:00 às 05:00."
      />
      <PeriodForm de={p.de} ate={p.ate} />
      <Card title={`${rows.length} produto(s) mexeram`} subtitle="Confira o “Ficou” com a contagem da prateleira" icon={PackageSearch} flush>
        {error ? (
          <Empty title="Não foi possível carregar" icon={PackageSearch}>{error.message.includes('Período') ? 'Escolha um período de até 62 dias.' : 'Tente de novo em instantes.'}</Empty>
        ) : !rows.length ? (
          <Empty title="Nenhum produto com estoque mexeu neste período" icon={PackageSearch}>As vendas aparecem aqui assim que o PC do bar sincroniza.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Produto</th>
                  <th scope="col" className="right">Tinha</th>
                  <th scope="col" className="right">Vendeu</th>
                  <th scope="col" className="right">Entrou</th>
                  <th scope="col" className="right">Perdas</th>
                  <th scope="col" className="right">Ajustes</th>
                  <th scope="col" className="right">Ficou</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const negative = r.closing < 0;
                  const low = !negative && r.minStock > 0 && r.closing <= r.minStock;
                  return (
                    <tr key={r.productId}>
                      <td>
                        <span className="strong">{r.name}</span>
                        <div className="tiny muted">{r.category}</div>
                      </td>
                      <td className="right num">{stockQtyLabel(r.opening, r.measure)}</td>
                      <td className="right num">{q(r, r.sold, '−')}</td>
                      <td className="right num">{q(r, r.entries, r.entries > 0 ? '+' : '')}</td>
                      <td className="right num">{q(r, r.losses, '−')}</td>
                      <td className="right num">{q(r, r.adjustments, r.adjustments > 0 ? '+' : '')}</td>
                      <td className="right num strong">
                        {stockQtyLabel(r.closing, r.measure)}
                        {negative ? <> <Badge color="red">negativo</Badge></> : low ? <> <Badge color="orange">baixo</Badge></> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
