import { db } from '@/lib/db';
import { nextAccountCode, CASH_BAND, BANK_BAND } from '@/server/accounting/coa';
import { submitEntry } from '@/server/posting/dispatch';
import { runDepreciation } from '@/server/posting/assets';
import type { PostCtx } from '@/server/posting/core';
import { runDueRecurring } from '@/server/posting/recurring';

// SFG — labelled demo dataset (Aug–Oct 2026).
// Every record is created through the REAL posting services (same code path as
// live entries) and flagged isDemo=true. Purge removes exactly those rows;
// real records can never mix with them.

const D = (s: string) => new Date(s + 'T09:00:00');
const MVR = (v: number) => Math.round(v * 100);
const KG = (v: number) => Math.round(v * 1000);

export interface SeedResult {
  ok: boolean;
  posted: number;
  error: string | null;
  log: string[];
}

async function ensureDemoBankAccounts(): Promise<{ cashId: string; bmlId: string; mibId: string }> {
  // if the wizard created real accounts, use them; otherwise create demo ones
  const existing = await db.bankAccount.findMany({ where: { isActive: true } });
  let cash = existing.find((b) => b.type === 'CASH');
  let bml = existing.find((b) => b.type === 'BANK');
  let mib = existing.filter((b) => b.type === 'BANK')[1];

  const glFor = async (name: string, type: 'CASH' | 'BANK') => {
    const code = await nextAccountCode(db, type === 'CASH' ? CASH_BAND : BANK_BAND, type);
    return db.account.create({
      data: { code, name, type: 'ASSET', category: type === 'CASH' ? 'CASH' : 'BANK', isDemo: true },
    });
  };

  if (!cash) {
    const gl = await glFor('Cash on Hand', 'CASH');
    cash = await db.bankAccount.create({
      data: { name: 'Cash on Hand', type: 'CASH', accountId: gl.id, openingCents: 0, isDemo: true },
    });
  }
  if (!bml) {
    const gl = await glFor('BML — Main Account', 'BANK');
    bml = await db.bankAccount.create({
      data: { name: 'BML — Main Account', type: 'BANK', bankName: 'Bank of Maldives', accountNo: '7741-CT-880123', accountId: gl.id, openingCents: 0, isDemo: true },
    });
  }
  if (!mib) {
    const gl = await glFor('MIB — Savings', 'BANK');
    mib = await db.bankAccount.create({
      data: { name: 'MIB — Savings', type: 'BANK', bankName: 'Maldives Islamic Bank', accountNo: 'MIB-99220144', accountId: gl.id, openingCents: 0, isDemo: true },
    });
  }
  return { cashId: cash.id, bmlId: bml.id, mibId: mib.id };
}

async function ensureDemoParties() {
  const existingCustomers = await db.customer.findMany({ where: { isDemo: true } });
  const byName = new Map(existingCustomers.map((c) => [c.name, c]));
  const cust = async (code: string, name: string, type: string) => {
    const found = byName.get(name);
    if (found) return found.id;
    return (await db.customer.create({ data: { code, name, type, phone: '+960 7', isDemo: true } })).id;
  };
  const suppliers = await db.supplier.findMany({ where: { isDemo: true } });
  const supByName = new Map(suppliers.map((s) => [s.name, s]));
  const sup = async (code: string, name: string) => {
    const found = supByName.get(name);
    if (found) return found.id;
    return (await db.supplier.create({ data: { code, name, phone: '+960 9', isDemo: true } })).id;
  };
  return {
    sfc: await cust('C001', 'SFC Store (Velidhoo)', 'LOCAL'),
    adam: await cust('C002', 'Adam Store (Velidhoo)', 'LOCAL'),
    hotel: await cust('C003', 'Noonu Vista Resort', 'WHOLESALE'),
    agent: await cust('C004', 'A. Naseem — Malé Agent', 'AGENT'),
    fuel: await sup('S001', 'Island Fuel Supply'),
    ice: await sup('S002', 'Velidhoo Ice Plant'),
    wholesale: await sup('S003', 'K. Fish Wholesale (Malé)'),
    mart: await sup('S004', 'N. Mart'),
  };
}

async function speciesId(name: string): Promise<string> {
  const s = await db.fishSpecies.findFirst({ where: { name } });
  if (s) return s.id;
  return (await db.fishSpecies.create({ data: { name, isDemo: true } })).id;
}

export async function seedDemoData(): Promise<SeedResult> {
  const log: string[] = [];
  let posted = 0;
  let error: string | null = null;

  try {
    const settings = await db.settings.findUnique({ where: { id: 'main' } });
    if (settings?.demoLoaded) {
      return { ok: true, posted: 0, error: null, log: ['Demo dataset already loaded.'] };
    }

    const { cashId, bmlId, mibId } = await ensureDemoBankAccounts();
    const parties = await ensureDemoParties();
    const skipjack = await speciesId('Skipjack Tuna');
    const yellowfin = await speciesId('Yellowfin Tuna');
    const bigeye = await speciesId('Bigeye Scad');
    const grouper = await speciesId('Grouper');

    const division = (await db.division.findFirst({ where: { isDefault: true } })) ?? (await db.division.findFirst())!;
    const E = async (type: string, payload: Record<string, unknown>, label: string) => {
      const res = await submitEntry(type, payload, { actor: 'demo-seed', isDemo: true, draft: false, description: label });
      posted++;
      log.push(`${res.ref} — ${label}`);
    };

    // ---------- August ----------
    await E('CAPITAL_CONTRIBUTION', { date: D('2026-08-01'), bankAccountId: bmlId, amountCents: MVR(25000), description: 'Owner capital injection (demo)' }, 'Capital contribution 25,000');
    await E('FISHING_TRIP', { startDate: D('2026-08-03'), endDate: D('2026-08-03'), vessel: 'Fathuhullah', crew: '4 crew', fuelCents: MVR(3000), otherCents: MVR(800), paidNowCents: MVR(3800), bankAccountId: cashId, catches: [ { speciesId: skipjack, weightG: KG(160), pieces: 320 }, { speciesId: yellowfin, weightG: KG(90), pieces: 18 } ], divisionId: division.id, notes: 'Reef edge, good weather' }, 'Trip 1 — 250 kg');
    await E('FISH_SALE', { date: D('2026-08-05'), customerId: parties.sfc, channel: 'LOCAL', lines: [ { speciesId: skipjack, weightG: KG(60), pieces: 120, unitPriceCents: MVR(85) } ], receivedCents: MVR(3060), bankAccountId: cashId, discountCents: 0, dueDate: D('2026-08-20'), divisionId: division.id, createInvoice: false, notes: 'Weekly store order' }, 'Local sale 60 kg skipjack');
    await E('EXPENSE', { date: D('2026-08-06'), amountCents: MVR(350), expenseAccountId: '5060', bankAccountId: bmlId, description: 'Electricity — fish processing shed', divisionId: division.id, divisionScope: 'SHARED' }, 'Electricity (shared)');
    await E('EXPENSE', { date: D('2026-08-06'), amountCents: MVR(1500), expenseAccountId: '5000', bankAccountId: cashId, description: 'Fuel top-up for dhoni', divisionId: division.id }, 'Fuel top-up');
    await E('SHIPMENT', { dispatchDate: D('2026-08-08'), destination: 'Malé', agentId: parties.agent, dueDate: D('2026-08-25'), commissionBp: 800, lines: [ { speciesId: skipjack, weightG: KG(40), expectedUnitPriceCents: MVR(95) }, { speciesId: yellowfin, weightG: KG(20), expectedUnitPriceCents: MVR(120) } ], divisionId: division.id, notes: 'Speedboat via Holhudhoo' }, 'Shipment 1 to Malé agent');
    await E('FISH_PURCHASE', { date: D('2026-08-10'), supplierId: parties.wholesale, lines: [ { speciesId: bigeye, weightG: KG(50), pieces: 100, unitCostCents: MVR(55) } ], paidNowCents: 0, bankAccountId: null, divisionId: division.id, notes: 'Fresh from Malé market' }, 'Purchase 50 kg bigeye on credit');
    await E('SHIPMENT_SETTLEMENT', { shipmentId: (await db.shipment.findFirstOrThrow({ where: { isDemo: true }, orderBy: { dispatchDate: 'asc' } })).id, settlementDate: D('2026-08-12'), actualCents: MVR(6300), transportCents: MVR(400), otherDeductionCents: MVR(150), receivedNowCents: MVR(4000), bankAccountId: bmlId, reference: 'SB-88231' }, 'Settlement of shipment 1');
    await E('CUSTOMER_PAYMENT', { date: D('2026-08-15'), customerId: parties.sfc, amountCents: MVR(1500), bankAccountId: cashId, reference: 'Cash bundle' }, 'SFC Store part payment');
    await E('LOAN_RECEIVED', { date: D('2026-08-18'), startDate: D('2026-08-15'), counterparty: 'N. Manik', principalCents: MVR(15000), interestBp: 1000, termMonths: 12, installmentEvery: 1, shortTerm: true, bankAccountId: bmlId, notes: 'Family loan for ice plant upgrade' }, 'Loan received 15,000 @10%');
    await E('LOAN_ISSUED', { date: D('2026-08-20'), startDate: D('2026-08-20'), counterparty: 'Ali Rasheed (Velidhoo)', customerId: parties.adam, principalCents: MVR(5000), interestBp: 0, termMonths: 6, installmentEvery: 1, bankAccountId: cashId, notes: 'Interest-free loan to neighbour' }, 'Loan issued 5,000 interest-free');
    await E('ASSET_PURCHASE', { date: D('2026-08-22'), name: 'Deep freezer 1200L', category: 'REFRIGERATION', costCents: MVR(12000), usefulLifeMonths: 60, residualCents: MVR(1000), paidNowCents: MVR(6000), bankAccountId: bmlId, supplierId: parties.mart, divisionId: division.id, notes: 'Two-door stainless' }, 'Deep freezer purchase');
    await E('FISH_SALE', { date: D('2026-08-25'), customerId: parties.hotel, channel: 'WHOLESALE', lines: [ { speciesId: skipjack, weightG: KG(30), unitPriceCents: MVR(92) } ], receivedCents: MVR(1380), bankAccountId: bmlId, discountCents: MVR(100), dueDate: D('2026-09-24'), divisionId: division.id, createInvoice: true, notes: 'Resort kitchen contract' }, 'Wholesale sale + invoice');
    await E('BANK_CHARGE', { date: D('2026-08-28'), bankAccountId: bmlId, amountCents: MVR(60), description: 'Monthly account fee' }, 'Bank charge 60');

    // ---------- September ----------
    await E('FISHING_TRIP', { startDate: D('2026-09-02'), endDate: D('2026-09-02'), vessel: 'Fathuhullah', crew: '4 crew', fuelCents: MVR(2600), otherCents: MVR(700), paidNowCents: MVR(2000), bankAccountId: cashId, supplierId: parties.fuel, catches: [ { speciesId: skipjack, weightG: KG(100) }, { speciesId: bigeye, weightG: KG(30) } ], divisionId: division.id, notes: 'Long line, partial fuel on credit' }, 'Trip 2 — 130 kg');
    await E('INVENTORY_SPOILAGE', { date: D('2026-09-05'), speciesId: bigeye, weightG: KG(8), notes: 'Ice failure in transit' }, 'Spoilage 8 kg bigeye');
    await E('FISH_SALE', { date: D('2026-09-08'), customerId: parties.adam, channel: 'LOCAL', lines: [ { speciesId: skipjack, weightG: KG(45), unitPriceCents: MVR(88) }, { speciesId: bigeye, weightG: KG(20), unitPriceCents: MVR(75) } ], receivedCents: MVR(5460), bankAccountId: cashId, discountCents: 0, divisionId: division.id }, 'Local mixed sale, fully paid');
    const shp2 = await submitEntry('SHIPMENT', { dispatchDate: D('2026-09-10'), destination: 'Malé', agentId: parties.agent, dueDate: D('2026-10-05'), commissionBp: 800, lines: [ { speciesId: yellowfin, weightG: KG(35), expectedUnitPriceCents: MVR(130) }, { speciesId: skipjack, weightG: KG(50), expectedUnitPriceCents: MVR(98) } ], divisionId: division.id, notes: 'Awaiting settlement' }, { actor: 'demo-seed', isDemo: true, draft: false, description: 'Shipment 2 (unsettled — demo overdue)' });
    posted++;
    void shp2;
    const loan = await db.loan.findFirstOrThrow({ where: { isDemo: true, direction: 'PAYABLE' } });
    await E('LOAN_REPAYMENT', { loanId: loan.id, date: D('2026-09-12'), principalCents: MVR(1250), interestCents: MVR(125), bankAccountId: bmlId, reference: 'Installment 1' }, 'Loan installment 1');
    await E('CUSTOMER_PAYMENT', { date: D('2026-09-15'), customerId: parties.hotel, amountCents: MVR(1000), bankAccountId: bmlId, reference: 'Bank transfer' }, 'Resort part payment on invoice');
    await E('SUPPLIER_PAYMENT', { date: D('2026-09-18'), supplierId: parties.wholesale, amountCents: MVR(1500), bankAccountId: bmlId, reference: 'Partial settlement' }, 'Part payment to fish wholesaler');
    await E('OWNERS_WITHDRAWAL', { date: D('2026-09-20'), bankAccountId: bmlId, amountCents: MVR(2000), description: 'Household expenses' }, 'Owner drawing 2,000');
    await E('BANK_DEPOSIT', { date: D('2026-09-22'), fromBankAccountId: cashId, toBankAccountId: bmlId, amountCents: MVR(3000) }, 'Cash deposit 3,000');
    await E('INVENTORY_ADJUSTMENT', { date: D('2026-09-25'), speciesId: skipjack, direction: 'IN', weightG: KG(5), unitCostCents: MVR(61), memo: 'Scale correction — under-recorded' }, 'Stock correction +5 kg');
    await E('BANK_INTEREST', { date: D('2026-09-28'), bankAccountId: mibId, amountCents: MVR(45), description: 'Savings profit share' }, 'MIB profit share 45');

    // ---------- October ----------
    await E('FISHING_TRIP', { startDate: D('2026-10-02'), endDate: D('2026-10-02'), vessel: 'Fathuhullah', crew: '5 crew', fuelCents: MVR(3200), otherCents: MVR(900), paidNowCents: MVR(4100), bankAccountId: cashId, catches: [ { speciesId: skipjack, weightG: KG(130) }, { speciesId: yellowfin, weightG: KG(40) }, { speciesId: grouper, weightG: KG(12), pieces: 8 } ], divisionId: division.id, notes: 'Best catch this season' }, 'Trip 3 — 182 kg');
    await E('FISH_SALE', { date: D('2026-10-06'), customerId: parties.hotel, channel: 'WHOLESALE', lines: [ { speciesId: yellowfin, weightG: KG(25), unitPriceCents: MVR(135) }, { speciesId: grouper, weightG: KG(10), unitPriceCents: MVR(180) } ], receivedCents: 0, discountCents: 0, dueDate: D('2026-11-05'), divisionId: division.id, createInvoice: true, notes: 'Invoice due Nov 5' }, 'Wholesale on credit + invoice');
    await E('EXPENSE', { date: D('2026-10-08'), amountCents: MVR(450), expenseAccountId: '5070', bankAccountId: cashId, description: 'Freezer gas refill', divisionId: division.id }, 'Maintenance — freezer');
    await E('LOAN_REPAYMENT', { loanId: loan.id, date: D('2026-10-12'), principalCents: MVR(1250), interestCents: MVR(125), bankAccountId: bmlId, reference: 'Installment 2' }, 'Loan installment 2');
    await E('INCOME', { date: D('2026-10-18'), bankAccountId: cashId, amountCents: MVR(300), incomeAccountId: '4100', description: 'Ice sold to neighbouring island', divisionId: division.id }, 'Other income — ice sales');
    await E('TRANSFER', { date: D('2026-10-20'), fromBankAccountId: bmlId, toBankAccountId: mibId, amountCents: MVR(5000) }, 'Transfer to savings');

    // depreciation for Aug & Sep
    const depCtx: PostCtx = { tx: db as never, isDemo: true, actor: 'demo-seed' };
    for (const period of ['2026-08', '2026-09']) {
      try {
        await runDepreciation(depCtx, period);
        posted++;
        log.push(`DEP ${period} — straight-line run`);
      } catch {
        // no assets or already run
      }
    }

    // recurring rules (generate as drafts for review)
    await db.recurringTx.create({
      data: {
        name: 'Electricity — processing shed', entryType: 'EXPENSE', frequency: 'MONTHLY', interval: 1, dayOfMonth: 1,
        startDate: D('2026-09-01'), nextRun: D('2026-09-01'), amountMode: 'FIXED', amountCents: MVR(350),
        category: '5060', bankAccountId: bmlId, divisionId: division.id, divisionScope: 'SHARED', autoPost: false,
        description: 'Auto-generated by demo seed', isDemo: true,
      },
    });
    await db.recurringTx.create({
      data: {
        name: 'Employee compensation', entryType: 'EXPENSE', frequency: 'MONTHLY', interval: 1, dayOfMonth: 5,
        startDate: D('2026-09-05'), nextRun: D('2026-09-05'), amountMode: 'FIXED', amountCents: MVR(2500),
        category: '5050', bankAccountId: bmlId, divisionId: division.id, divisionScope: 'HEAD_OFFICE', autoPost: false,
        description: 'Crew salaries (5 hands)', isDemo: true,
      },
    });
    const recurring = await runDueRecurring('demo-seed', true, D('2026-11-01'));
    posted += recurring.generated.length;
    log.push(`RECURRING — ${recurring.generated.length} draft(s) generated`);

    // budgets for the current year
    const year = 2026;
    const budgetRows: { accountId: string; month: number | null; target: number }[] = [
      { accountId: '4000', month: null, target: MVR(30000) },
      { accountId: '4010', month: null, target: MVR(15000) },
      { accountId: '4020', month: null, target: MVR(8000) },
      { accountId: '5000', month: null, target: MVR(12000) },
      { accountId: '5060', month: null, target: MVR(1200) },
      { accountId: '5050', month: null, target: MVR(7500) },
      { accountId: '5040', month: null, target: MVR(1000) },
    ];
    for (const b of budgetRows) {
      await db.budget.create({ data: { year, month: b.month, accountId: b.accountId, targetCents: b.target, isDemo: true } });
    }

    // bank statement import for BML (Sep) — includes one unmatched bank charge
    const bml = await db.bankAccount.findFirstOrThrow({ where: { id: bmlId } });
    const importId = `demo-import-${Date.now()}`;
    const stmtLines: { date: Date; description: string; amountCents: number }[] = [
      { date: D('2026-09-12'), description: 'LOAN INST N MANIK', amountCents: -MVR(1375) },
      { date: D('2026-09-15'), description: 'TRF NOONU VISTA RESORT', amountCents: MVR(1000) },
      { date: D('2026-09-18'), description: 'IBFT K FISH WHOLESALE', amountCents: -MVR(1500) },
      { date: D('2026-09-22'), description: 'CASH DEPOSIT', amountCents: MVR(3000) },
      { date: D('2026-09-28'), description: 'SMS FEE', amountCents: -MVR(12) }, // unmatched: not recorded in books
    ];
    for (const s of stmtLines) {
      await db.statementLine.create({
        data: { accountId: bml.id, importId, date: s.date, description: s.description, amountCents: s.amountCents, isDemo: true },
      });
    }
    log.push('BANK — September statement imported (1 unmatched SMS fee)');

    await db.settings.update({ where: { id: 'main' }, data: { demoLoaded: true } });
    await db.auditLog.create({
      data: { actor: 'demo-seed', action: 'CREATE', entity: 'Demo', summary: `Demo dataset loaded — ${posted} postings`, isDemo: true },
    });
    log.push(`DONE — ${posted} postings`);
    return { ok: true, posted, error: null, log };
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    log.push(`ERROR — ${error}`);
    return { ok: false, posted, error, log };
  }
}

export async function purgeDemoData(): Promise<{ deleted: number }> {
  // delete ONLY isDemo rows, in child-first order; real records are untouched.
  let deleted = 0;
  const del = async (model: keyof typeof db, where: Record<string, unknown> = { isDemo: true }) => {
    // @ts-expect-error dynamic model access
    const r = await db[model].deleteMany({ where });
    deleted += r.count;
  };
  await del('auditLog');
  await del('allocation');
  await del('recurringRun');
  await del('recurringTx');
  await del('statementLine');
  await del('reconciliation');
  await del('shipmentPayment');
  await del('shipmentLine');
  await del('loanPayment');
  await del('loanInstallment');
  await del('depRun');
  await del('maintenanceLog');
  await del('inventoryMove');
  await del('tripCatch');
  await del('saleLine');
  await del('document');
  await del('budget');
  // aiMessage (chat history) is not financial data — it survives demo purges
  // transactions & journal first? journal lines reference entries; delete lines via entries
  const demoEntries = await db.journalEntry.findMany({ where: { isDemo: true }, select: { id: true } });
  for (const e of demoEntries) {
    await db.journalLine.deleteMany({ where: { entryId: e.id } });
  }
  await del('journalEntry');
  await del('transaction');
  await del('sale');
  await del('invoice');
  await del('shipment');
  await del('loan');
  await del('fishingTrip');
  await del('asset');
  await del('bankAccount');
  await del('customer');
  await del('supplier');
  await del('fishSpecies');
  await del('account');
  await del('division');
  await db.settings.update({ where: { id: 'main' }, data: { demoLoaded: false } }).catch(() => undefined);
  await db.auditLog.create({
    data: { actor: 'admin', action: 'PURGE', entity: 'Demo', summary: `Demo dataset purged — ${deleted} rows deleted` },
  });
  return { deleted };
}
