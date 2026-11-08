#!/usr/bin/env node
// SFG — clean-install verification against the STANDALONE PRODUCTION server
// (next start / standalone build) running on a FRESH database.
//
// Verifies, over two runs:
//   run 1 (--phase1): setup wizard (demo OFF, USD bank account with opening
//        balance + rate), production auth (bad password, no session, session),
//        posting on the fresh book, currency guard on the fresh install.
//   run 2 (--phase2): persistence after a server RESTART (data + login still
//        work), backup export -> mutate -> restore -> the mutation is gone.
//
// Usage:  node scripts/verify-clean-install.mjs <BASE> --phase1|--phase2
//
// CREDENTIALS: none are hardcoded — a test administrator is generated at
// random for every run and created by the setup wizard on the fresh
// disposable database (env overrides SFG_TEST_EMAIL / SFG_TEST_PASSWORD are
// for CI only, and must also be throwaway accounts).
import { randomBytes } from 'node:crypto';

const BASE = process.argv[2] || 'http://localhost:3100';
const PHASE = process.argv.includes('--phase2') ? 2 : 1;
const EMAIL = process.env.SFG_TEST_EMAIL || `sfg-clean-${randomBytes(6).toString('hex')}@example.invalid`;
const PASSWORD = process.env.SFG_TEST_PASSWORD || randomBytes(24).toString('base64url');

let failures = 0;
let passes = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passes++;
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const jar = new Map();
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
function storeCookies(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
}
async function req(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { ...(init.headers || {}), cookie: cookieHeader() },
    redirect: 'manual',
  });
  storeCookies(res);
  return res;
}
const json = async (r) => { try { return await r.json(); } catch { return null; } };
async function api(path, init = {}) {
  const r = await req(path, init);
  const j = await json(r);
  if (!r.ok) throw new Error(`${path} → ${r.status} ${JSON.stringify(j)?.slice(0, 200)}`);
  return j;
}
const post = (type, payload) => api('/api/daily-entry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, payload, mode: 'post' }) });

async function csrf() {
  const r = await req('/api/auth/csrf');
  return (await json(r))?.csrfToken;
}
async function login(password) {
  jar.clear();
  const token = await csrf();
  return req('/api/auth/callback/credentials', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrfToken: token, email: EMAIL, password, callbackUrl: BASE + '/', json: 'true' }),
  });
}

console.log(`SFG clean-install verification — ${BASE} (phase ${PHASE})`);
console.log('='.repeat(52));
console.log(`test administrator for this run: ${EMAIL} (${process.env.SFG_TEST_EMAIL ? 'provided by the runner via SFG_TEST_EMAIL' : 'generated at random — never a real account'})`);

if (PHASE === 1) {
  // ---------- 1. setup wizard on the fresh DB ----------
  console.log('Phase 1 — setup wizard (demo OFF, USD account day one)');
  const st0 = await json(await req('/api/setup'));
  check('setup needed on a fresh database', st0?.needed === true);

  // USD opening without a rate must be rejected BEFORE anything is created
  const noRate = await req('/api/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      admin: { name: 'Clean-Install Test', email: EMAIL, password: PASSWORD },
      company: { name: 'Saimaa Family Group' },
      accounts: [{ name: 'BML USD', type: 'BANK', openingCents: 100000, currency: 'USD' }],
      loadDemo: false,
    }),
  });
  check('USD opening balance without rate rejected (400)', noRate.status === 400, `status ${noRate.status}`);

  const setupRes = await req('/api/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      admin: { name: 'Clean-Install Test', email: EMAIL, password: PASSWORD },
      company: { name: 'Saimaa Family Group', address: 'Velidhoo, Noonu Atoll, Maldives', phone: '', email: '' },
      accounts: [
        { name: 'MVR Cash', type: 'CASH', bankName: '', accountNo: '', openingCents: 150000, currency: 'MVR' },
        { name: 'BML USD', type: 'BANK', bankName: 'Bank of Maldives', accountNo: '1234', openingCents: 100000, currency: 'USD', openingRateBp: 154200 },
      ],
      loadDemo: false,
    }),
  });
  const setupBody = await json(setupRes);
  check('setup wizard completes', setupRes.status === 200 || setupRes.status === 201, `status ${setupRes.status} ${JSON.stringify(setupBody)}`);
  check('demo data NOT loaded (opt-in)', setupBody?.demoLoaded === false);
  const st1 = await json(await req('/api/setup'));
  check('setup no longer needed', st1?.needed === false && st1?.hasSettings === true);
  const setupAgain = await req('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('second setup run rejected (409)', setupAgain.status === 409, `status ${setupAgain.status}`);

  // ---------- 2. production auth ----------
  console.log('Phase 2 — production authentication');
  const bad = await login('wrong-password-123');
  const badBody = await json(bad);
  check('wrong password rejected', bad.status === 401 || badBody?.error === 'CredentialsSignin', `status ${bad.status}`);
  const noSession = await req('/api/transactions');
  check('protected API without session → 401', noSession.status === 401, `status ${noSession.status}`);
  const good = await login(PASSWORD);
  check('correct credentials sign in', good.status === 200 || good.status === 302, `status ${good.status}`);
  const sess = await json(await req('/api/auth/session'));
  check('session reports the admin user', sess?.user?.email === EMAIL, JSON.stringify(sess?.user ?? {}));
  const withSession = await req('/api/transactions');
  check('protected API with session → 200', withSession.status === 200, `status ${withSession.status}`);

  // ---------- 3. fresh-book posting + currency guard ----------
  console.log('Phase 3 — posting on the fresh book');
  const ctx = await api('/api/app-context');
  const usdBank = (ctx?.bankAccounts ?? []).find((b) => b.name === 'BML USD');
  const cash = (ctx?.bankAccounts ?? []).find((b) => b.name === 'MVR Cash');
  check('wizard-created USD account carries currency USD', usdBank?.currency === 'USD', JSON.stringify(usdBank));
  check('MVR cash account present', !!cash);

  // USD opening balance: USD 1,000 @ 15.42 → book MVR 15,420; position visible
  const fxPos = await api('/api/fx?view=position');
  const usdPos = (fxPos?.banks ?? []).find((b) => b.name === 'BML USD');
  check('USD opening book value = MVR 15,420.00 (1,000 × 15.42)', Number(usdPos?.bookBalanceCents) === 1542000, JSON.stringify(usdPos));
  check('USD opening fc balance = USD 1,000.00', Number(usdPos?.fcBalanceCents) === 100000, JSON.stringify(usdPos));

  // capital in MVR cash; a catch creates stock; then a USD sale settled
  // straight into the USD account
  const sp = ctx?.species?.[0]?.id;
  const div = ctx?.divisions?.[0]?.id;
  await post('CAPITAL_CONTRIBUTION', { date: new Date(), bankAccountId: cash.id, amountCents: 2500000, description: 'Opening capital' });
  await post('FISHING_TRIP', { date: new Date(), startDate: new Date(), endDate: new Date(), vessel: 'Clean Install', crew: 'Niyaaf', fuelCents: 100000, otherCents: 0, paidNowCents: 100000, bankAccountId: cash.id, catches: [{ speciesId: sp, weightG: 100000 }] });
  await api('/api/fx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'addRate', date: new Date().toISOString(), rate: '15.42' }) });
  const cust = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Fresh Install Buyer', phone: '' }) });
  await api('/api/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload: {
    date: new Date(), customerId: cust.id, channel: 'WHOLESALE', currency: 'USD', fxRateBp: 154200,
    lines: [{ speciesId: sp, weightG: 100000, unitPriceCents: 3000 }],
    receivedCents: 300000, bankAccountId: usdBank.id, discountCents: 0,
  } }) });
  check('USD sale received into the USD account posts', true);
  const fxPos2 = await api('/api/fx?view=position');
  const usdPos2 = (fxPos2?.banks ?? []).find((b) => b.name === 'BML USD');
  check('USD account now holds USD 4,000.00 (opening 1,000 + sale 3,000)', Number(usdPos2?.fcBalanceCents) === 400000, JSON.stringify(usdPos2));

  // currency guard on the fresh install: MVR money into the USD account
  let rejMsg = '';
  try {
    await post('CUSTOMER_PAYMENT', { date: new Date(), customerId: cust.id, amountCents: 100000, currency: 'MVR', bankAccountId: usdBank.id, reference: 'must be rejected' });
  } catch (e) {
    rejMsg = e instanceof Error ? e.message : String(e);
  }
  check('MVR payment into a USD account rejected with guidance', rejMsg.includes('USD') && rejMsg.includes('BML USD'), rejMsg.slice(0, 120));

  const tb = await api('/api/accounting?view=trial-balance');
  check('fresh book: trial balance balances', tb?.balanced === true && Number(tb?.totalDebit) > 0, `balanced ${tb?.balanced} dr ${tb?.totalDebit} cr ${tb?.totalCredit}`);
} else {
  // ---------- 4. persistence across restart ----------
  console.log('Phase 4 — persistence after server restart');
  const bad = await login('nope-wrong');
  check('wrong password still rejected after restart', bad.status === 401, `status ${bad.status}`);
  await login(PASSWORD);
  const ctx = await api('/api/app-context');
  const usdBank = (ctx?.bankAccounts ?? []).find((b) => b.name === 'BML USD');
  const cash = (ctx?.bankAccounts ?? []).find((b) => b.name === 'MVR Cash');
  const cust = await api('/api/customers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Persistence Buyer', phone: '' }) });
  await post('CAPITAL_CONTRIBUTION', { date: new Date(), bankAccountId: cash.id, amountCents: 11100, description: 'pre-backup marker' });
  const txs = await api('/api/transactions');
  const txRows = txs?.rows ?? [];
  const marker = txRows.find((t) => (t.description ?? '').includes('pre-backup marker'));
  check('data written before restart survived', txRows.length >= 2 && usdBank?.currency === 'USD', `txs ${txRows.length}`);
  check('new write after restart works', !!marker, 'marker missing');
  const fxPos = await api('/api/fx?view=position');
  const usdPos = (fxPos?.banks ?? []).find((b) => b.name === 'BML USD');
  check('USD holding intact after restart (USD 4,000)', Number(usdPos?.fcBalanceCents) === 400000, JSON.stringify(usdPos));

  // ---------- 5. backup → mutate → restore ----------
  console.log('Phase 5 — backup / restore');
  const backup = await api('/api/backup');
  check('backup exports tables', !!backup?.tables && Object.keys(backup.tables).length >= 20, `tables ${Object.keys(backup?.tables ?? {}).length}`);
  const beforeCount = (backup?.tables?.transaction ?? []).length;
  check('backup contains the transactions written so far', beforeCount >= 2, `Transaction rows ${beforeCount}`);

  // mutate after the backup
  await post('CAPITAL_CONTRIBUTION', { date: new Date(), bankAccountId: cash.id, amountCents: 22200, description: 'post-backup mutation' });
  const txs2 = await api('/api/transactions');
  const afterCount = (txs2?.rows ?? []).length;
  check('post-backup mutation visible', afterCount === beforeCount + 1, `before ${beforeCount} after ${afterCount}`);

  const restore = await api('/api/backup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'restore', confirm: 'RESTORE', backup }),
  });
  check('restore accepted', restore?.restored === true, JSON.stringify(restore)?.slice(0, 120));
  const txs3 = await api('/api/transactions');
  const restoredCount = (txs3?.rows ?? []).length;
  check('restored book matches the backup (mutation gone)', restoredCount === beforeCount, `restored ${restoredCount} vs backup ${beforeCount}`);
  const loginAgain = await login(PASSWORD);
  check('admin login works after restore', loginAgain.status === 200 || loginAgain.status === 302, `status ${loginAgain.status}`);
}

console.log(`\nPHASE ${PHASE} RESULT: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
