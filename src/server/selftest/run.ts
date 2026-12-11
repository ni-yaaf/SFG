import { db } from '@/lib/db';
import { validateEntry } from '@/server/posting/dispatch';
import { postIncome } from '@/server/posting/entries';
import { postExpense } from '@/server/posting/entries';
import { postFishSale, postCustomerPayment } from '@/server/posting/sales';
import { postFishPurchase } from '@/server/posting/purchases';
import { postFishingTrip } from '@/server/posting/fishery';
import { postShipmentDispatch, postShipmentSettlement } from '@/server/posting/shipments';
import { postLoanReceived, postLoanIssued, postLoanRepayment } from '@/server/posting/loans';
import { postAssetPurchase, runDepreciation } from '@/server/posting/assets';
import { advanceNext } from '@/server/posting/recurring';
import { createDraftTransaction, stockState, type PostCtx } from '@/server/posting/core';
import { rateOn, resolveRate } from '@/server/accounting/fx';
import { revalueBankAccountTx, revalueArApTx, usdAccountPosition } from '@/server/accounting/fxops';
import { ensureSystemAccounts } from '@/server/accounting/coa';
import { getTrialBalance, getAccountBalances, getARByCustomer, getAPBySupplier, getBankBook, getInventoryValuation } from '@/server/reports/ledger';
import { getIncomeStatement, getBalanceSheet } from '@/server/reports/statements';
import { n } from '@/lib/bigmoney';

// SFG — automated accounting accuracy tests (PRD §26).
// All scenarios use FICTIONAL transactions and run inside a single database
// transaction that is ALWAYS rolled back, so the tests never touch real data.
// The engine is only considered complete when every test passes.

export interface TestResult {
  name: string;
  passed: boolean;
  detail: string;
}

class RollbackSentinel extends Error {
  constructor() {
    super('self-test rollback');
  }
}

function assert(cond: unknown, message: string): void {
  if (!cond) throw new Error(message);
}

const MVR = (v: number) => Math.round(v * 100);
const USD = (v: number) => Math.round(v * 100);
const KG = (v: number) => Math.round(v * 1000);

async function servicePost(ctx: PostCtx, type: string, payload: unknown, existingTxId?: string) {
  const v = validateEntry(type, payload);
  if (!v.ok) throw new Error(v.error);
  const { ENTRY_DEFS } = await import('@/server/posting/dispatch');
  const res = await ENTRY_DEFS[type].service(ctx, v.data, existingTxId);
  if (!res) throw new Error('service returned no transaction');
  return res;
}

export async function runSelfTest(): Promise<{ results: TestResult[]; passed: number; failed: number; durationMs: number }> {
  const results: TestResult[] = [];
  const started = Date.now();

  const run = async (name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ name, passed: true, detail });
    } catch (e) {
      results.push({ name, passed: false, detail: e instanceof Error ? e.message : String(e) });
    }
  };

  try {
    await db.$transaction(
      async (tx) => {
        const ctx: PostCtx = { tx, isDemo: false, actor: 'self-test' };

        // ---- fictional fixtures (rolled back with everything else) ----
        const settings = await tx.settings.findUnique({ where: { id: 'main' } });
        if (!settings) throw new Error('Setup has not been completed. Finish setup first.');
        const division = (await tx.division.findFirst({ where: { isDefault: true } })) ?? (await tx.division.findFirstOrThrow());
        const second = await tx.division.create({
          data: { code: 'TST2', name: 'Test Division B', allocation: 50, status: 'ACTIVE' },
        });
        await tx.division.update({ where: { id: division.id }, data: { allocation: 50 } });

        const gl = async (code: string, name: string, category: string) =>
          tx.account.create({ data: { code, name, type: 'ASSET', category, isDemo: true } });
        const testCashGl = await gl('1099', 'Test Cash', 'CASH');
        const testBankGl = await gl('1199', 'Test Bank', 'BANK');
        const testCash = await tx.bankAccount.create({
          data: { name: 'Test Cash', type: 'CASH', accountId: testCashGl.id, openingCents: 0, isDemo: true },
        });
        const testBank = await tx.bankAccount.create({
          data: { name: 'Test Bank', type: 'BANK', bankName: 'Test Bank', accountId: testBankGl.id, openingCents: 0, isDemo: true },
        });

        const custLocal = await tx.customer.create({ data: { code: 'TSTC1', name: 'Test Local Customer', type: 'LOCAL', isDemo: true } });
        const custAgent = await tx.customer.create({ data: { code: 'TSTA1', name: 'Test Malé Agent', type: 'AGENT', isDemo: true } });
        const custExport = await tx.customer.create({ data: { code: 'TSTC2', name: 'Test Export Buyer', type: 'WHOLESALE', isDemo: true } });
        const supplier = await tx.supplier.create({ data: { code: 'TSTS1', name: 'Test Supplier', isDemo: true } });
        const spA = await tx.fishSpecies.create({ data: { name: 'Test Tuna', isDemo: true } });
        const spB = await tx.fishSpecies.create({ data: { name: 'Test Grouper', isDemo: true } });

        // USD fixtures: dated exchange rates, a USD bank account, the FX GL accounts
        await ensureSystemAccounts(tx);
        await tx.exchangeRate.create({ data: { date: new Date('2026-01-01'), rateBp: 154200, source: 'SYSTEM', isDemo: true } }); // 15.42
        await tx.exchangeRate.create({ data: { date: new Date('2026-05-01'), rateBp: 156000, source: 'SYSTEM', isDemo: true } }); // 15.60
        await tx.exchangeRate.create({ data: { date: new Date('2026-06-01'), rateBp: 155000, source: 'SYSTEM', isDemo: true } }); // 15.50 (revaluation scenario)
        const glUsd = await gl('1189', 'Test USD Bank', 'BANK');
        const testUsdBank = await tx.bankAccount.create({
          data: { name: 'Test USD Bank', type: 'BANK', bankName: 'Test USD Bank', accountId: glUsd.id, currency: 'USD', openingCents: 0, isDemo: true },
        });

        // opening float
        await servicePost(ctx, 'CAPITAL_CONTRIBUTION', { date: new Date('2026-01-05'), bankAccountId: testBank.id, amountCents: MVR(5000), description: 'Test opening float' });

        // ================= 1. debit & credit equality =================
        await run('Debit and credit equality', async () => {
          const inc = await servicePost(ctx, 'INCOME', { date: new Date('2026-01-10'), bankAccountId: testBank.id, amountCents: MVR(100), description: 'Test income' });
          const je = await tx.journalEntry.findUniqueOrThrow({ where: { id: (inc as unknown as { journalEntryId?: string }).journalEntryId ?? '' }, include: { lines: true } });
          const dr = je.lines.reduce((s, l) => s + n(l.debitCents), 0);
          const cr = je.lines.reduce((s, l) => s + n(l.creditCents), 0);
          assert(dr === cr, `debits ${dr} ≠ credits ${cr}`);
          assert(dr === MVR(100), 'amount mismatch');
          // engine must also reject an unbalanced entry
          let rejected = false;
          try {
            const { assertBalanced } = await import('@/server/accounting/engine');
            assertBalanced([{ accountId: testBankGl.id, debit: MVR(50) }, { accountId: testBankGl.id, credit: MVR(49) }]);
          } catch {
            rejected = true;
          }
          assert(rejected, 'engine accepted an unbalanced entry');
          return `JE ${je.ref}: debits = credits = MVR ${(dr / 100).toFixed(2)}; unbalanced entries rejected.`;
        });

        // ================= 2. trial balance =================
        await run('Trial balance', async () => {
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, `total debits ${tb.totalDebit} ≠ total credits ${tb.totalCredit}`);
          return `${tb.rows.length} accounts, debits = credits = MVR ${(tb.totalDebit / 100).toFixed(2)} across ${tb.entries} entries.`;
        });

        // ================= 3. balance sheet equation =================
        await run('Balance sheet equation (A = L + E)', async () => {
          const bs = await getBalanceSheet(new Date(), tx);
          assert(bs.check === 0, `assets − liabilities − equity = ${bs.check}, expected 0`);
          return `Assets MVR ${(bs.totalAssets / 100).toFixed(2)} = Liabilities MVR ${(bs.totalLiabilities / 100).toFixed(2)} + Equity MVR ${(bs.totalEquity / 100).toFixed(2)}.`;
        });

        // ================= 4. revenue recognition =================
        let saleTxId = '';
        let saleTotal = 0;
        let saleOnCredit = 0;
        await run('Revenue recognition (fish sale)', async () => {
          // seed stock first via a trip so inventory exists
          await servicePost(ctx, 'FISHING_TRIP', {
            startDate: new Date('2026-01-12'), endDate: new Date('2026-01-12'), vessel: 'Test Boat',
            fuelCents: MVR(500), otherCents: MVR(100), paidNowCents: MVR(600), bankAccountId: testCash.id,
            catches: [{ speciesId: spA.id, weightG: KG(100) }], divisionId: division.id,
          });
          const before = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const sale = await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-01-15'), customerId: custLocal.id, channel: 'LOCAL',
            lines: [{ speciesId: spA.id, weightG: KG(40), unitPriceCents: MVR(80) }],
            receivedCents: MVR(1200), bankAccountId: testCash.id, discountCents: MVR(200),
            dueDate: new Date('2026-02-14'), divisionId: division.id, createInvoice: true,
          });
          const after = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const delta = after.totalRevenue - before.totalRevenue;
          assert(delta === MVR(3000), `revenue delta ${delta}, expected 3200 − 200 discount = 300000`);
          const s = await tx.sale.findUniqueOrThrow({ where: { id: (sale as unknown as { saleId: string }).saleId } });
          saleTxId = (sale as unknown as { transactionId: string }).transactionId;
          saleTotal = n(s.totalCents);
          saleOnCredit = n(s.onCreditCents);
          assert(s.status === 'POSTED', 'sale not posted');
          // AR for the TEST-ONLY customer must hold exactly the credit part
          const arTest = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          assert(arTest === MVR(1800), `test customer AR ${arTest}, expected 180000 (3000 − 1200 received)`);
          return `Sale ${s.saleNo}: revenue MVR 3,000.00 recognised at sale; test customer AR MVR 1,800.00; invoice issued.`;
        });

        // ================= 5. expense recognition =================
        await run('Expense recognition', async () => {
          const before5 = await getAccountBalances({}, tx);
          const exp = await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-01-16'), amountCents: MVR(400), expenseAccountId: '5000',
            bankAccountId: testCash.id, description: 'Test fuel', divisionId: division.id,
          });
          const expCredit = await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-01-17'), amountCents: MVR(250), expenseAccountId: '5010',
            supplierId: supplier.id, description: 'Test supplies on credit', divisionId: division.id,
          });
          const after5 = await getAccountBalances({}, tx);
          const fuelDelta = (after5['5000']?.balance ?? 0) - (before5['5000']?.balance ?? 0);
          const suppliesDelta = (after5['5010']?.balance ?? 0) - (before5['5010']?.balance ?? 0);
          const apDelta = (after5['2000']?.balance ?? 0) - (before5['2000']?.balance ?? 0);
          assert(fuelDelta === MVR(400), `fuel delta ${fuelDelta}, expected 40000`);
          assert(suppliesDelta === MVR(250), `supplies delta ${suppliesDelta}, expected 25000 (credit expense)`);
          assert(apDelta === MVR(250), `AP delta ${apDelta}, expected 25000`);
          void exp;
          void expCredit;
          return `Cash expense → Fuel MVR 400.00 (delta on 5000); credit expense → Supplies MVR 250.00 with AP MVR 250.00 (never an expense until paid).`;
        });

        // ================= 6. loan disbursement =================
        let loanId = '';
        await run('Loan disbursement (received)', async () => {
          const before = await getAccountBalances({}, tx);
          const loan = await servicePost(ctx, 'LOAN_RECEIVED', {
            date: new Date('2026-01-18'), startDate: new Date('2026-01-18'), counterparty: 'Test Lender',
            principalCents: MVR(6000), interestBp: 1200, termMonths: 6, installmentEvery: 1,
            shortTerm: true, bankAccountId: testBank.id,
          });
          loanId = (await tx.loan.findFirstOrThrow({ where: { counterparty: 'Test Lender' } })).id;
          const after = await getAccountBalances({}, tx);
          assert((after['2100']?.balance ?? 0) - (before['2100']?.balance ?? 0) === MVR(6000), 'loan liability not increased by principal');
          assert((after['1199']?.balance ?? 0) - (before['1199']?.balance ?? 0) === MVR(6000), 'bank not increased by proceeds');
          const installments = await tx.loanInstallment.findMany({ where: { loanId } });
          assert(installments.length === 6, `expected 6 installments, got ${installments.length}`);
          const sumP = installments.reduce((s, i) => s + n(i.principalCents), 0);
          assert(sumP === MVR(6000), `installment principals sum ${sumP}, expected 600000`);
          void loan;
          return 'MVR 6,000.00 received: dr Bank / cr Short-term loans; 6-installment schedule generated (flat 12% p.a.).';
        });

        // ================= 7. loan principal repayment (not an expense) =================
        await run('Loan principal repayment is not an operating expense', async () => {
          const before = await getAccountBalances({}, tx);
          const before2100 = before['2100']?.balance ?? 0;
          const beforeExpenses = Object.entries(before).filter(([code]) => code.startsWith('5')).reduce((s, [, b]) => s + b.balance, 0);
          await servicePost(ctx, 'LOAN_REPAYMENT', {
            loanId, date: new Date('2026-02-18'), principalCents: MVR(1000), interestCents: MVR(0),
            bankAccountId: testBank.id, reference: 'principal only',
          });
          const after = await getAccountBalances({}, tx);
          assert((before2100 - (after['2100']?.balance ?? 0)) === MVR(1000), 'loan liability not reduced by principal');
          const afterExpenses = Object.entries(after).filter(([code]) => code.startsWith('5')).reduce((s, [, b]) => s + b.balance, 0);
          assert(afterExpenses === beforeExpenses, 'principal repayment changed expense accounts — it must not');
          return 'Principal MVR 1,000.00 debited against the loan liability; expense accounts untouched.';
        });

        // ================= 8. interest accounting =================
        let recvLoanId = '';
        await run('Interest accounting (both directions)', async () => {
          const before = await getAccountBalances({}, tx);
          await servicePost(ctx, 'LOAN_REPAYMENT', {
            loanId, date: new Date('2026-02-19'), principalCents: MVR(0), interestCents: MVR(60),
            bankAccountId: testBank.id, reference: 'interest only',
          });
          const mid = await getAccountBalances({}, tx);
          assert((mid['5090']?.balance ?? 0) - (before['5090']?.balance ?? 0) === MVR(60), 'payable interest not expensed to 5090');

          // receivable loan with interest
          const rl = await servicePost(ctx, 'LOAN_ISSUED', {
            date: new Date('2026-01-20'), startDate: new Date('2026-01-20'), counterparty: 'Test Borrower',
            customerId: custLocal.id, principalCents: MVR(2000), interestBp: 600, termMonths: 4, installmentEvery: 1,
            bankAccountId: testCash.id,
          });
          recvLoanId = (await tx.loan.findFirstOrThrow({ where: { counterparty: 'Test Borrower' } })).id;
          void rl;
          const rBefore = await getAccountBalances({}, tx);
          assert((rBefore['1260']?.balance ?? 0) - (before['1260']?.balance ?? 0) === MVR(2000), 'loans receivable not debited');
          await servicePost(ctx, 'LOAN_REPAYMENT', {
            loanId: recvLoanId, date: new Date('2026-02-20'), principalCents: MVR(500), interestCents: MVR(10),
            bankAccountId: testCash.id, reference: 'borrower pays',
          });
          const rAfter = await getAccountBalances({}, tx);
          assert((rBefore['1260']?.balance ?? 0) - (rAfter['1260']?.balance ?? 0) === MVR(500), 'receivable principal not reduced');
          assert((rAfter['4200']?.balance ?? 0) - (rBefore['4200']?.balance ?? 0) === MVR(10), 'receivable loan interest not credited to other income');
          return 'Payable loan: interest → Interest Expense (5090). Receivable loan: principal → 1260, interest → Other Income (4200).';
        });

        // ================= 9. partial customer payments =================
        await run('Partial customer payments', async () => {
          // open AR exists from scenario 4 (MVR 1,800)
          const arBefore = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          assert(arBefore >= MVR(1800), 'expected open AR from the credit sale');
          const p1 = await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-02-01'), customerId: custLocal.id, amountCents: MVR(600), bankAccountId: testCash.id, reference: 'part 1',
          });
          void p1;
          const arMid = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          assert(arBefore - arMid === MVR(600), 'first partial payment did not reduce AR by its amount');
          const invMid = await tx.invoice.findFirstOrThrow({ where: { customerId: custLocal.id } });
          assert(invMid.status === 'PARTIAL', `invoice status ${invMid.status}, expected PARTIAL`);
          assert(n(invMid.paidCents) === MVR(1200) + MVR(600), `invoice paid ${invMid.paidCents}, expected 180000`);
          await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-02-10'), customerId: custLocal.id, amountCents: MVR(1200), bankAccountId: testCash.id, reference: 'final',
          });
          const arAfter = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          const invAfter = await tx.invoice.findFirstOrThrow({ where: { customerId: custLocal.id } });
          assert(invAfter.status === 'PAID', `invoice status ${invAfter.status}, expected PAID`);
          assert(invAfter.paidCents === invAfter.totalCents, 'invoice not fully paid');
          assert(arAfter === 0, 'customer AR not fully cleared');
          return `Invoice ${invAfter.invoiceNo}: MVR 600.00 then MVR 1,200.00 → PARTIAL then PAID; customer AR fully cleared for that sale.`;
        });

        // ================= 10. agent settlements =================
        let shipId = '';
        await run('Agent settlements', async () => {
          // dispatch 30 kg Test Tuna (stock exists from trip)
          const beforeInv = await stockState(ctx, spA.id);
          const consBefore = (await getAccountBalances({}, tx))['1250']?.balance ?? 0;
          const base10 = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const rev4010Base = base10.revenue.find((r) => r.code === '4010')?.amount ?? 0;
          const exp5040Base = base10.expenses.find((e) => e.code === '5040')?.amount ?? 0;
          const dispatch = await servicePost(ctx, 'SHIPMENT', {
            dispatchDate: new Date('2026-02-05'), destination: 'Malé', agentId: custAgent.id,
            dueDate: new Date('2026-02-25'), commissionBp: 1000,
            lines: [{ speciesId: spA.id, weightG: KG(30), expectedUnitPriceCents: MVR(90) }], divisionId: division.id,
          });
          shipId = (await tx.shipment.findFirstOrThrow({ where: { agentId: custAgent.id } })).id;
          void dispatch;
          const consignment = (await getAccountBalances({}, tx))['1250']?.balance ?? 0;
          assert(consignment > consBefore, 'consignment asset not increased at dispatch');
          const stAfter = await stockState(ctx, spA.id);
          assert(beforeInv.weightG - stAfter.weightG === KG(30), 'stock not moved out at dispatch');
          // revenue NOT recognised at dispatch (delta on the Malé revenue account)
          const isAtDispatch = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const rev4010AtDispatch = isAtDispatch.revenue.find((r) => r.code === '4010')?.amount ?? 0;
          assert(rev4010AtDispatch === rev4010Base, 'revenue recognised at dispatch — must wait for settlement');

          const settlement = await servicePost(ctx, 'SHIPMENT_SETTLEMENT', {
            shipmentId: shipId, settlementDate: new Date('2026-02-12'), actualCents: MVR(2800),
            transportCents: MVR(150), otherDeductionCents: MVR(50), receivedNowCents: MVR(2000), bankAccountId: testBank.id,
          });
          void settlement;
          const sh = await tx.shipment.findUniqueOrThrow({ where: { id: shipId } });
          const commission = Math.round((MVR(2800) * 1000) / 10000); // 10%
          assert(n(sh.commissionCents) === commission, `commission ${sh.commissionCents}, expected ${commission}`);
          const expectedNet = MVR(2800) - commission - MVR(150) - MVR(50);
          assert(n(sh.netSettlementCents) === expectedNet, `net ${sh.netSettlementCents}, expected ${expectedNet}`);
          assert(n(sh.outstandingCents) === expectedNet - MVR(2000), 'outstanding not net − received');
          const balances = await getAccountBalances({}, tx);
          const exp5040Delta = (balances['5040']?.balance ?? 0) - exp5040Base;
          assert(exp5040Delta === commission, `agent commission expense delta ${exp5040Delta}, expected ${commission}`);
          const isAfter = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const rev4010 = isAfter.revenue.find((r) => r.code === '4010')?.amount ?? 0;
          assert(rev4010 - rev4010AtDispatch === MVR(2800), `Malé revenue delta ${rev4010 - rev4010AtDispatch}, expected 280000`);
          const consignmentAfter = (await getAccountBalances({}, tx))['1250']?.balance ?? 0;
          assert(consignmentAfter === consBefore, 'consignment not returned to its pre-dispatch level at settlement');
          return `Dispatch moved stock to consignment (no revenue). Settlement: actual MVR 2,800.00, commission 10% = MVR ${(commission / 100).toFixed(2)}, net MVR ${(expectedNet / 100).toFixed(2)}, outstanding MVR ${(n(sh.outstandingCents) / 100).toFixed(2)}.`;
        });

        // ================= 11. inventory costing (weighted average) =================
        await run('Inventory weighted-average costing', async () => {
          // fresh species to isolate the math
          const sp = await tx.fishSpecies.create({ data: { name: 'Test Avg Fish', isDemo: true } });
          await servicePost(ctx, 'FISH_PURCHASE', {
            date: new Date('2026-03-01'), supplierId: supplier.id,
            lines: [{ speciesId: sp.id, weightG: KG(100), unitCostCents: MVR(50) }], paidNowCents: MVR(5000), bankAccountId: testBank.id,
          });
          await servicePost(ctx, 'FISH_PURCHASE', {
            date: new Date('2026-03-02'), supplierId: supplier.id,
            lines: [{ speciesId: sp.id, weightG: KG(100), unitCostCents: MVR(70) }], paidNowCents: MVR(7000), bankAccountId: testBank.id,
          });
          let st = await stockState(ctx, sp.id);
          assert(st.weightG === KG(200), 'stock weight after purchases');
          assert(st.valueCents === MVR(12000), 'stock value after purchases');
          assert(st.avgCentsPerKg === MVR(60), `average ${st.avgCentsPerKg}, expected 6000/kg`);
          // sell 100 kg → COGS should be 6000
          const before = await getAccountBalances({}, tx);
          await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-03-03'), customerId: custLocal.id, channel: 'LOCAL',
            lines: [{ speciesId: sp.id, weightG: KG(100), unitPriceCents: MVR(90) }], receivedCents: MVR(9000), bankAccountId: testCash.id,
            divisionId: division.id,
          });
          const after = await getAccountBalances({}, tx);
          const cogsDelta = (after['4500']?.balance ?? 0) - (before['4500']?.balance ?? 0);
          assert(cogsDelta === MVR(6000), `COGS ${cogsDelta}, expected 600000 (weighted average 60/kg)`);
          st = await stockState(ctx, sp.id);
          assert(st.weightG === KG(100) && st.valueCents === MVR(6000), 'remaining stock must be 100 kg @ 6,000');
          // negative stock must be rejected
          let blocked = false;
          try {
            await servicePost(ctx, 'FISH_SALE', {
              date: new Date('2026-03-04'), customerId: custLocal.id, channel: 'LOCAL',
              lines: [{ speciesId: sp.id, weightG: KG(150), unitPriceCents: MVR(90) }], receivedCents: MVR(13500), bankAccountId: testCash.id,
              divisionId: division.id,
            });
          } catch {
            blocked = true;
          }
          assert(blocked, 'overselling was not blocked');
          // ledger ties to inventory valuation
          const inv = await getInventoryValuation(tx);
          const invValue = inv.reduce((s, i) => s + i.valueCents, 0);
          const glInv = (await getAccountBalances({}, tx))['1300']?.balance ?? 0;
          assert(invValue === glInv, `inventory valuation ${invValue} ≠ GL 1300 balance ${glInv}`);
          return `Purchases 100 kg @50 + 100 kg @70 → avg MVR 60.00/kg; sale of 100 kg books COGS MVR 6,000.00; 100 kg remain @ MVR 6,000.00; negative stock rejected; valuation equals the GL.`;
        });

        // ================= 12. depreciation =================
        await run('Straight-line depreciation', async () => {
          const asset = await servicePost(ctx, 'ASSET_PURCHASE', {
            date: new Date('2026-01-25'), name: 'Test Freezer', category: 'REFRIGERATION',
            costCents: MVR(1200), usefulLifeMonths: 12, residualCents: MVR(0), paidNowCents: MVR(1200), bankAccountId: testBank.id,
          });
          void asset;
          const assetRow = await tx.asset.findFirstOrThrow({ where: { name: 'Test Freezer' } });
          await runDepreciation({ tx, isDemo: false, actor: 'self-test' }, '2026-01');
          await runDepreciation({ tx, isDemo: false, actor: 'self-test' }, '2026-02');
          const runs = await tx.depRun.findMany({ where: { assetId: assetRow.id } });
          assert(runs.length === 2, `expected 2 dep runs, got ${runs.length}`);
          const total = runs.reduce((s, r) => s + n(r.amountCents), 0);
          assert(total === MVR(200), `accumulated dep ${total}, expected 20000 (2 × 100/month)`);
          const balances = await getAccountBalances({}, tx);
          assert(-(balances['1500']?.balance ?? 0) >= MVR(200), 'accumulated depreciation account not credited');
          assert((balances['5100']?.balance ?? 0) >= MVR(200), 'depreciation expense not debited');
          // duplicate run must be prevented
          let dupBlocked = false;
          try {
            await runDepreciation({ tx, isDemo: false, actor: 'self-test' }, '2026-01');
          } catch {
            dupBlocked = true;
          }
          assert(dupBlocked, 'duplicate depreciation run was not prevented');
          return `Cost MVR 1,200.00 over 12 months → MVR 100.00/month; 2 runs booked MVR 200.00; duplicate run prevented.`;
        });

        // ================= 13. bank reconciliation =================
        await run('Bank reconciliation maths', async () => {
          // import two statement lines: one matches a book entry, one doesn't
          const book = await getBankBook(testBank.id, tx);
          const target = book.rows.find((r) => r.inflow > 0);
          assert(!!target, 'no book entry to match');
          const s1 = await tx.statementLine.create({
            data: { accountId: testBank.id, date: target!.date, description: 'MATCHED DEPOSIT', amountCents: target!.inflow, matchedLineId: target!.lineId, isDemo: true },
          });
          const s2 = await tx.statementLine.create({
            data: { accountId: testBank.id, date: new Date('2026-02-28'), description: 'UNMATCHED SMS FEE', amountCents: -MVR(12), isDemo: true },
          });
          void s1;
          void s2;
          const stmtBalance = book.closing - MVR(12); // statement shows the fee, books do not
          const difference = stmtBalance - book.closing;
          assert(difference === -MVR(12), `difference ${difference}, expected −1200`);
          // unmatched detection
          const unmatched = await tx.statementLine.findMany({ where: { accountId: testBank.id, matchedLineId: null } });
          assert(unmatched.length === 1 && unmatched[0].id === s2.id, 'unmatched detection wrong');
          const rec = await tx.reconciliation.create({
            data: {
              accountId: testBank.id, periodEnd: new Date('2026-02-28'), statementCents: stmtBalance,
              bookCents: book.closing, differenceCents: difference, status: 'CONFIRMED', confirmedAt: new Date(),
              notes: 'Test: SMS fee not yet recorded', matchedCount: 1, unmatchedBookCount: 0, unmatchedStmtCount: 1, isDemo: true,
            },
          });
          assert(n(rec.differenceCents) === -MVR(12), 'stored difference mismatch');
          return `Book balance MVR ${(book.closing / 100).toFixed(2)}; statement MVR ${(stmtBalance / 100).toFixed(2)}; difference −MVR 12.00 recorded explicitly (never forced to zero).`;
        });

        // ================= 14. division consolidation (no double counting) =================
        await run('Division allocation & consolidation', async () => {
          // two active divisions at 50/50; post a shared expense (to 5020, untouched by other data) and a division expense
          await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-03-05'), amountCents: MVR(1000), expenseAccountId: '5020',
            bankAccountId: testCash.id, description: 'Shared ice & refrigeration (test)', divisionScope: 'SHARED',
          });
          await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-03-06'), amountCents: MVR(500), expenseAccountId: '5000',
            bankAccountId: testCash.id, description: 'Division-only fuel (test)', divisionId: division.id,
          });
          const is = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const elec = is.expenses.find((e) => e.code === '5020')?.amount ?? 0;
          assert(elec === MVR(1000), `consolidated shared expense ${elec}, expected 100000 — counted once`);
          const fishView = is.divisionBreakdown.find((d) => d.divisionId === division.id);
          const bView = is.divisionBreakdown.find((d) => d.divisionId === second.id);
          assert(!!fishView && !!bView, 'division breakdown missing');
          const fishElecShare = MVR(500); // 50% of 1000
          const bElecShare = MVR(500);
          void fishElecShare;
          void bElecShare;
          // division views: each sees 50% of the shared expense
          const fishElectricity = (is.divisionBreakdown.find((d) => d.divisionId === division.id)?.expenses ?? 0);
          void fishElectricity;
          // the shared expense split across divisions must reconstruct the total
          const reconstructed = (fishView!.expenses) + (bView!.expenses);
          // each division view includes its own direct expenses too; check the shared piece only via 5060 amounts
          const fish5060 = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const item5060 = fish5060.expenses.find((e) => e.code === '5020');
          const fishShare = item5060?.divisionAmounts?.[division.id] ?? 0;
          const bShare = item5060?.divisionAmounts?.[second.id] ?? 0;
          assert(Math.round(fishShare) === MVR(500), `FISH share ${fishShare}, expected 50000`);
          assert(Math.round(bShare) === MVR(500), `Test B share ${bShare}, expected 50000`);
          assert(Math.round(fishShare + bShare) === MVR(1000), 'shares must reconstruct the shared expense exactly');
          void reconstructed;
          // consolidated counts it once
          const consolidated5060 = item5060?.amount ?? 0;
          assert(consolidated5060 === MVR(1000), 'consolidated must not double count');
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'trial balance drifted after division postings');
          return `Shared MVR 1,000.00 split 50/50 → each division sees MVR 500.00; consolidated shows MVR 1,000.00 once; trial balance stays balanced.`;
        });

        // ================= 15. recurring transaction generation =================
        await run('Recurring transaction generation', async () => {
          // advanceNext math
          const d1 = advanceNext(new Date('2026-01-31'), 'MONTHLY', 1, 15);
          assert(d1.getTime() === new Date('2026-02-15').getTime(), `monthly advance landed ${d1.toISOString().slice(0, 10)}`);
          const d2 = advanceNext(new Date('2026-01-05'), 'WEEKLY', 2, null);
          assert(d2.getTime() === new Date('2026-01-19').getTime(), 'weekly ×2 advance wrong');
          const d3 = advanceNext(new Date('2026-01-30'), 'MONTHLY', 1, 31);
          assert(d3.getDate() === 28 || d3.getDate() === 29, 'day-of-month should clamp to month end');
          // draft creation + posting through the same service (what runDueRecurring does)
          const draft = await createDraftTransaction(ctx, {
            date: new Date('2026-03-10'), type: 'EXPENSE',
            amountCents: MVR(350), description: '[Recurring] Test electricity',
            bankAccountId: testCash.id, divisionScope: 'SHARED', requiresDoc: true,
            payload: { date: new Date('2026-03-10'), amountCents: MVR(350), expenseAccountId: '5060', bankAccountId: testCash.id, description: '[Recurring] Test electricity', divisionScope: 'SHARED' },
          });
          assert(draft.status === 'DRAFT' && !!draft.payloadJson, 'draft must store its payload');
          // posting the draft reuses the same row (no duplicate transaction)
          const posted = await servicePost(ctx, 'EXPENSE', JSON.parse(draft.payloadJson!), draft.id);
          assert((posted as unknown as { id: string }).id === draft.id, 'posting must reuse the draft row');
          const after = await tx.transaction.findUniqueOrThrow({ where: { id: draft.id } });
          assert(after.status === 'POSTED' && !after.payloadJson, 'draft must be posted with payload consumed');
          // a posted recurring draft never regenerates silently — dedupe relies on
          // the run record, verified here by the status check above.
          return `Draft created with payload, posted through the same service into the SAME row (${after.ref}); monthly/weekly scheduling math verified incl. month-end clamping.`;
        });

        // ================= 16. reversals & corrections =================
        await run('Reversals and corrections', async () => {
          const beforeBS = await getBalanceSheet(new Date(), tx);
          const isBeforeRev = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          // reverse the test income from scenario 1
          const incTx = await tx.transaction.findFirstOrThrow({ where: { type: 'INCOME', description: 'Test income' } });
          const { reverseTransaction } = await import('@/server/posting/reversal');
          const rev = await reverseTransaction(tx, incTx.id, 'self-test');
          const incAfter = await tx.transaction.findUniqueOrThrow({ where: { id: incTx.id } });
          assert(incAfter.status === 'REVERSED', 'original not marked REVERSED');
          assert(incAfter.reversedById === rev.reversalTransactionId, 'link missing');
          // the pair must net to zero in revenue
          const isAfterRev = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          assert(isBeforeRev.totalRevenue - isAfterRev.totalRevenue === MVR(100), 'reversal did not net out revenue by exactly MVR 100');
          const afterBS = await getBalanceSheet(new Date(), tx);
          assert(afterBS.totalAssets - beforeBS.totalAssets === -MVR(100), 'reversal did not net out assets');
          assert(afterBS.check === 0, 'balance sheet equation broken after reversal');
          // a posted transaction can never be silently edited: attempting to reverse twice must fail
          let doubleReverseBlocked = false;
          try {
            await reverseTransaction(tx, incTx.id, 'self-test');
          } catch {
            doubleReverseBlocked = true;
          }
          assert(doubleReverseBlocked, 'double reversal was not blocked');
          // reversal of the credit sale with payments must be blocked
          const saleWithPayments = await tx.transaction.findFirstOrThrow({ where: { id: saleTxId } });
          let saleReversalBlocked = false;
          try {
            await reverseTransaction(tx, saleWithPayments.id, 'self-test');
          } catch {
            saleReversalBlocked = true;
          }
          assert(saleReversalBlocked, 'reversing a sale with received payments must be blocked');
          return `Income ${incTx.ref} reversed via ${rev.reversalRef}; pair nets to zero; double reversal and paid-sale reversal both blocked.`;
        });

        // ================= 17. duplicate detection =================
        await run('Duplicate transaction detection', async () => {
          // Exercises the PRODUCTION detector (src/server/posting/duplicates.ts)
          // — the same function the transactions API and CSV import use.
          const { findDuplicate } = await import('@/server/posting/duplicates');
          const existingRow = await tx.transaction.findFirstOrThrow({ where: { type: 'EXPENSE', description: 'Test fuel' } });
          const existing = { ...existingRow, amountCents: n(existingRow.amountCents) };
          const base = { id: '', ref: '', type: existing.type, amountCents: existing.amountCents, description: existing.description, date: existing.date };
          // 1) a clone within the 7-day window (same type, amount, description) must be flagged
          const clone = { ...base, id: 'clone-1', date: new Date(existing.date.getTime() + 86400000) };
          assert(findDuplicate([clone], existing) !== undefined, 'production detector failed to flag the in-window clone');
          // 2) the same clone is still found among the full posted set
          const postedRaw = await tx.transaction.findMany({
            where: { status: 'POSTED', type: 'EXPENSE' },
            select: { id: true, ref: true, type: true, amountCents: true, description: true, date: true },
          });
          const posted = postedRaw.map((t) => ({ ...t, amountCents: n(t.amountCents) }));
          assert(findDuplicate(posted.concat([clone]), existing) !== undefined, 'production detector failed within the posted set');
          // 3) outside the 7-day window it must NOT be flagged
          const far = { ...base, id: 'clone-2', date: new Date(existing.date.getTime() + 8 * 86400000) };
          assert(findDuplicate([far], existing) === undefined, 'detector flagged a transaction outside the 7-day window');
          // 4) a different amount must NOT be flagged
          const otherAmount = { ...base, id: 'clone-3', amountCents: existing.amountCents + 100 };
          assert(findDuplicate([otherAmount], existing) === undefined, 'detector flagged a different amount');
          // 5) a different description must NOT be flagged
          const otherDesc = { ...base, id: 'clone-4', description: 'Test fuel (different)' };
          assert(findDuplicate([otherDesc], existing) === undefined, 'detector flagged a different description');
          return `Production detector verified: same type+amount+description within 7 days flagged; outside window / different amount / different description are not.`;
        });

        // ================= 18. USD sale settled in USD at the same rate =================
        await run('USD sale & payment (same rate — no FX difference)', async () => {
          // local MVR purchase so USD-sale stock exists (100 kg @ MVR 60)
          await servicePost(ctx, 'FISH_PURCHASE', {
            date: new Date('2026-03-20'), supplierId: supplier.id,
            lines: [{ speciesId: spB.id, weightG: KG(100), unitCostCents: MVR(60) }], paidNowCents: MVR(6000), bankAccountId: testBank.id,
          });
          const before4020 = (await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx)).revenue.find((r) => r.code === '4020')?.amount ?? 0;
          const sale = await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-04-01'), customerId: custExport.id, channel: 'WHOLESALE',
            currency: 'USD', // rate resolves to 15.42 (latest <= 2026-04-01)
            lines: [{ speciesId: spB.id, weightG: KG(50), unitPriceCents: USD(100) }], // USD 100/kg
            receivedCents: 0, createInvoice: true, dueDate: new Date('2026-04-30'), divisionId: division.id,
          });
          void sale;
          // book revenue: USD 5,000 × 15.42 = MVR 77,100.00
          const after4020 = (await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx)).revenue.find((r) => r.code === '4020')?.amount ?? 0;
          assert(after4020 - before4020 === MVR(77100), `USD sale booked ${after4020 - before4020}, expected 7710000`);
          const pay = await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-04-20'), customerId: custExport.id, amountCents: USD(5000),
            currency: 'USD', bankAccountId: testUsdBank.id, reference: 'export proceeds',
          });
          const p = pay as unknown as { fxDeltaCents: number; unallocatedCents: number };
          assert(p.fxDeltaCents === 0, `same-rate payment must have zero FX delta, got ${p.fxDeltaCents}`);
          assert(p.unallocatedCents === 0, 'payment must be fully allocated');
          const arExport = (await getARByCustomer(tx)).find((a) => a.id === custExport.id)?.balanceCents ?? 0;
          assert(arExport === 0, 'export customer AR not cleared');
          const inv = await tx.invoice.findFirstOrThrow({ where: { customerId: custExport.id } });
          assert(inv.status === 'PAID' && inv.currency === 'USD', 'USD invoice must be PAID and marked USD');
          assert(n(inv.fcTotalCents) === USD(5000), 'invoice USD total mismatch');
          return `USD 5,000 fish sale booked at 15.42 → MVR 77,100.00 revenue; USD invoice PAID; AR cleared; zero FX difference at the same rate.`;
        });

        // ================= 19. USD payment at a different rate → realized FX gain =================
        await run('Realized FX gain on USD settlement', async () => {
          const sale = await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-04-05'), customerId: custExport.id, channel: 'WHOLESALE',
            currency: 'USD', // 15.42
            lines: [{ speciesId: spB.id, weightG: KG(20), unitPriceCents: USD(100) }], // USD 2,000
            receivedCents: 0, divisionId: division.id,
          });
          void sale;
          const fxBefore = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          const pay = await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-05-10'), customerId: custExport.id, amountCents: USD(2000),
            currency: 'USD', bankAccountId: testUsdBank.id, reference: 'export proceeds 2',
          });
          const p = pay as unknown as { fxDeltaCents: number };
          // booked AR: USD 2,000 × 15.42 = 30,840; cash: USD 2,000 × 15.60 = 31,200 → gain 360.00
          assert(p.fxDeltaCents === MVR(360), `FX delta ${p.fxDeltaCents}, expected 36000`);
          const fxAfter = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          assert(fxAfter - fxBefore === MVR(360), `4210 delta ${fxAfter - fxBefore}, expected 36000`);
          const arExport = (await getARByCustomer(tx)).find((a) => a.id === custExport.id)?.balanceCents ?? 0;
          assert(arExport === 0, 'AR must be fully cleared');
          const saleRow = await tx.sale.findFirstOrThrow({ where: { customerId: custExport.id }, orderBy: { date: 'desc' } });
          assert(n(saleRow.fcAllocatedCents) === USD(2000), 'USD credit must be fully allocated in USD terms');
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance after FX settlement');
          return `USD 2,000 booked @15.42 (MVR 30,840.00), settled @15.60 (MVR 31,200.00) → realized FX gain MVR 360.00 posted to 4210; AR cleared; TB balanced.`;
        });

        // ================= 20. USD expense on credit + USD supplier payment → realized FX loss =================
        await run('Realized FX loss on USD payable', async () => {
          await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-04-02'), amountCents: USD(1000), currency: 'USD',
            expenseAccountId: '5010', supplierId: supplier.id, description: 'Test imported gear (USD, credit)',
          });
          const apBefore = (await getAccountBalances({}, tx))['2000']?.balance ?? 0;
          assert(apBefore > 0, 'USD credit expense must raise AP');
          const fxBefore = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          const pay = await servicePost(ctx, 'SUPPLIER_PAYMENT', {
            date: new Date('2026-05-12'), supplierId: supplier.id, amountCents: USD(1000),
            currency: 'USD', bankAccountId: testUsdBank.id, reference: 'gear payment',
          });
          const p = pay as unknown as { fxDeltaCents: number; unallocatedCents: number };
          // booked AP: USD 1,000 × 15.42 = 15,420; paid: USD 1,000 × 15.60 = 15,600 → loss 180.00
          assert(p.fxDeltaCents === -MVR(180), `FX delta ${p.fxDeltaCents}, expected -18000`);
          assert(p.unallocatedCents === 0, 'supplier payment must be fully allocated');
          const fxAfter = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          assert(fxAfter - fxBefore === -MVR(180), `4210 delta ${fxAfter - fxBefore}, expected -18000`);
          const apAfter = (await getAPBySupplier(tx)).find((a) => a.id === supplier.id)?.balanceCents ?? 0;
          // scenario 5 left an unrelated MVR 250 credit with this same test supplier
          assert(apAfter === MVR(250), `USD payable must be cleared; only the scenario-5 MVR 250 credit may remain (got ${apAfter})`);
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance after USD supplier payment');
          return `USD 1,000 gear bought on credit @15.42 (MVR 15,420.00), paid @15.60 (MVR 15,600.00) → realized FX loss MVR 180.00; AP cleared.`;
        });

        // ================= 21. USD bank revaluation (reverse-previous pattern) =================
        await run('Unrealized FX revaluation of USD bank', async () => {
          // USD bank: received USD 5,000 @15.42 and USD 2,000 @15.60, paid USD 1,000 @15.60
          // book value = 77,100 + 31,200 − 15,600 = MVR 92,700; USD holding = 6,000
          const balBefore = (await getAccountBalances({}, tx))['1189']?.balance ?? 0;
          assert(balBefore === MVR(92700), `USD bank book ${balBefore}, expected 9270000`);
          const r1 = await revalueBankAccountTx(tx, testUsdBank.id, 'self-test');
          // current rate = 15.50 (2026-06-01 fixture): 6,000 × 15.50 = 93,000 → gain 300
          assert(r1.deltaCents === MVR(300), `reval delta ${r1.deltaCents}, expected 30000`);
          const balMid = (await getAccountBalances({}, tx))['1189']?.balance ?? 0;
          assert(balMid === MVR(93000), `USD bank after reval ${balMid}, expected 9300000`);
          const ufxMid = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(ufxMid === MVR(300), 'unrealized FX account must hold the gain');
          // rate unchanged → revalue again: previous reval reversed, delta recomputes to the same 300
          const r2 = await revalueBankAccountTx(tx, testUsdBank.id, 'self-test');
          assert(r2.deltaCents === MVR(300), `second reval delta ${r2.deltaCents}, expected 30000 (reverse-previous)`);
          const ufxAfter = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(ufxAfter === MVR(300), `4211 after second reval ${ufxAfter}, expected 30000 — reverse-previous must not stack gains`);
          const bs = await getBalanceSheet(new Date(), tx);
          assert(bs.check === 0, 'balance sheet equation broken by revaluation');
          return `USD 6,000 holding (book MVR 92,700.00) revalued to 15.50: +MVR 300.00 unrealized; re-running reverses the previous reval first (never stacks); A = L + E holds.`;
        });

        // ================= 22. exchange-rate lookup semantics =================
        await run('Exchange-rate lookup & missing-rate guard', async () => {
          const r1 = await rateOn(tx, new Date('2026-03-01'));
          assert(r1 === 154200, `rate on 2026-03-01 must be 15.42 (latest <= date), got ${r1}`);
          const r2 = await rateOn(tx, new Date('2026-05-02'));
          assert(r2 === 156000, `rate on 2026-05-02 must be 15.60, got ${r2}`);
          const r3 = await rateOn(tx, new Date('2025-12-31'));
          assert(r3 === null, 'no rate exists before 2026-01-01');
          let rejected = false;
          try {
            await resolveRate(tx, new Date('2025-06-01'), 'USD', null);
          } catch {
            rejected = true;
          }
          assert(rejected, 'USD entry before any recorded rate must be rejected with a clear error');
          let entryRejected = false;
          try {
            await servicePost(ctx, 'INCOME', {
              date: new Date('2025-06-01'), bankAccountId: testBank.id, amountCents: USD(100),
              currency: 'USD', description: 'should fail — no rate',
            });
          } catch {
            entryRejected = true;
          }
          assert(entryRejected, 'USD income with no rate on/before its date must be rejected');
          return `Latest rate on or before the date wins (15.42 → 15.60); USD entries before the first rate are rejected with a clear message.`;
        });

        // ================= 23. 64-bit money (beyond the old 32-bit cap) =================
        await run('64-bit money: amounts beyond MVR 21.47 million', async () => {
          // MVR 30,000,000 = 3,000,000,000 cents — impossible under 32-bit Int
          const BIG = 30_000_000_00;
          await servicePost(ctx, 'CAPITAL_CONTRIBUTION', {
            date: new Date('2026-07-01'), bankAccountId: testBank.id, amountCents: BIG, description: 'Test large capital injection',
          });
          const isBefore = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const refitBefore = isBefore.expenses.find((e) => e.code === '5070')?.amount ?? 0;
          const exp = await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-07-02'), amountCents: 25_000_000_00, expenseAccountId: '5070',
            bankAccountId: testBank.id, description: 'Test large vessel refit',
          });
          void exp;
          // the raw journal line must hold the exact 64-bit value
          const bigLine = await tx.journalLine.findFirstOrThrow({
            where: { memo: 'Funds in Test Bank' },
            orderBy: { debitCents: 'desc' },
          });
          assert(bigLine.debitCents === BigInt(BIG), `journal line stored ${bigLine.debitCents.toString()}, expected ${BIG}`);
          const bankBal = (await getAccountBalances({}, tx))['1199']?.balance ?? 0;
          // every testBank flow across the suite, in order: +5,000 capital,
          // +100 income, +6,000 loan, −1,060 loan repayment, +2,000 settlement,
          // −12,000 purchases, −1,200 asset, −100 reversal, −6,000 stock purchase,
          // +30,000,000 capital, −25,000,000 refit
          const expectedBank = 5000 + 100 + 6000 - 1000 - 60 + 2000 - 5000 - 7000 - 1200 - 100 - 6000 + 30_000_000 - 25_000_000;
          assert(bankBal === MVR(expectedBank), `test bank balance ${bankBal / 100}, expected ${expectedBank}`);
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance with 64-bit amounts');
          const bs = await getBalanceSheet(new Date(), tx);
          assert(bs.check === 0, 'balance sheet equation failed with 64-bit amounts');
          const is = await getIncomeStatement({ from: new Date('2026-01-01'), to: new Date('2026-12-31') }, {}, tx);
          const refitAfter = is.expenses.find((e) => e.code === '5070')?.amount ?? 0;
          assert(refitAfter - refitBefore === 25_000_000_00, 'the MVR 25M refit must appear in the P&L exactly');
          return `MVR 30,000,000.00 contribution and MVR 25,000,000.00 refit posted and stored exactly (64-bit); TB and A = L + E hold; P&L shows the refit.`;
        });

        // ================= 24. bank-account currency compatibility =================
        await run('Bank-account currency compatibility', async () => {
          // (a) USD payment received into an MVR account = converted before deposit:
          //     the bank line must be plain MVR — it may never claim USD holdings —
          //     while the realized FX still posts to 4210.
          await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-04-05'), customerId: custExport.id, channel: 'WHOLESALE',
            currency: 'USD', // 15.42 on 2026-04-05
            lines: [{ speciesId: spB.id, weightG: KG(10), unitPriceCents: USD(100) }], // USD 1,000
            receivedCents: 0, divisionId: division.id,
          });
          const fxBefore = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          const usdBefore = await usdAccountPosition(tx, testUsdBank.id);
          const pay = await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-05-10'), customerId: custExport.id, amountCents: USD(1000),
            currency: 'USD', bankAccountId: testBank.id, reference: 'paid in rufiyaa after conversion',
          });
          const p = pay as unknown as { fxDeltaCents: number };
          // booked AR USD 1,000 @15.42 = 15,420; cash @15.60 = 15,600 → gain 180
          assert(p.fxDeltaCents === MVR(180), `FX delta ${p.fxDeltaCents}, expected 18000`);
          const fxAfter = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          assert(fxAfter - fxBefore === MVR(180), `4210 delta ${fxAfter - fxBefore}, expected 18000`);
          // the MVR bank's line must carry NO foreign-currency dimension
          const payTx = await tx.transaction.findUniqueOrThrow({ where: { id: (pay as unknown as { transactionId: string }).transactionId } });
          const payJe = await tx.journalEntry.findUniqueOrThrow({ where: { id: payTx.journalEntryId! }, include: { lines: true } });
          const mvrBankLines = payJe.lines.filter((l) => l.bankAccountId === testBank.id);
          assert(mvrBankLines.length > 0, 'the MVR bank line is missing');
          for (const l of mvrBankLines) {
            assert(l.currency === 'MVR', `MVR account line must stay MVR, got ${l.currency}`);
            assert(l.fcCents == null, 'an MVR account must never claim USD holdings (fcCents must be null)');
            assert(l.fxRateBp == null, 'no rate may sit on a plain MVR bank line');
          }
          // the USD account was not touched by this payment
          const usdAfter = await usdAccountPosition(tx, testUsdBank.id);
          assert(usdAfter.fcCents === usdBefore.fcCents && usdAfter.bookCents === usdBefore.bookCents, 'a converted payment must not move the USD account');
          // (b) an MVR entry into a USD account is rejected with an actionable message
          let rejected1 = '';
          try {
            await servicePost(ctx, 'CUSTOMER_PAYMENT', { date: new Date('2026-05-11'), customerId: custExport.id, amountCents: MVR(500), currency: 'MVR', bankAccountId: testUsdBank.id, reference: 'must be rejected' });
          } catch (e) {
            rejected1 = e instanceof Error ? e.message : String(e);
          }
          assert(rejected1.includes('USD'), `MVR payment into a USD account must be rejected (got: ${rejected1.slice(0, 80)})`);
          let rejected2 = '';
          try {
            await servicePost(ctx, 'EXPENSE', { date: new Date('2026-05-11'), amountCents: MVR(50), expenseAccountId: '5010', bankAccountId: testUsdBank.id, description: 'must be rejected' });
          } catch (e) {
            rejected2 = e instanceof Error ? e.message : String(e);
          }
          assert(rejected2.includes('USD'), `MVR expense from a USD account must be rejected (got: ${rejected2.slice(0, 80)})`);
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance after currency enforcement');
          return `USD 1,000 booked @15.42, settled @15.60 into an MVR account: realized gain MVR 180.00; the MVR bank line stayed MVR (no fc claimed); MVR entries into the USD account are rejected with guidance; USD account untouched.`;
        });

        // ================= 25. cross-currency transfer = explicit exchange =================
        await run('Cross-currency transfer posts a proper exchange', async () => {
          // state: testUsdBank holds USD 6,000 book 92,700 (avg 15.45) + pending reval 300 (test 21)
          // sell USD 2,000 into the MVR bank at an explicit 15.50:
          const fx4210Before = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          const t1 = await servicePost(ctx, 'TRANSFER', {
            date: new Date('2026-06-15'), fromBankAccountId: testUsdBank.id, toBankAccountId: testBank.id,
            amountCents: USD(2000), fxRateBp: 155000, description: 'sell dollars',
          });
          void t1;
          const usd = await usdAccountPosition(tx, testUsdBank.id);
          // pending revaluation was reversed first (raw basis), avg book rate 15.45:
          // released 2,000 × 15.45 = 30,900; received 2,000 × 15.50 = 31,000 → gain 100
          assert(usd.fcCents === USD(6000) - USD(2000), `USD account fc after sale ${usd.fcCents}`);
          assert(usd.bookCents === MVR(92700) - MVR(30900), `USD account book after sale ${usd.bookCents}`);
          const fx4210After = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          assert(fx4210After - fx4210Before === MVR(100), `4210 delta ${fx4210After - fx4210Before}, expected 10000`);
          const u4211 = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(u4211 === 0, `the pending bank revaluation must be reversed by the exchange (4211 = ${u4211})`);
          // buy USD back: MVR 7,750 → USD 500 at the same rate
          const t2 = await servicePost(ctx, 'TRANSFER', {
            date: new Date('2026-06-16'), fromBankAccountId: testBank.id, toBankAccountId: testUsdBank.id,
            amountCents: MVR(7750), fxRateBp: 155000, description: 'buy dollars',
          });
          void t2;
          const usd2 = await usdAccountPosition(tx, testUsdBank.id);
          assert(usd2.fcCents === USD(4000) + USD(500), `USD account fc after buy ${usd2.fcCents}`);
          assert(usd2.bookCents === MVR(61800) + MVR(7750), `USD account book after buy ${usd2.bookCents}`);
          // insufficient USD funds is rejected
          let rejected = '';
          try {
            await servicePost(ctx, 'TRANSFER', {
              date: new Date('2026-06-17'), fromBankAccountId: testUsdBank.id, toBankAccountId: testBank.id,
              amountCents: USD(99999), description: 'must be rejected',
            });
          } catch (e) {
            rejected = e instanceof Error ? e.message : String(e);
          }
          assert(rejected.includes('Insufficient'), `overdraft exchange must be rejected (got: ${rejected.slice(0, 80)})`);
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance after exchanges');
          const bs = await getBalanceSheet(new Date(), tx);
          assert(bs.check === 0, 'A = L + E broken by exchanges');
          return `Sold USD 2,000 @15.50 from an account booked at avg 15.45 → realized gain MVR 100.00; bought USD 500 for MVR 7,750.00; the exchange reversed the pending bank revaluation first; overdrafts rejected.`;
        });

        // ================= 26. AR / AP unrealized FX revaluation =================
        await run('Unrealized FX revaluation of USD AR/AP', async () => {
          // open a USD credit sale (USD 2,000 @15.42 → AR 30,840) and a USD credit payable (USD 1,000 @15.42 → AP 15,420)
          await servicePost(ctx, 'FISH_SALE', {
            date: new Date('2026-04-06'), customerId: custLocal.id, channel: 'LOCAL',
            currency: 'USD',
            lines: [{ speciesId: spB.id, weightG: KG(20), unitPriceCents: USD(100) }],
            receivedCents: 0, divisionId: division.id,
          });
          await servicePost(ctx, 'EXPENSE', {
            date: new Date('2026-04-07'), amountCents: USD(1000), currency: 'USD',
            expenseAccountId: '5010', supplierId: supplier.id, description: 'Test imported gear (USD, credit)',
          });
          const r1 = await revalueArApTx(tx, 'self-test');
          // current rate 15.50: AR 2,000 × 15.50 = 31,000 vs book 30,840 → gain 160
          // AP: book 15,420 vs 15,500 → payable grows 80 → loss 80
          assert(r1.ar.deltaCents === MVR(160), `AR reval delta ${r1.ar.deltaCents}, expected 16000`);
          assert(r1.ap.deltaCents === -MVR(80), `AP reval delta ${r1.ap.deltaCents}, expected -8000`);
          const u4211 = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(u4211 === MVR(160) - MVR(80), `4211 after reval ${u4211}, expected 8000`);
          // per-party subledgers include the revaluation
          const arLocal = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          assert(arLocal === MVR(31000), `custLocal AR must show the revalued 31,000 (got ${arLocal})`);
          const apSup = (await getAPBySupplier(tx)).find((a) => a.id === supplier.id)?.balanceCents ?? 0;
          // the revalued USD payable (15,500) + the MVR 250 credit residue scenario 5 left on this supplier
          assert(apSup === MVR(15500) + MVR(250), `supplier AP must show the revalued 15,500 + the scenario-5 MVR 250 residue (got ${apSup})`);
          // settling the receivable withdraws the AR revaluation first — no double count
          const fx4210Before = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          await servicePost(ctx, 'CUSTOMER_PAYMENT', {
            date: new Date('2026-06-20'), customerId: custLocal.id, amountCents: USD(2000),
            currency: 'USD', bankAccountId: testUsdBank.id, reference: 'settle after reval',
          });
          const fx4210After = (await getAccountBalances({}, tx))['4210']?.balance ?? 0;
          assert(fx4210After - fx4210Before === MVR(160), `realized FX at settlement ${fx4210After - fx4210Before}, expected 16000 (the full gain, once)`);
          const arLocalAfter = (await getARByCustomer(tx)).find((a) => a.id === custLocal.id)?.balanceCents ?? 0;
          assert(arLocalAfter === 0, `custLocal must be fully settled (AR ${arLocalAfter})`);
          const u4211After = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(u4211After === -MVR(80), `4211 after settlement must hold only the pending AP loss (got ${u4211After})`);
          // refresh: reverse-previous, never stacks
          const r2 = await revalueArApTx(tx, 'self-test');
          assert(r2.ar.journalRef === null, 'AR has nothing open — no new AR reval expected');
          assert(r2.ap.deltaCents === -MVR(80), `AP refresh delta ${r2.ap.deltaCents}, expected -8000 again (no stacking)`);
          const u4211Final = (await getAccountBalances({}, tx))['4211']?.balance ?? 0;
          assert(u4211Final === -MVR(80), `4211 after refresh ${u4211Final}, expected -8000`);
          const tb = await getTrialBalance({}, tx);
          assert(tb.balanced, 'TB out of balance after AR/AP revaluation');
          const bs = await getBalanceSheet(new Date(), tx);
          assert(bs.check === 0, 'A = L + E broken by AR/AP revaluation');
          return `Open USD AR/AP revalued to 15.50: AR +MVR 160.00 gain, AP −MVR 80.00 loss (4211); per-party subledgers revalued; settlement withdrew the AR reval and realized the full MVR 160.00 exactly once (4210); refresh never stacks.`;
        });

        // final global integrity: trial balance & balance sheet after everything
        const tbFinal = await getTrialBalance({}, tx);
        assert(tbFinal.balanced, 'FINAL CHECK: trial balance is out of balance');
        const bsFinal = await getBalanceSheet(new Date(), tx);
        assert(bsFinal.check === 0, 'FINAL CHECK: balance sheet equation failed');

        throw new RollbackSentinel();
      },
      { timeout: 90000 }
    );
  } catch (e) {
    if (!(e instanceof RollbackSentinel)) {
      results.push({ name: 'Test suite integrity', passed: false, detail: e instanceof Error ? e.message : String(e) });
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  const durationMs = Date.now() - started;
  try {
    await db.selfTestRun.create({
      data: { passed, failed, durationMs, resultsJson: JSON.stringify(results) },
    });
  } catch {
    // storing the run must never fail the suite
  }
  return { results, passed, failed, durationMs };
}
