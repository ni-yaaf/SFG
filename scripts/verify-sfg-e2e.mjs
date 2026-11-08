#!/usr/bin/env node
// SFG — INDEPENDENT end-to-end verification of the accounting engine.
// Drives the application through its real HTTP API (exactly what the UI calls),
// posts one realistic month of Saimaa Family Group operations, then pulls
// every financial statement and ties them out against figures computed
// BY HAND in this script (not by the app's own self-test code).
//
// ISOLATION: this suite posts its own data and must run against a DISPOSABLE
// database. Use scripts/run-e2e-isolated.sh, which creates a throwaway DB,
// runs this suite against it, and discards the database afterwards. The
// suite refuses to start if the target book already has transactions, and
// runs the setup wizard itself when pointed at a fresh database (demo off).
//
// CREDENTIALS: none are hardcoded — ever. A test administrator is generated
// at random for every run and created by the setup wizard on the disposable
// database, so a test account can never be (or look like) a real one. The
// env overrides SFG_TEST_EMAIL / SFG_TEST_PASSWORD exist for CI pipelines
// only; they too must point at a throwaway account on a disposable database.
import { randomBytes } from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:3000';
const EMAIL = process.env.SFG_TEST_EMAIL || `sfg-e2e-${randomBytes(6).toString('hex')}@example.invalid`;
const PASSWORD = process.env.SFG_TEST_PASSWORD || randomBytes(24).toString('base64url');

const MVR = (v) => Math.round(v * 100); // MVR -> cents
const USD = (v) => Math.round(v * 100); // USD -> cents
const KG = (v) => Math.round(v * 1000); // kg -> grams
const eq = (a, b) => (BigInt(a) === BigInt(b));
const fmt = (c) => `MVR ${(Number(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

let failures = 0;
let executed = 0;
function check(name, cond, detail = '') {
  executed++;
  if (cond) {
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ---------- session ----------
const jar = new Map();
const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
function storeCookies(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
}
async function req(path, init = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { ...(init.headers || {}), cookie: cookieHeader() }, redirect: 'manual' });
  storeCookies(res);
  return res;
}
async function api(path, init) {
  const res = await req(path, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data.data ?? data;
}

console.log('SFG independent end-to-end verification');
console.log('=======================================');
console.log(`test administrator for this run: ${EMAIL} (${process.env.SFG_TEST_EMAIL ? 'provided via SFG_TEST_EMAIL' : 'generated at random — never a real account'})\n`);

// ---------- fresh-database bootstrap ----------
// If the target book is unset, run the setup wizard first (demo off). This is
// what makes the suite self-sufficient on a disposable database.
{
  const st = await (await req('/api/setup')).json();
  if (st?.needed) {
    const res = await req('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        admin: { name: 'SFG E2E Verification', email: EMAIL, password: PASSWORD },
        company: { name: 'Saimaa Family Group' },
        accounts: [],
        loadDemo: false,
      }),
    });
    if (res.status !== 200 && res.status !== 201) throw new Error(`setup wizard failed: ${res.status}`);
    console.log('setup wizard completed on the fresh database (demo off)');
  }
}

await req('/api/auth/csrf');
const csrf = await (await req('/api/auth/csrf')).json();
await req('/api/auth/callback/credentials', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ email: EMAIL, password: PASSWORD, csrfToken: csrf.csrfToken, json: 'true' }),
});
const session = await (await req('/api/auth/session')).json();
if (!session?.user?.email) throw new Error('login failed');
console.log(`signed in as ${session.user.email}\n`);

// ---------- isolation guard ----------
// This suite posts its own data; refuse to run against a book that already
// has transactions (a real book would be polluted).
{
  const existing = await api('/api/transactions');
  if ((existing?.rows ?? []).length > 0) {
    console.error('REFUSING TO RUN: the target book already has transactions.');
    console.error('This suite must run against a disposable database — use scripts/run-e2e-isolated.sh.');
    process.exit(1);
  }
}

const D = (offsetDays) => {
  const d = new Date(Date.now() - offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
};

// ---------- phase 1: fixtures ----------
console.log('Phase 1 — fixtures (rates, bank accounts, parties)');
await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'addRate', date: D(10), rate: '15.42' }) });
await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'addRate', date: D(2), rate: '15.60' }) });
const cash = await api('/api/bank', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', name: 'Cash Box', type: 'CASH', openingCents: 0 }) });
const bmlMvr = await api('/api/bank', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', name: 'BML MVR', type: 'BANK', bankName: 'BML', accountNo: '7700112233', openingCents: 0 }) });
const bmlUsd = await api('/api/bank', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', name: 'BML USD', type: 'BANK', currency: 'USD', bankName: 'BML', accountNo: '7700112244', openingCents: 0 }) });

const custLocal = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Velidhoo Hotel Buyer', type: 'LOCAL', phone: '7771234' }) });
const custExport = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Malé Export Co.', type: 'WHOLESALE', phone: '3001234' }) });
const agent = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Malé Fish Agent', type: 'AGENT', phone: '3005678' }) });
const supplier = await api('/api/suppliers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Holhudhoo Ice & Supplies', phone: '9601234' }) });

const ctxData = await api('/api/app-context');
const species = ctxData.species ?? ctxData.ctx?.species ?? [];
if (species.length < 2) throw new Error('need at least 2 fish species');
const sp1 = species[0].id; // "yellowfin" role — trip catch, local + USD export sales
const sp2 = species[1].id; // "reef fish" role — purchase + consignment shipment
console.log(`  fixtures ready (${species.length} species, 3 accounts, 3 customers, 1 supplier)\n`);

const post = (type, payload) => api('/api/daily-entry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, payload, mode: 'post' }) });

// ---------- phase 2: a realistic SFG month ----------
console.log('Phase 2 — one month of Saimaa Family Group operations');
const capital = await post('CAPITAL_CONTRIBUTION', { date: new Date(D(9)), bankAccountId: bmlMvr.id, amountCents: MVR(50000), description: 'Season opening capital' });
const trip = await post('FISHING_TRIP', {
  startDate: new Date(D(8)), endDate: new Date(D(8)), vessel: 'Faiymini', crew: 'Niyaaf, Ahmed',
  fuelCents: MVR(3000), otherCents: MVR(800), paidNowCents: MVR(3800), bankAccountId: cash.id,
  catches: [{ speciesId: sp1, weightG: KG(500) }],
});
const localSale = await api('/api/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload: {
  date: new Date(D(7)), customerId: custLocal.id, channel: 'LOCAL',
  lines: [{ speciesId: sp1, weightG: KG(200), unitPriceCents: MVR(85) }],
  receivedCents: MVR(8500), bankAccountId: cash.id, discountCents: 0,
  dueDate: new Date(D(-23)), createInvoice: true,
} }) });
const exportSale = await api('/api/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload: {
  date: new Date(D(6)), customerId: custExport.id, channel: 'WHOLESALE', currency: 'USD',
  lines: [{ speciesId: sp1, weightG: KG(250), unitPriceCents: USD(100) }],
  receivedCents: 0, discountCents: 0, dueDate: new Date(D(-24)),
} }) });
const purchase = await post('FISH_PURCHASE', {
  date: new Date(D(5)), supplierId: supplier.id,
  lines: [{ speciesId: sp2, weightG: KG(100), unitCostCents: MVR(55) }],
  paidNowCents: 0, notes: 'Reef fish for the Malé agent',
});
const ice = await post('EXPENSE', { date: new Date(D(5)), amountCents: MVR(600), expenseAccountId: '5010', supplierId: supplier.id, description: 'Ice — 20 blocks' });
const loan = await api('/api/loans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'LOAN_RECEIVED', payload: {
  date: new Date(D(4)), startDate: new Date(D(4)), counterparty: 'BML — working capital', principalCents: MVR(20000), interestBp: 600, termMonths: 12, installmentEvery: 1, shortTerm: true, bankAccountId: bmlMvr.id,
} }) });
const usdPayment = await post('CUSTOMER_PAYMENT', { date: new Date(D(1)), customerId: custExport.id, amountCents: USD(25000), currency: 'USD', bankAccountId: bmlUsd.id, reference: 'export remittance' });
const supplierPay = await post('SUPPLIER_PAYMENT', { date: new Date(D(2)), supplierId: supplier.id, amountCents: MVR(1000), bankAccountId: cash.id, reference: 'part payment' });
const loanId = loan.extra?.loanId ?? loan.loanId;
const loanPay = await post('LOAN_REPAYMENT', { date: new Date(D(2)), loanId, principalCents: 166666, interestCents: 10000, bankAccountId: bmlMvr.id, reference: 'installment 1' });
const shipRes = await api('/api/shipments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload: {
  dispatchDate: new Date(D(2)), destination: 'Malé', agentId: agent.id, commissionBp: 1000, dueDate: new Date(D(-8)),
  lines: [{ speciesId: sp2, weightG: KG(100), expectedUnitPriceCents: MVR(90) }],
} }) });
const shipmentId = shipRes.extra?.shipmentId ?? shipRes.shipmentId;
const settlement = await api(`/api/shipments/${shipmentId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'settle', payload: {
  settlementDate: new Date(D(1)), currency: 'MVR', actualCents: MVR(10500), transportCents: MVR(300), otherDeductionCents: 0, receivedNowCents: MVR(5000), bankAccountId: bmlMvr.id, reference: 'agent sale report',
} }) });
const deposit = await post('BANK_DEPOSIT', { date: new Date(D(1)), fromBankAccountId: cash.id, toBankAccountId: bmlMvr.id, amountCents: MVR(2000), description: 'Cash deposit' });
console.log(`  14 postings: capital ${capital.ref}, trip ${trip.ref}, local ${localSale.extra?.saleNo ?? localSale.ref},`);
console.log(`  USD export ${exportSale.extra?.saleNo ?? exportSale.ref}, purchase ${purchase.ref}, ice ${ice.ref}, loan ${loan.extra?.loanNo ?? loan.ref},`);
console.log(`  USD payment ${usdPayment.ref}, supplier pay ${supplierPay.ref}, loan installment, shipment ${shipRes.extra?.shipNo ?? shipRes.ref} settled, deposit ${deposit.ref}`);

// ---------- phase 3: tie-out ----------
console.log('Phase 3 — statement tie-out (hand-computed expectations)');

const tb = await api('/api/accounting?view=trial-balance');
check('trial balance: debits = credits', tb.balanced === true, `dr ${tb.totalDebit} cr ${tb.totalCredit}`);

const balances = await api('/api/accounting?view=coa');
const bal = (code) => balances.rows?.find((r) => r.code === code)?.balanceCents ?? 0;
const amt = (rows, code) => rows.find((r) => r.code === code)?.amount ?? 0;

check('4000 Local fish sales = MVR 17,000.00', eq(bal('4000'), MVR(17000)), fmt(bal('4000')));
check('4010 Malé agent sales = MVR 10,500.00', eq(bal('4010'), MVR(10500)), fmt(bal('4010')));
check('4020 Wholesale (USD 25,000 @ 15.42) = MVR 385,500.00', eq(bal('4020'), MVR(385500)), fmt(bal('4020')));
check('4210 Realized FX gain = MVR 4,500.00 (USD 25,000 × (15.60 − 15.42))', eq(bal('4210'), MVR(4500)), fmt(bal('4210')));
check('4500 COGS = MVR 8,920.00 (200+250 kg @ 7.60 + 100 kg @ 55)', eq(bal('4500'), MVR(8920)), fmt(bal('4500')));
check('5010 Supplies = MVR 600.00', eq(bal('5010'), MVR(600)), fmt(bal('5010')));
check('5030 Transport = MVR 300.00', eq(bal('5030'), MVR(300)), fmt(bal('5030')));
check('5040 Agent commission = MVR 1,050.00 (10% of 10,500)', eq(bal('5040'), MVR(1050)), fmt(bal('5040')));
check('5090 Interest expense = MVR 100.00', eq(bal('5090'), MVR(100)), fmt(bal('5090')));

const income = await api('/api/statements?type=income&preset=all');
check('total revenue = MVR 417,500.00 (413,000 + FX gain 4,500 — 4210 is a revenue account)', eq(income.totalRevenue, MVR(413000 + 4500)), fmt(income.totalRevenue));
check('gross profit = MVR 408,580.00 (417,500 − COGS 8,920)', eq(income.grossProfit, MVR(408580)), fmt(income.grossProfit));
check('total expenses = MVR 2,050.00', eq(income.totalExpenses, MVR(2050)), fmt(income.totalExpenses));
check('NET PROFIT = MVR 406,530.00 (incl. FX gain 4,500)', eq(income.netProfit, MVR(406530)), fmt(income.netProfit));
check('P&L includes the FX gain line (4210)', eq(amt(income.revenue, '4210'), MVR(4500)));

const bs = await api('/api/statements?type=balance&preset=all');
check('balance sheet: A = L + E (check = 0)', eq(bs.check, 0), `check ${bs.check}`);
check('total assets = MVR 479,963.34', eq(bs.totalAssets, 7523334 + 170000 + 39000000 + 1265000 + 38000), fmt(bs.totalAssets));
check('total liabilities = MVR 23,433.34 (AP 5,100 + loan 18,333.34)', eq(bs.totalLiabilities, 510000 + 1833334), fmt(bs.totalLiabilities));
check('total equity = MVR 456,530.00 (capital 50,000 + earnings 406,530)', eq(bs.totalEquity, MVR(50000) + MVR(406530)), fmt(bs.totalEquity));

const ar = await api('/api/statements?type=ar&preset=all');
const arLocal = ar.byCustomer.find((c) => c.name === 'Velidhoo Hotel Buyer');
const arAgent = ar.byCustomer.find((c) => c.name === 'Malé Fish Agent');
check('AR — local customer = MVR 8,500.00 (half of the local sale)', arLocal && eq(arLocal.balanceCents, MVR(8500)), arLocal ? fmt(arLocal.balanceCents) : 'missing');
check('AR — export buyer fully collected (USD payment settled it)', (ar.byCustomer.find((c) => c.name === 'Malé Export Co.')?.balanceCents ?? 0) === 0);
check('AR — agent outstanding = MVR 4,150.00 (net 9,150 − received 5,000)', arAgent && eq(arAgent.balanceCents, MVR(4150)), arAgent ? fmt(arAgent.balanceCents) : 'missing');

const ap = await api('/api/statements?type=ap&preset=all');
const apRow = ap.bySupplier[0];
check('AP — supplier = MVR 5,100.00 (ice 600 + purchase 5,500 − paid 1,000)', apRow && eq(apRow.balanceCents, MVR(5100)), apRow ? fmt(apRow.balanceCents) : 'missing');

const inv = await api('/api/statements?type=inventory&preset=all');
const invTotal = inv.valuation.reduce((s, v) => s + v.valueCents, 0);
check('inventory valuation = MVR 380.00 (50 kg yellowfin @ 7.60) and equals GL 1300', eq(invTotal, MVR(380)) && eq(bal('1300'), MVR(380)), fmt(invTotal));

const loans = await api('/api/loans');
const loanRow = loans.rows.find((l) => l.id === loanId);
check('loan outstanding = MVR 18,333.34 (20,000 − 166.66 principal)', loanRow && eq(loanRow.remainingPrincipalCents, 2000000 - 166666), loanRow ? fmt(loanRow.remainingPrincipalCents) : 'missing');
check('principal repayment was NOT an expense (5090 holds interest only)', eq(bal('5090'), MVR(100)));

const fxPos = await api('/api/fx?view=position');
const usdBank = fxPos.banks.find((b) => b.name === 'BML USD');
check('FX position: BML USD holds USD 25,000', usdBank && eq(usdBank.fcBalanceCents, USD(25000)), usdBank ? `$${usdBank.fcBalanceCents / 100}` : 'missing');
check('FX position: BML USD book value = MVR 390,000.00 (25,000 × 15.60)', usdBank && eq(usdBank.bookBalanceCents, MVR(390000)), usdBank ? fmt(usdBank.bookBalanceCents) : 'missing');
check('FX position: no open USD receivables (export collected)', fxPos.receivables.length === 0);

// reversal integrity: reverse the ice expense and confirm the pair nets to zero
const iceTx = await api('/api/transactions?q=Ice%20%E2%80%94%2020%20blocks&page=1');
const iceRow = (iceTx.rows ?? []).find((r) => r.description.includes('Ice — 20 blocks'));
if (iceRow) {
  await api('/api/daily-entry', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reverse', id: iceRow.id }) });
  const balAfterReverse = (await api('/api/accounting?view=coa')).rows.find((r) => r.code === '5010')?.balanceCents ?? 0;
  check('reversal: ice expense pair nets to zero (5010 back to 0)', eq(balAfterReverse, 0), fmt(balAfterReverse));
  const apAfterReverse = (await api('/api/statements?type=ap&preset=all')).bySupplier[0]?.balanceCents ?? 0;
  check('reversal: the ice AP credit is released too (AP = 6,100 − 1,000 paid FIFO to the purchase − 600 reversed = 4,500)', eq(apAfterReverse, MVR(4500)), fmt(apAfterReverse));
  const tbAfter = await api('/api/accounting?view=trial-balance');
  check('reversal: trial balance still balanced', tbAfter.balanced === true);
} else {
  check('reversal test — found the ice expense transaction', false);
}

// ---------- phase 4: currency enforcement & FX completeness (2026 audit round) ----------
console.log('\nPhase 4 — currency enforcement & FX completeness');
{
  const custFx = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Export Two', type: 'WHOLESALE', phone: '3002222' }) });
  const supFx = await api('/api/suppliers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Overseas Gear Co.', phone: '3003333' }) });

  // (a) USD payment into an MVR account = converted before deposit.
  //     Bank line must be plain MVR (no fc claimed); realized FX still posts.
  const balNow = async (code) => (await api('/api/accounting?view=coa')).rows?.find((r) => r.code === code)?.balanceCents ?? 0;
  await post('FISH_SALE', { date: new Date(D(6)), customerId: custFx.id, channel: 'WHOLESALE', currency: 'USD', lines: [{ speciesId: sp1, weightG: KG(20), unitPriceCents: USD(100) }], receivedCents: 0, divisionId: ctxData.divisions?.[0]?.id ?? undefined });
  const fx4210Before = await balNow('4210');
  const payCvt = await post('CUSTOMER_PAYMENT', { date: new Date(D(0)), customerId: custFx.id, amountCents: USD(2000), currency: 'USD', bankAccountId: cash.id, reference: 'received in rufiyaa' });
  const payCvtFx = (payCvt.extra?.fxDeltaCents ?? payCvt.fxDeltaCents) ?? null;
  check('converted payment: realized FX = MVR 360.00 (USD 2,000 × (15.60 − 15.42))', payCvtFx !== null && eq(payCvtFx, MVR(360)), fmt(payCvtFx));
  check('converted payment: 4210 holds the gain', (await balNow('4210')) - fx4210Before === MVR(360));
  // DB-free proof that the USD account was untouched: its fc holding still 25,000
  const fxPos1 = await api('/api/fx?view=position');
  const usdBank1 = fxPos1.banks.find((b) => b.name === 'BML USD');
  check('converted payment: USD bank untouched (fc still USD 25,000 − 500 sold later)', usdBank1 && eq(usdBank1.fcBalanceCents, USD(25000)), usdBank1 ? `$${usdBank1.fcBalanceCents / 100}` : 'missing');
  const arFx1 = await api('/api/statements?type=ar&preset=all');
  check('converted payment: Export Two AR fully cleared', (arFx1.byCustomer.find((c) => c.name === 'Export Two')?.balanceCents ?? 0) === 0);

  // (b) MVR entry into a USD account is rejected with an actionable message
  let rejMsg = '';
  try {
    await post('CUSTOMER_PAYMENT', { date: new Date(D(0)), customerId: custFx.id, amountCents: MVR(1000), currency: 'MVR', bankAccountId: bmlUsd.id, reference: 'must be rejected' });
  } catch (e) {
    rejMsg = e instanceof Error ? e.message : String(e);
  }
  check('MVR payment into a USD account rejected with guidance', rejMsg.includes('USD') && rejMsg.includes('BML USD'), rejMsg.slice(0, 90));
  let rejMsg2 = '';
  try {
    await post('EXPENSE', { date: new Date(D(0)), amountCents: MVR(60), expenseAccountId: '5010', bankAccountId: bmlUsd.id, description: 'must be rejected' });
  } catch (e) {
    rejMsg2 = e instanceof Error ? e.message : String(e);
  }
  check('MVR expense from a USD account rejected with guidance', rejMsg2.includes('USD'), rejMsg2.slice(0, 90));

  // (c) cross-currency transfer = explicit exchange with a rate
  const fx4210BeforeX = await balNow('4210');
  await post('TRANSFER', { date: new Date(D(0)), fromBankAccountId: bmlUsd.id, toBankAccountId: bmlMvr.id, amountCents: USD(500), fxRateBp: 155000, description: 'sell dollars at 15.50' });
  check('exchange: realized FX loss MVR 50.00 (sold USD 500 @15.50 from a 15.60 book)', (await balNow('4210')) - fx4210BeforeX === -MVR(50), fmt((await balNow('4210')) - fx4210BeforeX));
  const fxPos2 = await api('/api/fx?view=position');
  const usdBank2 = fxPos2.banks.find((b) => b.name === 'BML USD');
  check('exchange: USD bank now holds USD 24,500', usdBank2 && eq(usdBank2.fcBalanceCents, USD(24500)), usdBank2 ? `$${usdBank2.fcBalanceCents / 100}` : 'missing');
  check('exchange: USD bank book = MVR 382,200.00 (24,500 × 15.60 avg-release)', usdBank2 && eq(usdBank2.bookBalanceCents, MVR(382200)), usdBank2 ? fmt(usdBank2.bookBalanceCents) : 'missing');
  await post('TRANSFER', { date: new Date(D(0)), fromBankAccountId: bmlMvr.id, toBankAccountId: bmlUsd.id, amountCents: MVR(1550), fxRateBp: 155000, description: 'buy dollars at 15.50' });
  const fxPos3 = await api('/api/fx?view=position');
  const usdBank3 = fxPos3.banks.find((b) => b.name === 'BML USD');
  check('exchange: buying USD 100 for MVR 1,550.00', usdBank3 && eq(usdBank3.fcBalanceCents, USD(24600)), usdBank3 ? `$${usdBank3.fcBalanceCents / 100}` : 'missing');

  // (d) AR/AP revaluation + settlement interplay
  await post('FISH_SALE', { date: new Date(D(5)), customerId: custFx.id, channel: 'WHOLESALE', currency: 'USD', lines: [{ speciesId: sp1, weightG: KG(10), unitPriceCents: USD(100) }], receivedCents: 0 }); // USD 1,000 @15.42
  await post('EXPENSE', { date: new Date(D(5)), amountCents: USD(500), currency: 'USD', expenseAccountId: '5010', supplierId: supFx.id, description: 'Overseas gear (USD, credit)' }); // USD 500 @15.42
  const reval = await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revalueArAp' }) });
  // latest rate 15.60: AR 1,000×15.60 = 15,600 vs book 15,420 → +180; AP 7,710 vs 7,800 → −90
  check('AR/AP reval: AR +MVR 180.00', reval.ar.journalRef && eq(reval.ar.deltaCents, MVR(180)), fmt(reval.ar.deltaCents));
  check('AR/AP reval: AP −MVR 90.00', reval.ap.journalRef && eq(reval.ap.deltaCents, -MVR(90)), fmt(reval.ap.deltaCents));
  check('AR/AP reval: 4211 nets to +MVR 90.00', eq(await balNow('4211'), MVR(90)), fmt(await balNow('4211')));
  const arFx2 = await api('/api/statements?type=ar&preset=all');
  check('AR/AP reval: Export Two AR shows MVR 15,600.00', eq(arFx2.byCustomer.find((c) => c.name === 'Export Two')?.balanceCents ?? 0, MVR(15600)));
  const apFx = await api('/api/statements?type=ap&preset=all');
  check('AR/AP reval: Overseas Gear AP shows MVR 7,800.00', eq(apFx.bySupplier.find((s) => s.name === 'Overseas Gear Co.')?.balanceCents ?? 0, MVR(7800)));
  const fx4210BeforeS = await balNow('4210');
  await post('CUSTOMER_PAYMENT', { date: new Date(D(0)), customerId: custFx.id, amountCents: USD(1000), currency: 'USD', bankAccountId: bmlUsd.id, reference: 'settle after reval' });
  check('settlement after reval: realized FX = MVR 180.00 exactly once (4210)', (await balNow('4210')) - fx4210BeforeS === MVR(180), fmt((await balNow('4210')) - fx4210BeforeS));
  const arFx3 = await api('/api/statements?type=ar&preset=all');
  check('settlement after reval: Export Two AR back to 0', eq(arFx3.byCustomer.find((c) => c.name === 'Export Two')?.balanceCents ?? 0, 0));
  check('settlement after reval: 4211 holds only the pending AP loss (−MVR 90.00)', eq(await balNow('4211'), -MVR(90)), fmt(await balNow('4211')));
  const reval2 = await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revalueArAp' }) });
  check('reval refresh: AP −MVR 90.00 again, never stacks', eq(reval2.ap.deltaCents, -MVR(90)) && eq(await balNow('4211'), -MVR(90)), `ap ${fmt(reval2.ap.deltaCents)}, 4211 ${fmt(await balNow('4211'))}`);

  // (e) part-paid USD purchase: the open payable must come from the AP
  //     control-account ledger (the credit portion on its journal line),
  //     NEVER from the payment-method label — a part-paid purchase is
  //     recorded with a mixed label ('BML MVR + credit'), not 'Credit'.
  const supMixed = await api('/api/suppliers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Part-Paid Marine Supply', phone: '3004444' }) });
  const mixed = await post('FISH_PURCHASE', {
    date: new Date(D(4)), supplierId: supMixed.id,
    lines: [{ speciesId: sp2, weightG: KG(40), unitCostCents: USD(25) }], // USD 1,000 total (40 kg × 25/kg)
    currency: 'USD', paidNowCents: USD(400), bankAccountId: bmlMvr.id, // USD 400 paid now (MVR account — converted before deposit), USD 600 on credit
    notes: 'part-paid at purchase',
  });
  const mixedDetail = await api(`/api/transactions/${mixed.transactionId}`);
  const mixedMethod = mixedDetail?.transaction?.method ?? mixed?.method;
  check('part-paid purchase: recorded with the mixed method label (never exactly “Credit”)', typeof mixedMethod === 'string' && mixedMethod.includes('credit') && mixedMethod !== 'Credit', String(mixedMethod));
  const posMixed = await api('/api/fx?view=position');
  const mixedRow = posMixed.payables.find((p) => p.supplierName === 'Part-Paid Marine Supply');
  check('part-paid purchase: FX position lists the open payable — USD 600.00 (credit portion, not the USD 1,000 total)', mixedRow && eq(mixedRow.fcCents, USD(600)), mixedRow ? `$${mixedRow.fcCents / 100}` : 'missing');
  check('part-paid purchase: payable book value = MVR 9,252.00 (USD 600 × 15.42)', mixedRow && eq(mixedRow.bookCents, MVR(9252)), mixedRow ? fmt(mixedRow.bookCents) : 'missing');
  const apMixed1 = await api('/api/statements?type=ap&preset=all');
  check('part-paid purchase: AP statement agrees (MVR 9,252.00)', eq(apMixed1.bySupplier.find((s) => s.name === 'Part-Paid Marine Supply')?.balanceCents ?? 0, MVR(9252)));

  // settle Overseas Gear first so the Part-Paid reval is measured alone.
  // Paying a payable above its booking rate is a realized FX LOSS; the
  // settlement also withdraws the pending AP revaluation (4211 → 0).
  const fx4210BeforePay = await balNow('4210');
  await post('SUPPLIER_PAYMENT', { date: new Date(D(0)), supplierId: supFx.id, amountCents: USD(500), currency: 'USD', bankAccountId: bmlUsd.id, reference: 'settle gear payable' });
  check('paying the revalued payable: realized FX loss MVR 90.00 (paid USD 500 @15.60 vs booked @15.42)', (await balNow('4210')) - fx4210BeforePay === -MVR(90), fmt((await balNow('4210')) - fx4210BeforePay));
  const apFx4 = await api('/api/statements?type=ap&preset=all');
  check('paying the revalued payable: Overseas Gear AP back to 0', eq(apFx4.bySupplier.find((s) => s.name === 'Overseas Gear Co.')?.balanceCents ?? 0, 0));
  check('paying the revalued payable: pending AP reval withdrawn (4211 back to 0)', eq(await balNow('4211'), 0), fmt(await balNow('4211')));
  const posAfterPay = await api('/api/fx?view=position');
  check('paying the revalued payable: FX position no longer lists Overseas Gear', !posAfterPay.payables.some((p) => p.supplierName === 'Overseas Gear Co.'));
  const usdBank4 = posAfterPay.banks.find((b) => b.name === 'BML USD');
  check('paying the revalued payable: USD bank holds USD 25,100 (25,600 after the settlement inflow, − 500 paid)', usdBank4 && eq(usdBank4.fcBalanceCents, USD(25100)), usdBank4 ? `$${usdBank4.fcBalanceCents / 100}` : 'missing');

  const reval3 = await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revalueArAp' }) });
  check('part-paid reval: AP −MVR 108.00 (USD 600: book 9,252 − 9,360 at 15.60)', reval3.ap.journalRef && eq(reval3.ap.deltaCents, -MVR(108)), fmt(reval3.ap.deltaCents));
  check('part-paid reval: no USD receivables open — the AR side is a no-op', reval3.ar.deltaCents === 0 && reval3.ar.journalRef === null, fmt(reval3.ar.deltaCents));
  check('part-paid reval: 4211 = −MVR 108.00', eq(await balNow('4211'), -MVR(108)), fmt(await balNow('4211')));
  const apMixed2 = await api('/api/statements?type=ap&preset=all');
  check('part-paid reval: AP statement shows Part-Paid at MVR 9,360.00', eq(apMixed2.bySupplier.find((s) => s.name === 'Part-Paid Marine Supply')?.balanceCents ?? 0, MVR(9360)));
  const reval4 = await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revalueArAp' }) });
  check('part-paid reval refresh: still −MVR 108.00, never stacks', eq(reval4.ap.deltaCents, -MVR(108)) && eq(await balNow('4211'), -MVR(108)), `ap ${fmt(reval4.ap.deltaCents)}, 4211 ${fmt(await balNow('4211'))}`);

  const tb4 = await api('/api/accounting?view=trial-balance');
  check('phase 4: trial balance still balanced', tb4.balanced === true);
  const bs4 = await api('/api/statements?type=balance&preset=all');
  check('phase 4: A = L + E (check = 0)', eq(bs4.check, 0), `check ${bs4.check}`);
}

console.log('\n' + (failures === 0 ? 'ALL CHECKS PASSED — the books tie out end to end.' : `${failures} CHECK(S) FAILED.`));
console.log(`RESULT: ${executed} checks executed — ${executed - failures} passed, ${failures} failed.`);
console.log('(68 call sites in source; the reversal block contributes 3 on a clean run / 1 on failure, so a clean run executes 67)');
process.exit(failures === 0 ? 0 : 1);
