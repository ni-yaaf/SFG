import { NextRequest, NextResponse } from 'next/server';
import { guard, ApiError } from '@/server/api';
import { db } from '@/lib/db';
import { getTrialBalance, getGeneralLedger, getARByCustomer, getAPBySupplier, getInventoryValuation, getLoanBalances } from '@/server/reports/ledger';
import { getBalanceSheet, getCashFlow, getEquityStatement, getIncomeStatement } from '@/server/reports/statements';
import { resolvePreset } from '@/lib/dates';
import ExcelJS from 'exceljs';
import { n } from '@/lib/bigmoney';

// POST /api/export/xlsx — server-generated Excel workbooks for statements.
// body: { kind: 'trial-balance'|'income'|'balance-sheet'|'cash-flow'|'equity'|'ar'|'ap'|'loans'|'inventory'|'assets'|'gl'|'transactions', preset?, accountId?, from?, to? }

export const POST = guard(async (req: NextRequest) => {
  const body = await req.json().catch(() => null);
  const kind = String(body?.kind ?? '');
  const presetId = String(body?.preset ?? 'this-year');
  const preset = resolvePreset(presetId) ?? resolvePreset('this-year')!;
  const from = body?.from ? new Date(body.from) : preset.from;
  const to = body?.to ? new Date(body.to) : preset.to;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SFG Finance & Operations';
  wb.created = new Date();
  const ws = wb.addWorksheet('Report');
  const settings = await db.settings.findUnique({ where: { id: 'main' } });
  const company = settings?.companyName ?? 'Saimaa Family Group';

  const money = (cents: number) => cents / 100;
  const header = (title: string, cols: string[]) => {
    ws.addRow([company]);
    ws.addRow([title, `Period: ${from.toISOString().slice(0, 10)} → ${to.toISOString().slice(0, 10)}`]);
    ws.addRow([]);
    ws.addRow(cols);
    ws.getRow(4).font = { bold: true };
    ws.getRow(1).font = { bold: true, size: 14 };
  };

  const done = () => {
    for (let i = 1; i <= ws.rowCount; i++) {
      const row = ws.getRow(i);
      row.eachCell((cell) => {
        if (typeof cell.value === 'number') cell.numFmt = '#,##0.00';
      });
    }
  };

  switch (kind) {
    case 'transactions': {
      const rows = await db.transaction.findMany({ where: { date: { gte: from, lte: to } }, orderBy: { date: 'asc' } });
      header('Transaction register', ['Date', 'Ref', 'Type', 'Description', 'Method', 'Amount (MVR)', 'Status']);
      for (const t of rows) {
        ws.addRow([t.date.toISOString().slice(0, 10), t.ref, t.type, t.description, t.method ?? '', money(n(t.amountCents)), t.status]);
      }
      break;
    }
    case 'trial-balance': {
      const tb = await getTrialBalance({ from, to });
      header('Trial balance', ['Code', 'Account', 'Type', 'Debit (MVR)', 'Credit (MVR)', 'Balance (MVR)']);
      for (const r of tb.rows) ws.addRow([r.code, r.name, r.type, r.debit ? money(r.debit) : null, r.credit ? money(r.credit) : null, money(r.balance)]);
      ws.addRow(['', 'TOTAL', '', money(tb.totalDebit), money(tb.totalCredit), '']);
      break;
    }
    case 'income': {
      const is = await getIncomeStatement({ from, to });
      header('Income statement', ['', 'Amount (MVR)']);
      for (const r of is.revenue) ws.addRow(['Revenue — ' + r.name, money(r.amount)]);
      ws.addRow(['Total revenue', money(is.totalRevenue)]).font = { bold: true };
      for (const c of is.cogs) ws.addRow(['COGS — ' + c.name, money(c.amount)]);
      ws.addRow(['Gross profit', money(is.grossProfit)]).font = { bold: true };
      for (const e of is.expenses) ws.addRow(['Expense — ' + e.name, money(e.amount)]);
      ws.addRow(['Total expenses', money(is.totalExpenses)]).font = { bold: true };
      ws.addRow(['NET PROFIT', money(is.netProfit)]).font = { bold: true };
      break;
    }
    case 'balance-sheet': {
      const bs = await getBalanceSheet(to);
      header('Balance sheet', ['', 'Amount (MVR)']);
      for (const a of bs.assets) ws.addRow([`ASSET — ${a.name}`, money(a.amount)]);
      ws.addRow(['Total assets', money(bs.totalAssets)]).font = { bold: true };
      for (const l of bs.liabilities) ws.addRow([`LIABILITY — ${l.name}`, money(l.amount)]);
      ws.addRow(['Total liabilities', money(bs.totalLiabilities)]).font = { bold: true };
      for (const e of bs.equity) ws.addRow([`EQUITY — ${e.name}`, money(e.amount)]);
      ws.addRow(['Current period result', money(bs.currentEarnings)]);
      ws.addRow(['Total equity', money(bs.totalEquity)]).font = { bold: true };
      ws.addRow(['CHECK: assets − liabilities − equity', money(bs.check)]).font = { bold: true };
      break;
    }
    case 'cash-flow': {
      const cf = await getCashFlow({ from, to });
      header('Cash flow statement (direct)', ['Category', 'Detail', 'Amount (MVR)']);
      for (const o of cf.operating) ws.addRow(['Operating', o.label, money(o.amount)]);
      for (const i of cf.investing) ws.addRow(['Investing', i.label, money(i.amount)]);
      for (const f of cf.financing) ws.addRow(['Financing', f.label, money(f.amount)]);
      ws.addRow(['', 'Opening cash', money(cf.opening)]);
      ws.addRow(['', 'Net change', money(cf.netChange)]).font = { bold: true };
      ws.addRow(['', 'Closing cash', money(cf.closing)]).font = { bold: true };
      break;
    }
    case 'equity': {
      const eq = await getEquityStatement({ from, to });
      header("Owner's equity statement", ['Item', 'Amount (MVR)']);
      ws.addRow(['Opening equity', money(eq.openingEquity)]);
      ws.addRow(['Capital contributions', money(eq.capitalContributions)]);
      ws.addRow(['Drawings', -money(eq.drawings)]);
      ws.addRow(['Net income', money(eq.netIncome)]);
      ws.addRow(['Closing equity', money(eq.closingEquity)]).font = { bold: true };
      break;
    }
    case 'ar': {
      const ar = await getARByCustomer();
      header('Accounts receivable', ['Customer', 'Type', 'Balance (MVR)']);
      for (const a of ar) ws.addRow([a.name, a.type, money(a.balanceCents)]);
      break;
    }
    case 'ap': {
      const ap = await getAPBySupplier();
      header('Accounts payable', ['Supplier', 'Balance (MVR)']);
      for (const a of ap) ws.addRow([a.name, money(a.balanceCents)]);
      break;
    }
    case 'loans': {
      const loans = await getLoanBalances();
      header('Loan report', ['Loan', 'Direction', 'Counterparty', 'Principal (MVR)', 'Paid (MVR)', 'Outstanding (MVR)', 'Status']);
      for (const l of loans) {
        ws.addRow([l.loanNo, l.direction, l.counterparty, money(l.principalCents), money(l.paidPrincipalCents), money(l.remainingPrincipalCents), l.status]);
      }
      break;
    }
    case 'inventory': {
      const inv = await getInventoryValuation();
      header('Inventory valuation (weighted average)', ['Species', 'Weight (kg)', 'Avg cost (MVR/kg)', 'Value (MVR)']);
      for (const i of inv) ws.addRow([i.name, i.weightG / 1000, money(i.avgCentsPerKg), money(i.valueCents)]);
      break;
    }
    case 'assets': {
      const assets = await db.asset.findMany({ orderBy: { purchaseDate: 'asc' } });
      const depRuns = await db.depRun.findMany();
      header('Fixed assets register', ['Asset', 'Category', 'Cost (MVR)', 'Accum. dep. (MVR)', 'Book value (MVR)', 'Status']);
      for (const a of assets) {
        const accum = depRuns.filter((r) => r.assetId === a.id).reduce((s, r) => s + n(r.amountCents), 0);
        ws.addRow([a.name, a.category, money(n(a.costCents)), money(accum), money(n(a.costCents) - accum), a.status]);
      }
      break;
    }
    case 'gl': {
      const accountId = String(body?.accountId ?? '');
      if (!accountId) throw new ApiError('accountId is required for the general ledger.');
      const gl = await getGeneralLedger(accountId, { from, to });
      header(`General ledger — ${gl.account.name} (${gl.account.code})`, ['Date', 'Ref', 'Memo', 'Debit (MVR)', 'Credit (MVR)', 'Balance (MVR)']);
      for (const r of gl.rows) ws.addRow([r.date.toISOString().slice(0, 10), r.ref, r.memo, r.debit ? money(r.debit) : null, r.credit ? money(r.credit) : null, money(r.balance)]);
      break;
    }
    default:
      throw new ApiError('Unknown export kind.');
  }

  done();
  const buffer = await wb.xlsx.writeBuffer();
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="SFG-${kind}-${to.toISOString().slice(0, 10)}.xlsx"`,
    },
  });
});
