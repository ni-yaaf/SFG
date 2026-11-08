#!/usr/bin/env node
// SFG ops — print the state of the live dev DB (users, key encryption, counts).
// Read-only. Never prints secret values — only their storage format — and
// masks email addresses AND account names so the output is safe to keep in
// committed logs (no personal data at all).
import { Database } from 'bun:sqlite';

const db = new Database('db/custom.db', { readonly: true });
const all = (sql) => db.query(sql).all();
const maskEmail = (e) => String(e ?? '').replace(/^[^@]+/, (m) => m.slice(0, 1) + '***');
const maskName = (n) => String(n ?? '').replace(/\S+/g, (w) => w.slice(0, 1) + '***');

const users = all('SELECT email, name, role FROM User').map((u) => ({ ...u, email: maskEmail(u.email), name: maskName(u.name) }));
const settings = all('SELECT companyName, aiProvider, geminiModel, theme, demoLoaded, CASE WHEN substr(geminiApiKey,1,7)="enc:v1:" THEN "ENCRYPTED(len="||length(geminiApiKey)||")" WHEN geminiApiKey="" THEN "empty" ELSE "PLAINTEXT(len="||length(geminiApiKey)||")!" END AS geminiKeyStorage, lastBackupAt FROM Settings');
const rates = all('SELECT date, rateBp, source FROM ExchangeRate ORDER BY date');
const counts = {};
for (const t of ['JournalEntry','JournalLine','Transaction','Sale','SaleLine','Invoice','Allocation','Shipment','ShipmentPayment','Loan','LoanPayment','FishingTrip','TripCatch','InventoryMove','BankAccount','StatementLine','Asset','DepRun','RecurringTx','Document','Budget','AuditLog','SelfTestRun','ExchangeRate','Customer','Supplier','FishSpecies','Division','Account']) {
  try { counts[t] = all(`SELECT count(*) c, sum(CASE WHEN isDemo=1 THEN 1 ELSE 0 END) demo FROM "${t}"`)[0]; } catch { counts[t] = all(`SELECT count(*) c FROM "${t}"`)[0]; }
}
const banks = all('SELECT name, type, currency FROM BankAccount');
const audit = all('SELECT action, entity, count(*) n FROM AuditLog GROUP BY action, entity ORDER BY n DESC LIMIT 12');

console.log(JSON.stringify({ users, settings, rates, banks, counts, audit }, (k, v) => (typeof v === 'bigint' ? Number(v) : v), 1));
db.close();
