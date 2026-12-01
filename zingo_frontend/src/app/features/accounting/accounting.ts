import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { FactoryApi } from '../factory/factory.api';
import { AuthService } from '../../core/auth.service';
import { downloadCsv } from '../../shared/csv';
import { errorText } from '../../shared/errors';
import { docDate, Tone, fmtDate, fmtMoney, fmtNumber } from '../../shared/format';
import { Btn, ConfirmService, DataTable, Kpi, PageHeader, RowAction, RowActionEvent, Select, TabItem, TableColumn, TabPanel, Tabs, Tag, ToastService } from '../../ui';
import { FinanceApi } from '../finance/finance.api';
import { AccountingDoc, CashBookRow, JournalLine, OpenItem, Settlement } from '../finance/models';
import { IncomeInvoiceForm } from './income-invoice-form';
import { ExpenseBillForm } from './expense-bill-form';
import { SettleForm } from './settle-form';
import { OrderReasonForm } from '../factory/answer-forms';
import { issuerLines, printVoucher } from '../../shared/print';
import { invoiceStamp } from '../factory/vouchers';
import { richToPlain } from '../../ui/rich-text';
import { SettingsStore } from '../../core/settings.store';

/** `YYYY-MM` -> "Nov 2026" for the period selector */
const periodLabel = (p: string) =>
  p === 'all' ? 'All dates' : new Date(`${p}-01T12:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** one row of an income / expense breakdown, with its share of the total for the bar */
interface Share {
  label: string;
  amount: number;
  pct: number;
}

/** an open item with the accounting document behind it (when there is one), so it can be collected or paid here */
interface OpenRow extends OpenItem {
  doc: AccountingDoc | null;
}

/**
 * Income & Expenses: invoices and bills, collections and payments, the management profit and loss,
 * the general journal and the cash book, for one period or for all dates.
 * Dispatches, collections and approved investment spend post by themselves; only direct income and supplier bills are recorded here.
 */
@Component({
  selector: 'app-accounting',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Btn, DataTable, Kpi, PageHeader, Tag, Tabs, TabPanel, IncomeInvoiceForm, ExpenseBillForm, SettleForm, OrderReasonForm, Select, RouterLink],
  templateUrl: './accounting.html',
  styleUrl: './accounting.css',
})
export class Accounting {
  private fin = inject(FinanceApi);
  private factory = inject(FactoryApi);
  private store = inject(SettingsStore);
  private confirm = inject(ConfirmService);
  private toast = inject(ToastService);
  protected auth = inject(AuthService);

  protected period = signal('all');
  protected tab = signal('overview');
  private tick = signal(0);

  // period-independent data
  protected docs = rxResource({ params: () => this.tick(), stream: () => this.fin.docs() });
  protected settlements = rxResource({ params: () => this.tick(), stream: () => this.fin.settlements() });
  protected currencies = rxResource({ params: () => this.tick(), stream: () => this.fin.currencies() });
  protected incomeCats = rxResource({ stream: () => this.fin.categories('INCOME') });
  protected expenseCats = rxResource({ stream: () => this.fin.categories('EXPENSE') });
  protected periods = rxResource({ params: () => this.tick(), stream: () => this.fin.periods() });
  protected receivables = rxResource({ params: () => this.tick(), stream: () => this.fin.receivables() });
  protected payables = rxResource({ params: () => this.tick(), stream: () => this.fin.payables() });
  protected flows = rxResource({ params: () => this.tick(), stream: () => this.fin.cashFlows() });

  // period-dependent data
  private query = computed(() => ({ tick: this.tick(), period: this.period() }));
  protected statement = rxResource({ params: () => this.query(), stream: ({ params }) => this.fin.incomeStatement(params.period) });
  protected journal = rxResource({ params: () => this.query(), stream: ({ params }) => this.fin.journal(params.period) });
  protected cashBook = rxResource({ params: () => this.query(), stream: ({ params }) => this.fin.cashBook(params.period) });

  protected canWrite = computed(() => this.auth.can('finance'));
  protected money = fmtMoney;
  protected number = fmtNumber;

  protected periodOptions = computed(() => [
    { value: 'all', label: periodLabel('all') },
    ...(this.periods.value() ?? []).map((p) => ({ value: p, label: periodLabel(p) })),
  ]);

  // ───────────── numbers ─────────────
  /** documents dated inside the selected period */
  protected periodDocs = computed(() => {
    const p = this.period();
    return [...(this.docs.value() ?? [])]
      .filter((d) => p === 'all' || d.date.slice(0, 7) === p)
      .sort((a, b) => b.date.localeCompare(a.date) || b.refNo.localeCompare(a.refNo));
  });
  protected periodSettlements = computed(() => {
    const p = this.period();
    return [...(this.settlements.value() ?? [])]
      .filter((s) => p === 'all' || s.date.slice(0, 7) === p)
      .sort((a, b) => b.date.localeCompare(a.date));
  });
  protected waiting = computed(() => (this.docs.value() ?? []).filter((d) => d.needsApproval && !d.approved));
  /** manufacturer invoices waiting for a signature (signed on Manufacturing > Manufacturer payments) */
  private mfrRequests = rxResource({ params: () => this.tick(), stream: () => this.factory.requests() });
  protected mfrToSign = computed(() => (this.mfrRequests.hasValue() ? this.mfrRequests.value() : []).filter((r) => r.status === 'Submitted' && !r.approved).length);

  protected tabs = computed<TabItem[]>(() => [
    { id: 'overview', label: 'Overview & P&L', icon: 'trending-up' },
    { id: 'transactions', label: 'Income / Expenses', icon: 'receipt', count: this.periodDocs().length },
    { id: 'journal', label: 'Journal & Cashbook', icon: 'book' },
  ]);

  private share(rec: Record<string, number> | undefined): Share[] {
    const rows = Object.entries(rec ?? {}).filter(([, v]) => Math.abs(v) > 0.004);
    const max = Math.max(1, ...rows.map(([, v]) => Math.abs(v)));
    return rows.map(([name, amount]) => ({
      label: name.replace(/^(Income|Expense) · /, ''), amount, pct: Math.round((Math.abs(amount) / max) * 100),
    }))
      .sort((a, b) => b.amount - a.amount);
  }
  protected incomeShare = computed(() => this.share(this.statement.value()?.income));
  protected expenseShare = computed(() => this.share(this.statement.value()?.expenses));

  // ───────────── open items ─────────────
  private byRef = computed(() => new Map((this.docs.value() ?? []).map((d) => [d.refNo, d])));
  protected openReceivables = computed<OpenRow[]>(() =>
    (this.receivables.value()?.rows ?? []).map((r) => ({ ...r, doc: this.byRef().get(r.reference) ?? null })));
  protected openPayables = computed<OpenRow[]>(() =>
    (this.payables.value()?.rows ?? []).map((r) => ({ ...r, doc: this.byRef().get(r.reference) ?? null })));

  protected openColumns = (due: string): TableColumn<OpenRow>[] => [
    { id: 'ref', label: 'Document', value: (r) => r.reference, sub: (r) => r.type },
    { id: 'party', label: 'Party', value: (r) => r.party, priority: 2 },
    { id: 'due', label: due, kind: 'date', value: (r) => r.dueDate, priority: 3 },
    { id: 'out', label: 'Outstanding (PKR)', kind: 'money', value: (r) => r.outstanding },
  ];
  protected receivableColumns = this.openColumns('Due');
  protected payableColumns = this.openColumns('Due');

  /** collect / pay only for documents recorded here; dispatch invoices are collected on the Distribution page */
  protected openActions = (r: OpenRow): RowAction[] =>
    this.canWrite() && r.doc && r.doc.approved && r.doc.due > 0
      ? [{ id: 'settle', label: r.doc.kind === 'Income' ? 'Collect' : 'Pay', tone: 'success' }]
      : [];

  // ───────────── documents ─────────────
  protected statusTone = (d: AccountingDoc): Tone => {
    if (d.status === 'Rejected') return 'danger';
    if (!d.approved) return 'warning';
    if (d.due < 0.01) return 'success';
    return d.paid > 0 ? 'info' : 'warning';
  };

  private seatsFor(d: AccountingDoc): ('A' | 'B')[] {
    const seat = this.auth.user()?.seat;
    const mine: ('A' | 'B')[] = seat === 'Both' ? ['A', 'B'] : seat === 'A' ? ['A'] : seat === 'B' ? ['B'] : [];
    return mine.filter((s) => !d.signatures.includes(s));
  }

  /** a document is locked once it has payments, or (for a bill) once it is approved */
  private locked = (d: AccountingDoc) => d.paid > 0 || (d.kind === 'Expense' && d.approved);

  protected docColumns: TableColumn<AccountingDoc>[] = [
    { id: 'ref', label: 'Document', value: (d) => d.refNo, sub: (d) => docDate(d) },
    {
      id: 'kind', label: 'Type', kind: 'tag', value: (d) => d.kind, tone: (d): Tone => (d.kind === 'Income' ? 'success' : 'warning'),
      sub: (d) => d.category, priority: 2,
    },
    { id: 'party', label: 'Customer / vendor', value: (d) => d.party, sub: (d) => d.note, priority: 3 },
    {
      id: 'amount', label: 'Amount (PKR)', kind: 'money', value: (d) => d.amount,
      sub: (d) => (d.currency !== 'PKR' && d.foreignAmount ? `${d.currency} ${fmtNumber(d.foreignAmount)} @ ${d.fxRate}` : null),
    },
    {
      id: 'status', label: 'Status', kind: 'tag', value: (d) => d.status, tone: this.statusTone,
      sub: (d) => (d.status === 'Rejected' ? (d.rejectReason ?? null) : !d.approved ? `${d.signatures.length} of ${d.requiredSignatures} signatures` : d.due > 0 ? `${fmtMoney(d.due)} open` : null),
    },
  ];

  protected docActions = (d: AccountingDoc): RowAction[] => {
    if (!this.canWrite()) return [];
    const acts: RowAction[] = [];
    if (d.status === 'Rejected') return [{ id: 'print', label: 'Print bill' }, { id: 'delete', label: 'Delete', tone: 'danger' }];
    if (d.needsApproval && !d.approved) {
      acts.push(...this.seatsFor(d).map((s): RowAction => ({ id: `sign-${s}`, label: `Sign ${s}`, tone: 'success' })));
      acts.push({ id: 'reject', label: 'Reject bill', tone: 'danger' });
    }
    if (d.approved && d.due > 0) acts.push({ id: 'settle', label: d.kind === 'Income' ? 'Collect' : 'Pay', tone: 'success' });
    if (!this.locked(d)) {
      acts.push({ id: 'edit', label: 'Edit' }, { id: 'delete', label: 'Delete', tone: 'danger' });
    }
    acts.push({ id: 'print', label: d.kind === 'Income' ? 'Print invoice' : 'Print bill' });
    return acts;
  };

  protected settlementColumns: TableColumn<Settlement>[] = [
    { id: 'ref', label: 'Entry', value: (s) => s.refNo, sub: (s) => docDate(s) },
    { id: 'doc', label: 'Document', value: (s) => s.document.refNo, sub: (s) => s.document.party, priority: 2 },
    {
      id: 'flow', label: 'Flow', kind: 'tag', value: (s) => (s.document.kind === 'Income' ? 'Receipt' : 'Payment'),
      tone: (s): Tone => (s.document.kind === 'Income' ? 'success' : 'warning'), priority: 2,
    },
    { id: 'amount', label: 'Amount (PKR)', kind: 'money', value: (s) => s.amount },
    { id: 'method', label: 'Method', value: (s) => s.method, sub: (s) => s.note, priority: 3 },
  ];

  // ───────────── journal and cash book ─────────────
  protected journalColumns: TableColumn<JournalLine>[] = [
    { id: 'date', label: 'Date / reference', value: (j) => fmtDate(j.date), sub: (j) => j.reference },
    { id: 'account', label: 'Account', value: (j) => j.account, sub: (j) => j.accountCode, priority: 2 },
    { id: 'desc', label: 'Description', value: (j) => j.description, sub: (j) => j.source, priority: 3 },
    { id: 'debit', label: 'Debit', kind: 'money', value: (j) => (j.debit ? j.debit : '') },
    { id: 'credit', label: 'Credit', kind: 'money', value: (j) => (j.credit ? j.credit : '') },
  ];
  protected journalTotals = computed(() => {
    const rows = this.journal.value() ?? [];
    return {
      date: 'Total',
      debit: fmtMoney(rows.reduce((n, r) => n + Number(r.debit), 0)),
      credit: fmtMoney(rows.reduce((n, r) => n + Number(r.credit), 0)),
    };
  });

  protected cashColumns: TableColumn<CashBookRow>[] = [
    { id: 'date', label: 'Date / reference', value: (c) => fmtDate(c.date), sub: (c) => c.reference },
    { id: 'desc', label: 'Transaction', value: (c) => c.description, sub: (c) => c.source, priority: 2 },
    { id: 'in', label: 'Cash in', kind: 'money', value: (c) => (c.cashIn ? c.cashIn : '') },
    { id: 'out', label: 'Cash out', kind: 'money', value: (c) => (c.cashOut ? c.cashOut : '') },
    { id: 'balance', label: 'Balance', kind: 'money', value: (c) => c.balance },
  ];
  /** newest movement first, as in the prototype */
  protected cashRows = computed(() => [...(this.cashBook.value() ?? [])].reverse());

  // ───────────── forms ─────────────
  protected docKind = signal<'Income' | 'Expense'>('Income');
  protected editingDoc = signal<AccountingDoc | null>(null);
  protected settleOpen = signal(false);
  /** a bill being rejected, with the reason panel */
  protected rejectOpen = signal(false);
  protected rejecting = signal<AccountingDoc | null>(null);
  protected rejectRun = (reason: string) => this.fin.rejectDoc(this.rejecting()!.id, reason);
  protected settling = signal<AccountingDoc | null>(null);

  protected reload() {
    this.tick.update((n) => n + 1);
  }

  /** an income invoice opens the step-by-step invoice; an expense bill the short form */
  protected incomeOpen = signal(false);
  protected billOpen = signal(false);

  protected openDoc(kind: 'Income' | 'Expense', doc: AccountingDoc | null = null) {
    this.docKind.set(kind);
    this.editingDoc.set(doc);
    if (kind === 'Income') this.incomeOpen.set(true);
    else this.billOpen.set(true);
  }

  protected openSettle(doc: AccountingDoc) {
    this.settling.set(doc);
    this.settleOpen.set(true);
  }

  protected onOpenAction(e: RowActionEvent<OpenRow>) {
    if (e.id === 'settle' && e.row.doc) this.openSettle(e.row.doc);
  }

  protected async onDocAction(e: RowActionEvent<AccountingDoc>) {
    const doc = e.row;
    if (e.id === 'edit') return this.openDoc(doc.kind, doc);
    if (e.id === 'settle') return this.openSettle(doc);
    if (e.id === 'print') return this.print(doc);
    if (e.id === 'reject') {
      this.rejecting.set(doc);
      return this.rejectOpen.set(true);
    }

    if (e.id === 'sign-A' || e.id === 'sign-B') {
      this.fin.signDoc(doc.id, e.id === 'sign-A' ? 'A' : 'B').subscribe({
        next: (res) => {
          this.toast.success(res.approved
            ? 'Fully approved. The bill is now in payables and can be paid.'
            : 'Signature recorded. Waiting for the other signatory.');
          this.reload();
        },
        error: (err) => this.toast.error(errorText(err)),
      });
      return;
    }

    if (e.id === 'delete') {
      const ok = await this.confirm.ask({
        title: `Delete ${doc.refNo}?`,
        message: `The ${doc.kind.toLowerCase()} for ${doc.party} (${fmtMoney(doc.amount)}) will be removed. This cannot be undone.`,
        confirmLabel: 'Delete document',
        tone: 'danger',
      });
      if (!ok) return;
      this.fin.deleteDoc(doc.id).subscribe({
        next: () => { this.toast.success('Document deleted.'); this.reload(); },
        error: (err) => this.toast.error(errorText(err)),
      });
    }
  }

  /** an income invoice (with its SKU lines) or a bill, printed or saved as PDF */
  protected print(d: AccountingDoc) {
    const income = d.kind === 'Income';
    const cur = d.currency || 'PKR';
    const lines = d.lines ?? [];
    printVoucher({
      title: income ? (d.status === 'Draft' ? 'Draft invoice' : 'Invoice') : 'Bill', ref: d.invoiceNo || d.refNo,
      company: this.store.settings()?.companyName,
      facts: [
        ['Date', fmtDate(d.date)], [income ? 'Customer' : 'Supplier', d.party], ['Category', d.category],
        ...(d.dueDate ? [['Due', fmtDate(d.dueDate)] as [string, string]] : []),
        ...(income && d.orderRef ? [['Order / PO', d.orderRef] as [string, string]] : []),
        ...(!income && d.billType ? [['Bill type', d.billType] as [string, string]] : []),
        ['Amount', `${fmtMoney(d.amount)}${cur !== 'PKR' && d.foreignAmount ? ` (${cur} ${d.foreignAmount})` : ''}`],
        ...(d.taxAmount ? [['Sales tax', fmtMoney(d.taxAmount)] as [string, string]] : []),
        ...(d.whtAmount ? [['Withholding', fmtMoney(d.whtAmount)] as [string, string]] : []),
        ['Paid', fmtMoney(d.paid)], ['Status', d.status], ...(d.rejectReason ? [['Reason', d.rejectReason] as [string, string]] : []),
      ],
      table: lines.length ? {
        head: ['Item', 'Quantity', 'Packets', `Price / packet (${cur})`, `Amount (${cur})`],
        rows: lines.map((l) => [`${l.sku} · ${l.name}`, `${l.qty} ${l.uom === 'Cartons' ? 'bundles' : l.uom.toLowerCase()}`, String(l.packs), String(l.sellPrice), (l.packs * l.sellPrice).toFixed(2)]),
      } : undefined,
      note: [d.note ? richToPlain(d.note) : '', income ? '' : `Approvals: ${d.signatures.length} of ${d.requiredSignatures}.`].filter(Boolean).join(' ') || undefined,
      invoice: {
        from: income ? { name: this.store.settings()?.companyName ?? 'Zen Foods', lines: issuerLines() } : { name: d.party },
        to: income ? { name: d.party, lines: [d.customerTaxId ? `Tax ID ${d.customerTaxId}` : '', d.region ?? ''] } : { name: this.store.settings()?.companyName ?? 'Zen Foods', lines: issuerLines() },
        meta: [
          ['Date Issue', fmtDate(d.date)], ['Due Date', d.dueDate ? fmtDate(d.dueDate) : 'On receipt'],
          [income ? 'Order / PO' : 'Bill type', (income ? d.orderRef : d.billType) || '-'], ['Zingoo ref.', d.refNo],
        ],
        totals: [
          ...(d.taxAmount ? [{ label: 'Sales tax', value: fmtMoney(d.taxAmount) }] : []),
          ...(d.whtAmount ? [{ label: 'Withholding', value: '− ' + fmtMoney(d.whtAmount) }] : []),
          { label: `Total${cur !== 'PKR' && d.foreignAmount ? ` (${cur} ${d.foreignAmount})` : ''}`, value: fmtMoney(d.amount), strong: true },
        ],
        paid: fmtMoney(d.paid),
        balance: fmtMoney(Math.max(0, d.due)),
        status: invoiceStamp(d.amount, d.paid, d.dueDate, d.status !== 'Draft' && d.status !== 'Rejected', d.status),
      },
    });
  }

  // ───────────── CSV ─────────────
  protected exportCsv() {
    const stamp = this.period() === 'all' ? 'all-dates' : this.period();
    downloadCsv(`zingoo-accounting-${stamp}.csv`, [
      {
        title: 'GENERAL JOURNAL',
        rows: (this.journal.value() ?? []).map((j) => ({
          date: j.date, source: j.source, reference: j.reference, description: j.description,
          account: j.account, debit: j.debit, credit: j.credit,
        })),
      },
      {
        title: 'INCOME AND EXPENSE DOCUMENTS',
        rows: this.periodDocs().map((d) => ({
          reference: d.refNo, date: d.date, type: d.kind, category: d.category, party: d.party,
          currency: d.currency, amount_pkr: d.amount, settled: d.paid, open: d.due, status: d.status, due_date: d.dueDate, note: d.note,
        })),
      },
      {
        title: 'RECEIPTS AND PAYMENTS',
        rows: this.periodSettlements().map((s) => ({
          reference: s.refNo, date: s.date, document: s.document.refNo, party: s.document.party,
          flow: s.document.kind === 'Income' ? 'Receipt' : 'Payment', amount_pkr: s.amount, method: s.method,
        })),
      },
    ]);
  }
}
