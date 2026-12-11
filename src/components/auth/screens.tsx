'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MoneyInput, centsOf } from '@/components/shared';
import { Loader2, ShieldCheck } from 'lucide-react';

// SFG — first-run setup wizard + sign-in. No default credentials are ever
// shipped; the administrator account is created here.

export function SetupWizard() {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [admin, setAdmin] = useState({ name: '', email: '', password: '', confirm: '' });
  const [company, setCompany] = useState({ name: 'Saimaa Family Group', address: 'Velidhoo, Noonu Atoll, Maldives', phone: '', email: '' });
  const [accounts, setAccounts] = useState<
    { name: string; type: 'CASH' | 'BANK'; bankName: string; accountNo: string; opening: string; currency: 'MVR' | 'USD'; openingRate: string }[]
  >([
    { name: 'Cash on Hand', type: 'CASH', bankName: '', accountNo: '', opening: '', currency: 'MVR', openingRate: '' },
    { name: 'BML — Main Account', type: 'BANK', bankName: 'Bank of Maldives', accountNo: '', opening: '', currency: 'MVR', openingRate: '' },
  ]);
  const [loadDemo, setLoadDemo] = useState(false); // opt-in: clean setup by default

  const valid0 = admin.name.trim().length >= 2 && /.+@.+\..+/.test(admin.email) && admin.password.length >= 8 && admin.password === admin.confirm;

  // a USD account with an opening balance needs the rate used (MVR per 1 USD)
  const rateBpOf = (v: string): number | null => {
    const p = parseFloat(String(v).replace(/[,\s]/g, ''));
    if (!isFinite(p) || p <= 0) return null;
    return Math.round(p * 10000);
  };
  const invalidUsdOpening = accounts.find(
    (a) => a.currency === 'USD' && (centsOf(a.opening) ?? 0) > 0 && (() => { const r = rateBpOf(a.openingRate); return r == null || r < 10000 || r > 1000000; })()
  );

  const submit = async () => {
    if (invalidUsdOpening) {
      toast.error(`“${invalidUsdOpening.name}”: enter the exchange rate used for the USD opening balance (MVR per 1 USD, e.g. 15.42).`);
      return;
    }
    setBusy(true);
    try {
      const payload = {
        admin: { name: admin.name.trim(), email: admin.email.trim(), password: admin.password },
        company,
        accounts: accounts
          .filter((a) => a.name.trim())
          .map((a) => ({
            name: a.name.trim(),
            type: a.type,
            bankName: a.bankName.trim(),
            accountNo: a.accountNo.trim(),
            openingCents: centsOf(a.opening) ?? 0,
            currency: a.currency,
            openingRateBp: a.currency === 'USD' ? rateBpOf(a.openingRate) : null,
          })),
        loadDemo,
      };
      const res = await api.post<{ ok: boolean; demoError: string | null }>('/api/setup', payload);
      if (res.demoError) toast.warning('Setup complete, but the demo dataset stopped partway: ' + res.demoError);
      else toast.success('Setup complete. Signing you in…');
      const login = await signIn('credentials', { email: admin.email.trim(), password: admin.password, redirect: false });
      if (login?.error) {
        toast.error('Account created, but sign-in failed. Reload and sign in.');
      } else {
        window.location.reload();
      }
      void res;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-xl p-6">
        <div className="mb-4 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[color:var(--gold)] text-sm font-bold text-black">SF</div>
          <div>
            <h1 className="text-lg font-semibold">SFG Finance &amp; Operations</h1>
            <p className="text-xs text-muted-foreground">First-run setup — Saimaa Family Group, Velidhoo, Noonu Atoll, Maldives</p>
          </div>
        </div>

        <div className="mb-4 flex gap-1.5">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-[color:var(--gold)]' : 'bg-muted'}`} />
          ))}
        </div>

        {step === 0 ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">1 · Administrator account</p>
            <div>
              <Label className="text-xs">Your name</Label>
              <Input value={admin.name} onChange={(e) => setAdmin({ ...admin, name: e.target.value })} placeholder="e.g. Ahmed Saimaa" />
            </div>
            <div>
              <Label className="text-xs">Email (used to sign in)</Label>
              <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} placeholder="you@sfg.mv" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Password (min 8 characters)</Label>
                <Input type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs">Confirm password</Label>
                <Input type="password" value={admin.confirm} onChange={(e) => setAdmin({ ...admin, confirm: e.target.value })} />
              </div>
            </div>
            {admin.password && admin.confirm && admin.password !== admin.confirm ? (
              <p className="text-xs text-destructive">Passwords do not match.</p>
            ) : null}
            {!valid0 && (admin.name || admin.email || admin.password || admin.confirm) ? (
              <p className="text-xs text-muted-foreground">
                Enter a name (2+ chars), valid email, and matching 8+ character password to continue.
              </p>
            ) : null}
          </div>
        ) : null}

        {step === 1 ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">2 · Company details</p>
            <div>
              <Label className="text-xs">Registered name</Label>
              <Input value={company.name} onChange={(e) => setCompany({ ...company, name: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">Address</Label>
              <Input value={company.address} onChange={(e) => setCompany({ ...company, address: e.target.value })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label className="text-xs">Phone</Label>
                <Input value={company.phone} onChange={(e) => setCompany({ ...company, phone: e.target.value })} />
              </div>
              <div>
                <Label className="text-xs">Email</Label>
                <Input value={company.email} onChange={(e) => setCompany({ ...company, email: e.target.value })} />
              </div>
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">3 · Cash &amp; bank accounts (opening balances optional)</p>
            <p className="text-xs text-muted-foreground">
              Opening balances post to Opening Balance Equity (3900). A USD account's opening balance is entered in USD together with the rate used. You can add more accounts later under Bank Accounts.
            </p>
            {accounts.map((a, i) => (
              <div key={i} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_100px_92px_1fr_auto]">
                <div>
                  <Label className="text-xs">Account name</Label>
                  <Input value={a.name} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                </div>
                <div>
                  <Label className="text-xs">Type</Label>
                  <select
                    className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
                    value={a.type}
                    onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, type: e.target.value as 'CASH' | 'BANK' } : x)))}
                  >
                    <option value="CASH">Cash</option>
                    <option value="BANK">Bank</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Currency</Label>
                  <select
                    className="h-9 w-full rounded-md border bg-transparent px-2 text-sm"
                    value={a.currency}
                    onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, currency: e.target.value as 'MVR' | 'USD', openingRate: e.target.value === 'USD' ? x.openingRate : '' } : x)))}
                  >
                    <option value="MVR">MVR</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
                <div>
                  <Label className="text-xs">Opening balance{a.currency === 'USD' ? ' (USD)' : ''}</Label>
                  <MoneyInput value={a.opening} onChange={(v) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, opening: v } : x)))} />
                  {a.currency === 'USD' && (centsOf(a.opening) ?? 0) > 0 ? (
                    <div className="mt-1.5">
                      <Label className="text-xs">Rate — MVR per 1 USD (e.g. 15.42)</Label>
                      <Input
                        value={a.openingRate}
                        onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, openingRate: e.target.value } : x)))}
                        inputMode="decimal"
                        placeholder="15.42"
                      />
                    </div>
                  ) : null}
                </div>
                <div className="flex items-end">
                  <Button variant="ghost" size="sm" onClick={() => setAccounts(accounts.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                </div>
              </div>
            ))}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAccounts([...accounts, { name: '', type: 'BANK', bankName: '', accountNo: '', opening: '', currency: 'MVR', openingRate: '' }])}
            >
              + Add account
            </Button>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">4 · Sample data (optional)</p>
            <div className="flex items-start gap-3 rounded-lg border p-3">
              <input
                type="checkbox"
                id="loadDemo"
                checked={loadDemo}
                onChange={(e) => setLoadDemo(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[color:var(--gold)]"
              />
              <label htmlFor="loadDemo" className="text-xs">
                <span className="font-medium">Load the labelled demo dataset</span>
                <span className="block text-muted-foreground">
                  Three months of sample trips, sales, shipments, loans and statements — created through the same posting engine. Clearly flagged,
                  one-click purge in Settings, never mixed with real records.
                </span>
              </label>
            </div>
            <p className="flex items-center gap-2 rounded-lg border p-3 text-xs text-muted-foreground">
              <ShieldCheck className="h-4 w-4 text-[color:var(--olive)]" />
              The chart of accounts, the “Fishing &amp; Fish Sales” division and common fish species are created automatically.
            </p>
          </div>
        ) : null}

        <div className="mt-5 flex items-center justify-between">
          <Button variant="outline" size="sm" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>
            Back
          </Button>
          {step < 3 ? (
            <Button size="sm" disabled={step === 0 && !valid0} onClick={() => setStep(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button size="sm" onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Finish setup
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}

export function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[color:var(--gold)] text-sm font-bold text-black">SF</div>
          <div>
            <h1 className="text-lg font-semibold">SFG Finance &amp; Operations</h1>
            <p className="text-xs text-muted-foreground">Saimaa Family Group — sign in</p>
          </div>
        </div>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Email</Label>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          </div>
          <div>
            <Label className="text-xs">Password</Label>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <Button
            className="w-full"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              const res = await signIn('credentials', { email, password, redirect: false });
              setBusy(false);
              if (res?.error) {
                setError('Sign-in failed. Check your email and password.');
              } else {
                window.location.reload();
              }
            }}
          >
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Sign in
          </Button>
        </div>
      </Card>
    </div>
  );
}
