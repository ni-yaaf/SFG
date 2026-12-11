'use client';

// SFG — module registry. The AppShell switches between these views on the
// single `/` route. Every module receives its nav params.

import { DashboardModule } from './dashboard';
import { DailyEntryModule } from './daily-entry';
import { TransactionsModule } from './transactions';
import { AccountingModule } from './accounting';
import { SalesModule } from './sales';
import { ExpensesModule } from './expenses';
import { FisheryModule } from './fishery';
import { InventoryModule } from './inventory';
import { ShipmentsModule } from './shipments';
import { LoansModule } from './loans';
import { PartiesModule } from './parties';
import { AssetsModule } from './assets';
import { DivisionsModule } from './divisions';
import { BankModule } from './bank';
import { InvoicesModule } from './invoices';
import { DocumentsModule } from './documents';
import { StatementsModule } from './statements';
import { ReportsModule } from './reports';
import { BudgetsModule } from './budgets';
import { AiModule } from './ai';
import { SettingsModule } from './settings';

export interface ModuleProps {
  params?: Record<string, unknown>;
}

export const MODULE_VIEWS: Record<string, (props: ModuleProps) => React.ReactNode> = {
  dashboard: DashboardModule,
  'daily-entry': DailyEntryModule,
  recurring: (props) => <DailyEntryModule {...props} initialTab="recurring" />,
  transactions: TransactionsModule,
  accounting: AccountingModule,
  sales: SalesModule,
  expenses: ExpensesModule,
  fishery: FisheryModule,
  inventory: InventoryModule,
  shipments: ShipmentsModule,
  loans: LoansModule,
  parties: PartiesModule,
  assets: AssetsModule,
  divisions: DivisionsModule,
  bank: BankModule,
  invoices: InvoicesModule,
  documents: DocumentsModule,
  statements: StatementsModule,
  reports: ReportsModule,
  budgets: BudgetsModule,
  ai: AiModule,
  settings: SettingsModule,
};
