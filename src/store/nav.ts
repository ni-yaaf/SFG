'use client';

import { create } from 'zustand';

// SFG — SPA navigation. The app lives on the single `/` route; this store
// switches the active module (the 21 sections in PRD order).

export interface AppModule {
  key: string;
  n: number;
  label: string;
  desc: string;
}

export const MODULES: AppModule[] = [
  { key: 'dashboard', n: 1, label: 'Dashboard', desc: 'Financial position, charts and the Financial Control Centre' },
  { key: 'daily-entry', n: 2, label: 'Daily Entry', desc: 'Record the day’s business without debits and credits' },
  { key: 'transactions', n: 3, label: 'Transactions', desc: 'Central register: search, import, review, reverse' },
  { key: 'accounting', n: 4, label: 'Accounting', desc: 'Chart of accounts, trial balance, general ledger' },
  { key: 'sales', n: 5, label: 'Sales', desc: 'Local, wholesale and credit sales with invoices' },
  { key: 'expenses', n: 6, label: 'Expenses', desc: 'Spending by category with budget warnings' },
  { key: 'fishery', n: 7, label: 'Fishery Operations', desc: 'Trips, catches, cost per kilogram' },
  { key: 'inventory', n: 8, label: 'Inventory', desc: 'Weighted-average stock, spoilage, valuation' },
  { key: 'shipments', n: 9, label: 'Shipments & Agents', desc: 'Malé consignments and settlements' },
  { key: 'loans', n: 10, label: 'Loans & Debts', desc: 'Receivable and payable loans with schedules' },
  { key: 'parties', n: 11, label: 'Customers & Suppliers', desc: 'Balances owed to and by SFG' },
  { key: 'assets', n: 12, label: 'Assets', desc: 'Register and straight-line depreciation' },
  { key: 'divisions', n: 13, label: 'Divisions', desc: 'Business divisions and expense allocation' },
  { key: 'bank', n: 14, label: 'Bank Accounts', desc: 'Cash/bank books and reconciliation' },
  { key: 'invoices', n: 15, label: 'Invoices', desc: 'Generate, print, export and track payments' },
  { key: 'documents', n: 16, label: 'Documents', desc: 'Receipts and supporting documents' },
  { key: 'statements', n: 17, label: 'Financial Statements', desc: 'The eleven statements with comparisons' },
  { key: 'reports', n: 18, label: 'Reports & Analytics', desc: 'Ratios and operating metrics' },
  { key: 'budgets', n: 19, label: 'Budgets & Forecasts', desc: 'Targets vs actuals and outlook' },
  { key: 'ai', n: 20, label: 'AI Financial Analyst', desc: 'Ask about the verified books (optional)' },
  { key: 'settings', n: 21, label: 'Settings', desc: 'Company, security, backup and system tools' },
];

interface NavState {
  active: string;
  params: Record<string, unknown>;
  sidebarOpen: boolean; // mobile drawer
  collapsed: boolean; // desktop rail
  go: (key: string, params?: Record<string, unknown>) => void;
  setSidebar: (open: boolean) => void;
  toggleCollapsed: () => void;
}

export const useNav = create<NavState>((set) => ({
  active: 'dashboard',
  params: {},
  sidebarOpen: false,
  collapsed: false,
  go: (key, params = {}) => {
    set({ active: key, params, sidebarOpen: false });
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#${key}`);
      window.scrollTo({ top: 0 });
    }
  },
  setSidebar: (open) => set({ sidebarOpen: open }),
  toggleCollapsed: () => set((s) => ({ collapsed: !s.collapsed })),
}));

export function moduleLabel(key: string): string {
  return MODULES.find((m) => m.key === key)?.label ?? key;
}
