#!/usr/bin/env node
// SFG ops — run the accounting self-test suite against the live dev server.
// Usage: SFG_ADMIN_EMAIL=... SFG_ADMIN_PASSWORD=... node scripts/run-selftest.mjs [baseUrl]
//
// This signs into the LIVE book as its real administrator (the self-test API
// requires an authenticated session), so credentials are passed in via the
// environment for each run — they are NEVER hardcoded in this file, and the
// account is redacted in the output so committed logs carry no personal data.
const BASE = process.argv[2] || 'http://localhost:3000';
const EMAIL = process.env.SFG_ADMIN_EMAIL;
const PASSWORD = process.env.SFG_ADMIN_PASSWORD;
if (!EMAIL || !PASSWORD) {
  console.error('REFUSING TO RUN: no credentials provided.');
  console.error('The self-test signs into the live book as its administrator; pass them');
  console.error('for this run only (nothing is stored anywhere):');
  console.error('  SFG_ADMIN_EMAIL=... SFG_ADMIN_PASSWORD=... node scripts/run-selftest.mjs [baseUrl]');
  process.exit(1);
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

// sign in via NextAuth credentials flow
await req('/api/auth/csrf');
const csrf = JSON.parse((await req('/api/auth/csrf')).text ? await (await req('/api/auth/csrf')).text() : '{}');
await req('/api/auth/callback/credentials', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ email: EMAIL, password: PASSWORD, csrfToken: csrf.csrfToken, json: 'true' }),
});

const session = await (await req('/api/auth/session')).json();
if (!session?.user?.email) {
  console.error('LOGIN FAILED', JSON.stringify(session));
  process.exit(1);
}
console.log('signed in as [redacted — SFG_ADMIN_EMAIL from environment]');

const started = Date.now();
const res = await req('/api/selftest', { method: 'POST' });
const data = await res.json();
if (!res.ok || data.error) {
  console.error('selftest request failed:', res.status, JSON.stringify(data).slice(0, 500));
  process.exit(1);
}
const { results, passed, failed, durationMs } = data.data ?? data;
console.log(`\n${passed} passed, ${failed} failed in ${durationMs}ms (HTTP roundtrip ${Date.now() - started}ms)\n`);
for (const r of results) {
  console.log(`${r.passed ? 'PASS' : 'FAIL'}  ${r.name}`);
  if (!r.passed) console.log(`      ${r.detail}`);
}
if (failed > 0) process.exit(1);
