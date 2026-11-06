// SFG — domain constants & shared types (client-safe; no server imports).

export const TX_TYPES = {
  INCOME: 'INCOME',
  EXPENSE: 'EXPENSE',
  FISH_SALE: 'FISH_SALE',
  FISH_PURCHASE: 'FISH_PURCHASE',
  FISHING_TRIP: 'FISHING_TRIP',
  SHIPMENT: 'SHIPMENT',
  SHIPMENT_SETTLEMENT: 'SHIPMENT_SETTLEMENT',
  CUSTOMER_PAYMENT: 'CUSTOMER_PAYMENT',
  SUPPLIER_PAYMENT: 'SUPPLIER_PAYMENT',
  LOAN_RECEIVED: 'LOAN_RECEIVED',
  LOAN_ISSUED: 'LOAN_ISSUED',
  LOAN_REPAYMENT: 'LOAN_REPAYMENT',
  BANK_DEPOSIT: 'BANK_DEPOSIT',
  BANK_WITHDRAWAL: 'BANK_WITHDRAWAL',
  TRANSFER: 'TRANSFER',
  CAPITAL_CONTRIBUTION: 'CAPITAL_CONTRIBUTION',
  OWNERS_WITHDRAWAL: 'OWNERS_WITHDRAWAL',
  BANK_CHARGE: 'BANK_CHARGE',
  BANK_INTEREST: 'BANK_INTEREST',
  ASSET_PURCHASE: 'ASSET_PURCHASE',
  INVENTORY_SPOILAGE: 'INVENTORY_SPOILAGE',
  INVENTORY_ADJUSTMENT: 'INVENTORY_ADJUSTMENT',
  REVERSAL: 'REVERSAL',
} as const;

export type TxType = keyof typeof TX_TYPES;

export const DIVISION_SCOPES = ['DIVISION', 'SHARED', 'HEAD_OFFICE'] as const;
export type DivisionScope = (typeof DIVISION_SCOPES)[number];

export const SCOPE_LABELS: Record<string, string> = {
  DIVISION: 'Division-specific',
  SHARED: 'Shared (allocated)',
  HEAD_OFFICE: 'Head office / admin',
};

export const CUSTOMER_TYPES = ['LOCAL', 'WHOLESALE', 'AGENT'] as const;

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;

export const DOC_CATEGORIES = ['RECEIPT', 'SUPPLIER_INVOICE', 'SALES_INVOICE', 'BANK_STATEMENT', 'LOAN_AGREEMENT', 'SHIPMENT_DOC', 'ASSET_DOC', 'OTHER'] as const;

export const ASSET_CATEGORIES = ['VESSEL', 'DINGHY', 'REFRIGERATION', 'EQUIPMENT', 'OTHER'] as const;

export const ASSET_CATEGORY_ACCOUNT: Record<string, string> = {
  VESSEL: '1400',
  DINGHY: '1410',
  REFRIGERATION: '1420',
  EQUIPMENT: '1430',
  OTHER: '1450',
};

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM'] as const;

export function frequencyLabel(f: string, interval: number): string {
  if (f === 'CUSTOM') return `Every ${interval} days`;
  if (interval <= 1) return { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', ANNUAL: 'Annual' }[f] || f;
  const unit = { DAILY: 'days', WEEKLY: 'weeks', MONTHLY: 'months', QUARTERLY: 'quarters', ANNUAL: 'years' }[f] || f;
  return `Every ${interval} ${unit}`;
}

// Transaction types that normally require supporting documents (Control Centre warning)
export const DOC_REQUIRED_TYPES: string[] = [
  'EXPENSE',
  'FISH_PURCHASE',
  'FISHING_TRIP',
  'LOAN_RECEIVED',
  'LOAN_ISSUED',
  'SHIPMENT',
  'ASSET_PURCHASE',
  'BANK_CHARGE',
];

export const TX_TYPE_LABELS: Record<string, string> = {
  INCOME: 'Other income',
  EXPENSE: 'Expense',
  FISH_SALE: 'Fish sale',
  FISH_PURCHASE: 'Fish purchase',
  FISHING_TRIP: 'Fishing trip',
  SHIPMENT: 'Shipment dispatch',
  SHIPMENT_SETTLEMENT: 'Shipment settlement',
  CUSTOMER_PAYMENT: 'Customer payment',
  SUPPLIER_PAYMENT: 'Supplier payment',
  LOAN_RECEIVED: 'Loan received',
  LOAN_ISSUED: 'Loan issued',
  LOAN_REPAYMENT: 'Loan repayment',
  BANK_DEPOSIT: 'Bank deposit',
  BANK_WITHDRAWAL: 'Bank withdrawal',
  TRANSFER: 'Account transfer',
  CAPITAL_CONTRIBUTION: 'Capital contribution',
  OWNERS_WITHDRAWAL: "Owner's withdrawal",
  BANK_CHARGE: 'Bank charge',
  BANK_INTEREST: 'Bank interest',
  ASSET_PURCHASE: 'Asset purchase',
  INVENTORY_SPOILAGE: 'Inventory spoilage',
  INVENTORY_ADJUSTMENT: 'Stock correction',
  REVERSAL: 'Reversal',
};

// status badge tones used across modules
export function statusTone(status: string): 'default' | 'secondary' | 'destructive' | 'outline' | 'gold' | 'olive' {
  switch (status) {
    case 'POSTED':
    case 'PAID':
    case 'SETTLED':
    case 'ACTIVE':
    case 'CONFIRMED':
      return 'olive';
    case 'DRAFT':
    case 'PENDING':
    case 'DISPATCHED':
    case 'ISSUED':
      return 'outline';
    case 'REVERSED':
    case 'VOID':
    case 'OVERDUE':
    case 'DEFAULTED':
      return 'destructive';
    case 'PARTIAL':
    case 'INACTIVE':
      return 'secondary';
    default:
      return 'default';
  }
}
