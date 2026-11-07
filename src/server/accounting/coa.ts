import type { Prisma } from '@prisma/client';

// SFG — default Chart of Accounts (seeded at setup).
// Money-currency: MVR. Structure follows the PRD account categories, plus three
// documented additions required for rigorous accounting of a fishery business:
//   4500 Cost of Fish Sold  -> gross profit / weighted-average inventory linkage
//   1250 Fish with Agents    -> consignment stock dispatched to Malé agents
//   1260 Loans Receivable    -> loans issued by SFG (asset side of §14)
// Bank/cash GL accounts are created dynamically per BankAccount record
// (CASH band 1001-1099, BANK band 1101-1199).

export const COA: { code: string; name: string; type: string; category: string }[] = [
  // ASSETS
  { code: '1200', name: 'Accounts Receivable', type: 'ASSET', category: 'AR' },
  { code: '1250', name: 'Fish with Agents (Consignment)', type: 'ASSET', category: 'CONSIGNMENT' },
  { code: '1260', name: 'Loans Receivable', type: 'ASSET', category: 'LOANS_RCV' },
  { code: '1300', name: 'Fish Inventory', type: 'ASSET', category: 'INVENTORY' },
  { code: '1400', name: 'Fishing Vessels', type: 'ASSET', category: 'FIXED_ASSET' },
  { code: '1410', name: 'Dinghies', type: 'ASSET', category: 'FIXED_ASSET' },
  { code: '1420', name: 'Refrigeration Equipment', type: 'ASSET', category: 'FIXED_ASSET' },
  { code: '1430', name: 'Other Equipment', type: 'ASSET', category: 'FIXED_ASSET' },
  { code: '1450', name: 'Other Fixed Assets', type: 'ASSET', category: 'FIXED_ASSET' },
  { code: '1500', name: 'Accumulated Depreciation', type: 'ASSET', category: 'ACC_DEP' },
  // LIABILITIES
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', category: 'AP' },
  { code: '2100', name: 'Short-Term Loans', type: 'LIABILITY', category: 'LOAN_ST' },
  { code: '2110', name: 'Long-Term Loans', type: 'LIABILITY', category: 'LOAN_LT' },
  { code: '2200', name: 'Accrued Expenses', type: 'LIABILITY', category: 'ACCRUED' },
  { code: '2300', name: 'Other Liabilities', type: 'LIABILITY', category: 'OTHER_LIAB' },
  // EQUITY
  { code: '3000', name: "Owner's Capital", type: 'EQUITY', category: 'CAPITAL' },
  { code: '3010', name: 'Additional Contributions', type: 'EQUITY', category: 'CONTRIBUTIONS' },
  { code: '3100', name: 'Retained Earnings', type: 'EQUITY', category: 'RETAINED' },
  { code: '3200', name: "Owner's Drawings", type: 'EQUITY', category: 'DRAWINGS' },
  { code: '3900', name: 'Opening Balance Equity', type: 'EQUITY', category: 'OPENING_EQUITY' },
  // REVENUE
  { code: '4000', name: 'Local Fish Sales', type: 'REVENUE', category: 'REVENUE' },
  { code: '4010', name: 'Malé Fish Sales (Agent)', type: 'REVENUE', category: 'REVENUE' },
  { code: '4020', name: 'Wholesale Fish Sales', type: 'REVENUE', category: 'REVENUE' },
  { code: '4100', name: 'Other Operating Revenue', type: 'REVENUE', category: 'REVENUE' },
  { code: '4200', name: 'Other Income (incl. Interest)', type: 'REVENUE', category: 'OTHER_INCOME' },
  { code: '4210', name: 'Realized FX Gain/(Loss)', type: 'REVENUE', category: 'OTHER_INCOME' },
  { code: '4211', name: 'Unrealized FX Gain/(Loss)', type: 'REVENUE', category: 'OTHER_INCOME' },
  // EXPENSES
  { code: '4500', name: 'Cost of Fish Sold', type: 'EXPENSE', category: 'COGS' },
  { code: '5000', name: 'Fuel', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5010', name: 'Fishing Supplies', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5020', name: 'Ice & Refrigeration', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5030', name: 'Transportation', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5040', name: 'Agent Commissions', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5050', name: 'Employee Compensation', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5060', name: 'Electricity', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5070', name: 'Maintenance & Repairs', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5080', name: 'Administration', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5090', name: 'Interest Expense', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5100', name: 'Depreciation', type: 'EXPENSE', category: 'EXPENSE' },
  { code: '5110', name: 'Other Operating Expenses', type: 'EXPENSE', category: 'EXPENSE' },
];

export const CASH_BAND = { min: 1001, max: 1099 };
export const BANK_BAND = { min: 1101, max: 1199 };

export async function seedCoa(tx: Prisma.TransactionClient, isDemo = false): Promise<void> {
  for (const a of COA) {
    await tx.account.create({
      data: { code: a.code, name: a.name, type: a.type, category: a.category, isSystem: true, isDemo },
    });
  }
}

/**
 * Idempotent: add any system accounts that are missing from an existing
 * database (e.g. the FX accounts introduced after the first setup) without
 * touching accounts the user created. Called lazily from the FX endpoints
 * and the self-test so older databases keep working.
 */
export async function ensureSystemAccounts(client: { account: { findUnique: (a: { where: { code: string } }) => Promise<{ id: string } | null>; create: (a: { data: { code: string; name: string; type: string; category: string; isSystem: boolean } }) => Promise<unknown> } }) {
  for (const a of COA) {
    const existing = await client.account.findUnique({ where: { code: a.code } });
    if (!existing) {
      await client.account.create({
        data: { code: a.code, name: a.name, type: a.type, category: a.category, isSystem: true },
      });
    }
  }
}

/** next free account code inside a band (for new cash/bank GL accounts) */
export async function nextAccountCode(
  tx: Prisma.TransactionClient,
  band: { min: number; max: number },
  prefix: string
): Promise<string> {
  const existing = await tx.account.findMany({
    where: { code: { gte: String(band.min), lte: String(band.max) } },
    select: { code: true },
  });
  const used = new Set(existing.map((a) => a.code));
  for (let c = band.min; c <= band.max; c++) {
    const code = String(c);
    if (!used.has(code)) return code;
  }
  throw new Error(`No free GL account code in ${prefix} band ${band.min}-${band.max}`);
}
