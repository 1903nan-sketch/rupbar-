import { BarChart3, Boxes, ClipboardCheck, ClipboardList, Cloud, FileBarChart, LayoutDashboard, PackageMinus, Tags, Trash2, Users, Wallet, type LucideIcon } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  short: string;
  icon: LucideIcon;
  /** Aparece na barra inferior do celular (os demais ficam em "Mais"). */
  primary?: boolean;
}

export const NAV: NavItem[] = [
  { href: '/', label: 'Visão geral', short: 'Início', icon: LayoutDashboard, primary: true },
  { href: '/relatorios', label: 'Relatórios e PDF', short: 'Relatórios', icon: FileBarChart, primary: true },
  { href: '/comandas', label: 'Comandas', short: 'Comandas', icon: ClipboardList, primary: true },
  { href: '/estoque', label: 'Estoque', short: 'Estoque', icon: Boxes, primary: true },
  { href: '/estoque-do-dia', label: 'Estoque do dia', short: 'Estoque do dia', icon: ClipboardCheck },
  { href: '/vendas', label: 'Vendas (gráficos)', short: 'Vendas', icon: BarChart3 },
  { href: '/produtos', label: 'Produtos', short: 'Produtos', icon: Tags },
  { href: '/perdas', label: 'Perdas', short: 'Perdas', icon: PackageMinus },
  { href: '/caixas', label: 'Caixas e sangrias', short: 'Caixas', icon: Wallet },
  { href: '/equipe', label: 'Equipe', short: 'Equipe', icon: Users },
  { href: '/lixeira', label: 'Lixeira', short: 'Lixeira', icon: Trash2 },
  { href: '/sincronizacao', label: 'Sincronização', short: 'Sincronização', icon: Cloud },
];

export function isActive(href: string, path: string): boolean {
  return href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
}
