'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { ConfirmButton, EmptyState, FieldLabel, InlineSpinner, SectionCard, StatusBadge } from '@/components/shared';
import { fmtDateTime } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAppCtx } from '@/store/app-ctx';

// SFG — settings: company, thresholds, security, AI, demo data, backup &
// restore, the accounting self-test suite and the audit log.

export function SettingsModule() {
  const loadCtx = useAppCtx((s) => s.load);
  const { data: settings, refresh: refreshSettings } = useApi<{
    companyName: string; tradingName: string; address: string; phone: string; email: string; registrationNo: string;
    arOverdueDays: number; lowStockKg: number; notifyLoanDays: number; notifyARDays: number; notifyShipmentDays: number; notifyRecurringDays: number; notifySupplierDays: number; backupReminderDays: number;
    aiProvider: string; geminiApiKey: string; geminiEnvConfigured?: boolean; geminiModel: string; demoLoaded: boolean;
    storage: { usedBytes: number; capBytes: number; usagePct: number };
  }>('/api/settings');

  const { data: lastTest, refresh: refreshTest } = useApi<{ last: { passed: number; failed: number; durationMs: number; ts: string; resultsJson: string } | null }>('/api/selftest');
  const { data: audit, refresh: refreshAudit } = useApi<{ rows: { id: string; ts: string; actor: string; action: string; entity: string; summary: string }[] }>('/api/audit');
  const { data: rates, refresh: refreshRates } = useApi<{ rates: { id: string; date: string; rateBp: number; source: string }[] }>('/api/fx?view=rates');
  const [tab, setTab] = useState('company');
  const [busy, setBusy] = useState(false);

  // exchange rate form
  const [fxDate, setFxDate] = useState(new Date().toISOString().slice(0, 10));
  const [fxRate, setFxRate] = useState('');

  // company form
  const [company, setCompany] = useState<Record<string, string>>({});
  const companyValue = (k: string) => company[k] ?? (settings?.[k as keyof typeof settings] as string ?? '');
  // security
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  // gemini
  const [geminiKey, setGeminiKey] = useState('');
  // backup restore preview modal
  const [restoreCandidate, setRestoreCandidate] = useState<{
    filename: string;
    exportedAt: string;
    tableCount: number;
    rowCount: number;
    backup: Record<string, unknown>;
  } | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoring, setRestoring] = useState(false);

  const patchSettings = async (payload: Record<string, unknown>, label: string) => {
    try {
      await api.patch('/api/settings', payload);
      toast.success(`${label} saved.`);
      void refreshSettings();
      void loadCtx();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed.');
    }
  };

  return (
    <div className="space-y-4">
      <SectionCard title="Settings" description="Company details, thresholds, security, AI, backups and the accounting self-test suite.">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="w-full flex-wrap h-auto">
            {[
              ['company', 'Company'], ['thresholds', 'Thresholds & reminders'], ['security', 'Security'],
              ['fx', 'Exchange rates'], ['ai', 'AI analyst'], ['demo', 'Demo data'], ['backup', 'Backup & restore'],
              ['selftest', 'Self-test'], ['audit', 'Audit log'],
            ].map(([v, l]) => (
              <TabsTrigger key={v} value={v} className="text-xs">{l}</TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="company" className="pt-3 space-y-3">
            {!settings ? <InlineSpinner /> : (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div><FieldLabel>Registered name</FieldLabel><Input value={companyValue('companyName')} onChange={(e) => setCompany({ ...company, companyName: e.target.value })} /></div>
                  <div><FieldLabel>Trading name</FieldLabel><Input value={companyValue('tradingName')} onChange={(e) => setCompany({ ...company, tradingName: e.target.value })} /></div>
                  <div><FieldLabel>Address</FieldLabel><Input value={companyValue('address')} onChange={(e) => setCompany({ ...company, address: e.target.value })} /></div>
                  <div><FieldLabel>Registration no.</FieldLabel><Input value={companyValue('registrationNo')} onChange={(e) => setCompany({ ...company, registrationNo: e.target.value })} /></div>
                  <div><FieldLabel>Phone</FieldLabel><Input value={companyValue('phone')} onChange={(e) => setCompany({ ...company, phone: e.target.value })} /></div>
                  <div><FieldLabel>Email</FieldLabel><Input value={companyValue('email')} onChange={(e) => setCompany({ ...company, email: e.target.value })} /></div>
                </div>
                <div className="flex justify-end">
                  <Button size="sm" onClick={() => patchSettings(company, 'Company details')}>Save company details</Button>
                </div>
                <p className="rounded-lg border p-2 text-[11px] text-muted-foreground">
                  Currency: MVR (locked at setup). Fiscal year: January–December (locked by your choice at setup).
                </p>
              </>
            )}
          </TabsContent>

          <TabsContent value="thresholds" className="pt-3">
            {!settings ? <InlineSpinner /> : (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">In-app reminders are computed live on every load — no paid notification services.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([
                    ['arOverdueDays', 'AR overdue after (days)'],
                    ['lowStockKg', 'Low stock below (kg)'],
                    ['notifyLoanDays', 'Loan reminders (days ahead)'],
                    ['notifyARDays', 'Customer payment reminders (days ahead)'],
                    ['notifyShipmentDays', 'Settlement reminders (days ahead)'],
                    ['notifyRecurringDays', 'Recurring reminders (days ahead)'],
                    ['notifySupplierDays', 'Supplier payment notice (days)'],
                    ['backupReminderDays', 'Backup reminder (days)'],
                  ] as const).map(([k, label]) => (
                    <div key={k} className="flex items-center justify-between gap-2 rounded-lg border p-2">
                      <span className="text-xs">{label}</span>
                      <input
                        type="number"
                        className="w-20 rounded-md border bg-transparent px-2 py-1 text-xs tabular"
                        defaultValue={String(settings[k] ?? 0)}
                        onBlur={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (Number.isNaN(v) || v === settings[k]) return;
                          void patchSettings({ [k]: v }, label);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="security" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              Single administrator account. Passwords are scrypt-hashed server-side; sessions are JWT; every API route requires the session.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div><FieldLabel>Current password</FieldLabel><Input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} /></div>
              <div><FieldLabel>New password (min 8)</FieldLabel><Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /></div>
            </div>
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={!currentPassword || newPassword.length < 8}
                onClick={async () => {
                  try {
                    await api.patch('/api/settings', { currentPassword, newPassword });
                    toast.success('Password changed.');
                    setCurrentPassword('');
                    setNewPassword('');
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'Failed.');
                  }
                }}
              >
                Change password
              </Button>
            </div>
            <p className="rounded-lg border p-2 text-[11px] text-muted-foreground">
              Document storage in use: {((settings?.storage.usedBytes ?? 0) / 1024).toFixed(0)} KB of {((settings?.storage.capBytes ?? 0) / 1024 / 1024).toFixed(0)} MB soft cap. Zero paid services are used anywhere in this system.
            </p>
          </TabsContent>

          <TabsContent value="fx" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              The books are kept in MVR. USD entries convert at the latest rate on or before their date — add a new rate whenever the market moves. Realized FX differences post to 4210 automatically when USD receivables/payables are settled; USD bank accounts (Reports → FX position) and open USD receivables/payables can be revalued to the latest rate (4211) — a later settlement withdraws its own revaluation first, so nothing is counted twice.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <FieldLabel>Date of rate</FieldLabel>
                <Input type="date" value={fxDate} onChange={(e) => setFxDate(e.target.value)} />
              </div>
              <div>
                <FieldLabel hint="MVR per 1 USD, e.g. 15.42">Rate</FieldLabel>
                <Input value={fxRate} onChange={(e) => setFxRate(e.target.value)} inputMode="decimal" placeholder="15.42" />
              </div>
              <div className="flex items-end">
                <Button
                  size="sm"
                  disabled={!fxRate.trim()}
                  onClick={async () => {
                    try {
                      await api.post('/api/fx', { action: 'addRate', date: fxDate, rate: fxRate });
                      toast.success('Exchange rate saved.');
                      setFxRate('');
                      void refreshRates();
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : 'Failed.');
                    }
                  }}
                >
                  Save rate
                </Button>
              </div>
            </div>
            {(rates?.rates ?? []).length === 0 ? (
              <EmptyState title="No rates recorded" hint="Add the current MVR per USD rate above to enable USD entries." />
            ) : (
              <div className="max-h-72 overflow-y-auto sfg-scroll">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-background">
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">Date</th>
                      <th className="p-2 font-medium">MVR per 1 USD</th>
                      <th className="p-2 font-medium">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(rates?.rates ?? []).map((r) => (
                      <tr key={r.id} className="border-b">
                        <td className="p-2 tabular">{r.date.slice(0, 10)}</td>
                        <td className="p-2 tabular font-medium">{(r.rateBp / 10000).toFixed(4)}</td>
                        <td className="p-2 text-muted-foreground">{r.source === 'SYSTEM' ? 'self-test / system' : 'manual'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="ai" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              The analyst is optional — the app is fully functional without it. Requests run server-side only; keys never reach the browser.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <FieldLabel>Provider</FieldLabel>
                <select
                  key={settings?.aiProvider ?? 'glm'}
                  className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
                  defaultValue={settings?.aiProvider ?? 'glm'}
                  onChange={(e) => patchSettings({ aiProvider: e.target.value }, 'AI provider')}
                >
                  <option value="glm">Built-in analyst (GLM) — no key</option>
                  <option value="gemini">Gemini — needs key</option>
                </select>
              </div>
              <div><FieldLabel hint="Auto-tracking alias, or a specific one e.g. gemini-3.8-flash">Model (Gemini)</FieldLabel><Input key={settings?.geminiModel ?? 'gemini-flash-latest'} defaultValue={settings?.geminiModel ?? 'gemini-flash-latest'} onBlur={(e) => patchSettings({ geminiModel: e.target.value }, 'Gemini model')} /></div>
              <div className="sm:col-span-2">
                <FieldLabel
                  hint={
                    settings?.geminiApiKey
                      ? 'A saved key is encrypted in the database. Paste a new one to replace it, or clear it.'
                      : settings?.geminiEnvConfigured
                        ? 'A server GEMINI_API_KEY environment variable is configured. Saving a key here overrides it.'
                        : 'Stored encrypted server-side only.'
                  }
                >
                  Gemini API key
                </FieldLabel>
                <Input type="password" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} placeholder="AIza…" />
                <div className="mt-1.5 flex flex-wrap justify-end gap-2">
                  {settings?.geminiApiKey ? (
                    <ConfirmButton
                      label="Clear saved key"
                      title="Remove the saved Gemini API key?"
                      description="Clears the stored database key. If no server GEMINI_API_KEY is set, switch provider to Built-in analyst or enter another key."
                      confirmLabel="Clear key"
                      variant="outline"
                      onConfirm={async () => {
                        await patchSettings({ geminiApiKey: '' }, 'Gemini key cleared');
                      }}
                    />
                  ) : null}
                  <Button size="sm" variant="outline" disabled={!geminiKey.trim()} onClick={async () => { await patchSettings({ geminiApiKey: geminiKey.trim() }, 'Gemini key'); setGeminiKey(''); }}>
                    Save key
                  </Button>
                </div>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="demo" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              The demo dataset is created through the same posting engine as real entries and every row is flagged isDemo. Purge deletes exactly those rows — real records can never mix with them.
            </p>
            <div className="flex flex-wrap gap-2">
              {settings?.demoLoaded ? (
                <ConfirmButton
                  label="Purge demo data"
                  title="Purge the demo dataset?"
                  description="Only isDemo rows are deleted. Real records are untouched. This cannot be undone."
                  needText="PURGE"
                  confirmLabel="Purge demo data"
                  onConfirm={async () => {
                    const res = await api.post<{ deleted: number }>('/api/purge', { confirm: 'PURGE' });
                    toast.success(`Purged ${res.deleted} demo rows.`);
                    void refreshSettings();
                    void loadCtx();
                  }}
                />
              ) : (
                <ConfirmButton
                  label="Load demo dataset"
                  title="Load the demo dataset?"
                  description="Three months of sample records — clearly flagged, purgeable in one click."
                  needText="LOAD"
                  confirmLabel="Load demo"
                  variant="outline"
                  onConfirm={async () => {
                    setBusy(true);
                    try {
                      const res = await api.post<{ posted: number }>('/api/demo', { confirm: 'LOAD' });
                      toast.success(`Demo loaded — ${res.posted} postings through the real engine.`);
                      void refreshSettings();
                      void loadCtx();
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              )}
              {busy ? <InlineSpinner /> : null}
            </div>
          </TabsContent>

          <TabsContent value="backup" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              Exports include every table (documents excepted — download files separately from Documents). Restoring replaces all current data after typing RESTORE.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  const backup = await api.get<Record<string, unknown>>('/api/backup');
                  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `SFG-backup-${new Date().toISOString().slice(0, 10)}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                  toast.success('Backup exported. Keep it somewhere safe.');
                  void refreshSettings();
                }}
              >
                Export full backup (JSON)
              </Button>
              <label className="inline-flex">
                <input
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const backup = JSON.parse(await f.text()) as { format?: string; exportedAt?: string; tables?: Record<string, unknown[]> };
                      if (!backup?.tables || typeof backup.tables !== 'object') {
                        throw new Error('Invalid backup file — expected an export generated by this app.');
                      }
                      const entries = Object.values(backup.tables).filter(Array.isArray);
                      const rowCount = entries.reduce((sum, rows) => sum + rows.length, 0);
                      setRestoreConfirm('');
                      setRestoreCandidate({
                        filename: f.name,
                        exportedAt: typeof backup.exportedAt === 'string' ? backup.exportedAt : 'Unknown',
                        tableCount: Object.keys(backup.tables).length,
                        rowCount,
                        backup: backup as unknown as Record<string, unknown>,
                      });
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : 'Could not read backup file.');
                    } finally {
                      e.target.value = '';
                    }
                  }}
                />
                <span className="inline-flex h-8 items-center rounded-md border px-3 text-xs transition hover:bg-accent cursor-pointer">Restore from file…</span>
              </label>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Every module also exports CSV (transactions, statements…). Statement pages export XLSX. Invoices export PDF.
            </p>
          </TabsContent>

          <TabsContent value="selftest" className="pt-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              26 scenarios covering the PRD §26 requirements plus the 2026 audit additions — debits equal credits, trial balance, A = L + E, revenue &amp; expense recognition, loans, interest, partial payments, agent settlements, weighted-average inventory, depreciation, reconciliation maths, division allocation, recurring generation, reversals, duplicate detection, USD sales &amp; payments, realized FX gain and loss, USD bank revaluation, exchange-rate lookup, 64-bit money beyond MVR 21.47&nbsp;million, bank-account currency compatibility, cross-currency transfers as explicit exchanges, and AR/AP revaluation with the settlement interplay. All fixtures are fictional and rolled back — nothing touches real data.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await api.post<{ passed: number; failed: number; durationMs: number; results: { name: string; passed: boolean; detail: string }[] }>('/api/selftest');
                    if (res.failed === 0) {
                      toast.success(`All ${res.passed} tests passed in ${(res.durationMs / 1000).toFixed(1)}s.`);
                    } else {
                      toast.error(`${res.failed} of ${res.passed + res.failed} tests FAILED.`);
                    }
                    void refreshTest();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Run the accounting self-test
              </Button>
              {busy ? <InlineSpinner label="Running fictional transactions in a rolled-back transaction…" /> : null}
            </div>
            {lastTest?.last ? (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">
                  Last run {fmtDateTime(lastTest.last.ts)} — <span className="font-semibold text-[color:var(--olive)]">{lastTest.last.passed} passed</span>, <span className={lastTest.last.failed ? 'font-semibold text-destructive' : ''}>{lastTest.last.failed} failed</span>, {(lastTest.last.durationMs / 1000).toFixed(1)}s.
                </p>
                {(JSON.parse(lastTest.last.resultsJson) as { name: string; passed: boolean; detail: string }[]).map((r) => (
                  <details key={r.name} className="rounded-lg border p-2 text-xs">
                    <summary className="cursor-pointer">
                      <StatusBadge status={r.passed ? 'POSTED' : 'OVERDUE'} /> {r.name}
                    </summary>
                    <p className="mt-1 text-muted-foreground">{r.detail}</p>
                  </details>
                ))}
              </div>
            ) : (
              <EmptyState title="Never run yet" hint="Run the suite — the accounting engine is only considered complete when every test passes." />
            )}
          </TabsContent>

          <TabsContent value="audit" className="pt-3">
            {(audit?.rows ?? []).length === 0 ? (
              <EmptyState title="No audit entries" />
            ) : (
              <div className="max-h-96 overflow-y-auto sfg-scroll">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-background">
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-2 font-medium">When</th>
                      <th className="p-2 font-medium">Actor</th>
                      <th className="p-2 font-medium">Action</th>
                      <th className="p-2 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(audit?.rows ?? []).map((a) => (
                      <tr key={a.id} className="border-b">
                        <td className="p-2 tabular whitespace-nowrap text-muted-foreground">{fmtDateTime(a.ts)}</td>
                        <td className="p-2">{a.actor}</td>
                        <td className="p-2"><StatusBadge status={a.action === 'DELETE' || a.action === 'PURGE' ? 'OVERDUE' : 'POSTED'} /> {a.action}</td>
                        <td className="p-2 max-w-96 truncate">{a.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SectionCard>

      <Dialog open={!!restoreCandidate} onOpenChange={(o) => { if (!o && !restoring) { setRestoreCandidate(null); setRestoreConfirm(''); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm backup restore</DialogTitle>
            <p className="text-xs text-muted-foreground">
              Restoring replaces all current ledger, sales, inventory, loan, and setup data. This cannot be undone.
            </p>
          </DialogHeader>
          {restoreCandidate ? (
            <div className="space-y-3 text-xs">
              <div className="rounded-lg border bg-muted/30 p-3 space-y-1">
                <p className="flex justify-between gap-2"><span className="text-muted-foreground">File</span><span className="font-medium truncate">{restoreCandidate.filename}</span></p>
                <p className="flex justify-between gap-2"><span className="text-muted-foreground">Exported</span><span className="tabular">{restoreCandidate.exportedAt !== 'Unknown' ? fmtDateTime(restoreCandidate.exportedAt) : 'Unknown'}</span></p>
                <p className="flex justify-between gap-2"><span className="text-muted-foreground">Contents</span><span className="tabular">{restoreCandidate.tableCount} tables · {restoreCandidate.rowCount} rows</span></p>
              </div>
              <div>
                <FieldLabel>Type RESTORE to confirm</FieldLabel>
                <Input value={restoreConfirm} onChange={(e) => setRestoreConfirm(e.target.value)} placeholder="RESTORE" autoComplete="off" />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" disabled={restoring} onClick={() => { setRestoreCandidate(null); setRestoreConfirm(''); }}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={restoring || restoreConfirm.trim() !== 'RESTORE'}
                  onClick={async () => {
                    setRestoring(true);
                    try {
                      await api.post('/api/backup', { action: 'restore', confirm: 'RESTORE', backup: restoreCandidate.backup });
                      toast.success('Backup restored.');
                      setRestoreCandidate(null);
                      setRestoreConfirm('');
                      void loadCtx();
                      void refreshSettings();
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : 'Restore failed.');
                    } finally {
                      setRestoring(false);
                    }
                  }}
                >
                  {restoring ? 'Restoring…' : 'Restore backup'}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
