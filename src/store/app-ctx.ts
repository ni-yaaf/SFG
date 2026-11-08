'use client';

import { create } from 'zustand';
import { api } from '@/lib/api-client';

// SFG — shared app context (settings, divisions, accounts, parties, species)
// fetched once and refreshed on demand.

export interface AppContext {
  session: { name?: string | null; email?: string | null; role?: string | null };
  settings: {
    companyName: string;
    tradingName: string;
    address: string;
    phone: string;
    email: string;
    currencyCode: string;
    demoLoaded: boolean;
    aiProvider: string;
    arOverdueDays: number;
    lowStockKg: number;
    notifyLoanDays: number;
    [k: string]: unknown;
  } | null;
  divisions: { id: string; code: string; name: string; status: string; allocation: number; isDefault: boolean }[];
  accounts: { id: string; code: string; name: string; type: string; category: string }[];
  bankAccounts: { id: string; name: string; type: string; bankName: string; accountNo: string; currency: string }[];
  species: { id: string; name: string; localName: string }[];
  customers: { id: string; code: string; name: string; type: string; phone: string }[];
  suppliers: { id: string; code: string; name: string; phone: string }[];
  counts: { drafts: number; documents: number };
  storageUsedBytes: number;
}

interface CtxState {
  ctx: AppContext | null;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
}

export const useAppCtx = create<CtxState>((set) => ({
  ctx: null,
  loading: true,
  error: null,
  load: async () => {
    set({ loading: true, error: null });
    try {
      const data = await api.get<AppContext>('/api/app-context');
      set({ ctx: data, loading: false });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : 'Failed to load context.', loading: false });
    }
  },
}));

// ---------- helper lookups ----------
export function bankOptions(ctx: AppContext | null) {
  return (ctx?.bankAccounts ?? []).map((b) => ({ value: b.id, label: `${b.name}${b.type === 'CASH' ? ' (cash)' : ''}` }));
}
export function cashAccounts(ctx: AppContext | null) {
  return (ctx?.bankAccounts ?? []).filter((b) => b.type === 'CASH');
}
export function divisionOptions(ctx: AppContext | null) {
  return (ctx?.divisions ?? []).filter((d) => d.status === 'ACTIVE').map((d) => ({ value: d.id, label: d.name }));
}
export function expenseAccounts(ctx: AppContext | null) {
  return (ctx?.accounts ?? []).filter((a) => a.type === 'EXPENSE' && a.code !== '4500').map((a) => ({ value: a.code, label: `${a.code} — ${a.name}` }));
}
export function incomeAccounts(ctx: AppContext | null) {
  return (ctx?.accounts ?? []).filter((a) => a.type === 'REVENUE').map((a) => ({ value: a.code, label: `${a.code} — ${a.name}` }));
}
export function customerOptions(ctx: AppContext | null, filterType?: 'LOCAL' | 'WHOLESALE' | 'AGENT') {
  return (ctx?.customers ?? [])
    .filter((c) => (filterType ? c.type === filterType : true))
    .map((c) => ({ value: c.id, label: `${c.name} (${c.type.toLowerCase()})` }));
}
export function agentOptions(ctx: AppContext | null) {
  return customerOptions(ctx, 'AGENT');
}
export function supplierOptions(ctx: AppContext | null) {
  return (ctx?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }));
}
export function speciesOptions(ctx: AppContext | null) {
  return (ctx?.species ?? []).map((s) => ({ value: s.id, label: s.localName ? `${s.name} (${s.localName})` : s.name }));
}
