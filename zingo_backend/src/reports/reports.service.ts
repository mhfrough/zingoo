import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { StockService } from '../catalog/stock.service';
import { round2 } from '../common/numeric.transformer';
import { OrdersService } from '../distribution/distribution.service';
import { ExportsService } from '../exports/exports.service';
import { AccountingService, FinanceService } from '../finance/finance.service';
import { BatchesService } from '../manufacturing/manufacturing.service';
import { ProductionOrdersService } from '../manufacturing/production-orders.service';
import { PaymentRequestsService } from '../manufacturing/payment-requests.service';
import { ShipmentsService } from '../manufacturing/shipments.service';
import { DistInvoicesService } from '../manufacturing/dist-invoices.service';
import { DistOrderMoneyService } from '../manufacturing/dist-order-money.service';
import { SettingsService } from '../setup/setup.service';
import { PortalRequest } from '../portal/portal.entities';
import { movementOf } from '../manufacturing/order-movement';
import { ProductionOrder } from '../manufacturing/production-orders.entities';
const amt = (n: number | string) => Number(n).toLocaleString('en-US');

/** Period filter: 'all' or 'YYYY-MM'. */
type Period = string;

/**
 * Read-only reports. Money figures come from the ledger (so they always agree with each other);
 * stock and approvals come from the documents.
 */
/** An investor's expected return shows as an alert from this many days before the date ... */
const RETURN_ALERT_BEFORE_DAYS = 14;
/** ... until this many days after it. */
const RETURN_ALERT_AFTER_DAYS = 30;

/** true when `date` (yyyy-mm-dd) is within the alert window around today */
function returnDue(date: string): boolean {
  const day = 86_400_000;
  const diff = (Date.parse(date) - Date.parse(new Date().toISOString().slice(0, 10))) / day;
  return diff <= RETURN_ALERT_BEFORE_DAYS && diff >= -RETURN_ALERT_AFTER_DAYS;
}

@Injectable()
export class ReportsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly stockSvc: StockService,
    private readonly orders: OrdersService,
    private readonly batches: BatchesService,
    private readonly finance: FinanceService,
    private readonly accounting: AccountingService,
    private readonly exportsSvc: ExportsService,
    private readonly productionOrders: ProductionOrdersService,
    private readonly paymentRequests: PaymentRequestsService,
    private readonly shipments: ShipmentsService,
    private readonly distInvoices: DistInvoicesService,
    private readonly orderMoney: DistOrderMoneyService,
  ) {}

  /** net balance (debit - credit) of one ledger account */
  async accountNet(name: string): Promise<number> {
    const [r] = await this.db.query(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float8 AS net
         FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode" WHERE a.name = $1`,
      [name],
    );
    return round2(r.net);
  }

  // ───────────── income statement ─────────────

  async incomeStatement(period: Period = 'all') {
    const rows: { name: string; type: string; debit: number; credit: number }[] = await this.db.query(
      `SELECT a.name, a.type, SUM(l.debit)::float8 AS debit, SUM(l.credit)::float8 AS credit
         FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode"
        WHERE $1::text = 'all' OR to_char(l."entryDate", 'YYYY-MM') = $1::text
        GROUP BY a.name, a.type`,
      [period],
    );
    let sales = 0, other = 0, cogs = 0, opex = 0;
    const income: Record<string, number> = {};
    const expenses: Record<string, number> = {};
    for (const r of rows) {
      if (r.type === 'Revenue') {
        const v = r.credit - r.debit;
        if (['Sales Revenue', 'Export Sales Revenue', 'Sales Returns & Allowances'].includes(r.name)) sales += v; else other += v;
        income[r.name] = round2(v);
      } else if (r.type === 'COGS') {
        cogs += r.debit - r.credit;
      } else if (r.type === 'Expense') {
        const v = r.debit - r.credit;
        opex += v;
        expenses[r.name] = round2(v);
      }
    }
    const revenue = sales + other;
    return {
      period,
      sales: round2(sales), other: round2(other), revenue: round2(revenue), cogs: round2(cogs),
      grossProfit: round2(revenue - cogs), operatingExpenses: round2(opex), netProfit: round2(revenue - cogs - opex),
      income, expenses,
    };
  }

  // ───────────── books ─────────────

  async trialBalance() {
    const rows: { code: string; name: string; type: string; debit: number; credit: number }[] = await this.db.query(
      `SELECT a.code, a.name, a.type,
              COALESCE(SUM(l.debit), 0)::float8 AS debit, COALESCE(SUM(l.credit), 0)::float8 AS credit
         FROM accounts a LEFT JOIN ledger_entries l ON l."accountCode" = a.code
        GROUP BY a.code, a.name, a.type ORDER BY a.code`,
    );
    const accounts = rows.map((r) => ({ ...r, debit: round2(r.debit), credit: round2(r.credit), net: round2(r.debit - r.credit) }));
    const debit = round2(accounts.reduce((s, r) => s + r.debit, 0));
    const credit = round2(accounts.reduce((s, r) => s + r.credit, 0));
    return { accounts, totalDebit: debit, totalCredit: credit, balanced: Math.abs(debit - credit) < 0.005 };
  }

  /**
   * One account's ledger (or every account with code "all"), oldest first, with the running balance
   * (debit - credit). The period only filters the rows; the running balance carries on from earlier months.
   */
  async accountLedger(code = 'all', period: Period = 'all') {
    const rows: any[] = await this.db.query(
      `SELECT l.id, to_char(l."entryDate", 'YYYY-MM-DD') AS date, l.reference, l.source, l.description,
              a.code AS "accountCode", a.name AS account, l.debit::float8 AS debit, l.credit::float8 AS credit
         FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode"
        WHERE $1::text = 'all' OR a.code = $1::text
        ORDER BY l."entryDate", l.seq`,
      [code],
    );
    let running = 0;
    const all = rows.map((r) => ({ ...r, running: (running = round2(running + r.debit - r.credit)) }));
    return period === 'all' ? all : all.filter((r) => r.date.slice(0, 7) === period);
  }

  /** assets, liabilities and equity from the ledger; current profit is shown on its own line */
  async balanceSheet() {
    const tb = await this.trialBalance();
    const of = (type: string, sign: 1 | -1) =>
      tb.accounts.filter((a) => a.type === type && Math.abs(a.net) > 0.004).map((a) => ({ code: a.code, name: a.name, balance: round2(sign * a.net) }));
    const sum = (rows: { balance: number }[]) => round2(rows.reduce((s, r) => s + r.balance, 0));
    const assets = of('Asset', 1);
    const liabilities = of('Liability', -1);
    const equity = of('Equity', -1);
    const revenue = round2(-tb.accounts.filter((a) => a.type === 'Revenue').reduce((s, a) => s + a.net, 0));
    const expense = round2(tb.accounts.filter((a) => a.type === 'COGS' || a.type === 'Expense').reduce((s, a) => s + a.net, 0));
    const profit = round2(revenue - expense);
    return {
      assets, liabilities, equity, revenue, expense, profit,
      totalAssets: sum(assets), totalLiabilities: sum(liabilities), totalEquity: round2(sum(equity) + profit),
      difference: round2(sum(assets) - sum(liabilities) - sum(equity) - profit),
    };
  }

  /** open receivables by how far past due they are, as of today */
  async agedReceivables() {
    const [{ rows }, s] = await Promise.all([this.receivables(), this.settings.get()]);
    const asOf = new Date().toISOString().slice(0, 10);
    const day = 86_400_000;
    // the day limits come from Settings & Data, e.g. [30, 60, 90] -> 1-30, 31-60, 61-90, over 90
    const limits = (s.agingBuckets?.length ? s.agingBuckets : [30, 60, 90]).map(Number);
    const buckets = [
      'Not yet due',
      ...limits.map((hi, i) => `${i === 0 ? 1 : limits[i - 1] + 1}-${hi} days`),
      `Over ${limits[limits.length - 1]} days`,
    ];
    const aged = rows.map((r) => {
      const overdue = Math.floor((Date.parse(asOf) - Date.parse(String(r.dueDate).slice(0, 10))) / day);
      const bucket = overdue <= 0 ? 0 : (limits.findIndex((hi) => overdue <= hi) + 1 || limits.length + 1);
      return { ...r, daysOverdue: Math.max(0, overdue), bucket: buckets[bucket], bucketIndex: bucket };
    });
    return {
      asOf,
      total: round2(aged.reduce((s, r) => s + r.outstanding, 0)),
      buckets: buckets.map((label, i) => ({ label, total: round2(aged.filter((r) => r.bucketIndex === i).reduce((s, r) => s + r.outstanding, 0)) })),
      rows: aged,
    };
  }

  async cashBook(period: Period = 'all') {
    const rows: any[] = await this.db.query(
      `SELECT l.id, to_char(l."entryDate", 'YYYY-MM-DD') AS date, l.reference, l.description, l.source,
              l.debit::float8 AS "cashIn", l.credit::float8 AS "cashOut"
         FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode"
        WHERE a.name = 'Cash & Bank' ORDER BY l."entryDate", l.seq`,
    );
    let balance = 0;
    const all = rows.map((r) => ({ ...r, balance: (balance = round2(balance + r.cashIn - r.cashOut)) }));
    return period === 'all' ? all : all.filter((r) => r.date.slice(0, 7) === period);
  }

  journal(period: Period = 'all') {
    return this.db.query(
      `SELECT l.id, to_char(l."entryDate", 'YYYY-MM-DD') AS date, l.source, l.reference, l.description,
              a.code AS "accountCode", a.name AS account, l.debit::float8 AS debit, l.credit::float8 AS credit
         FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode"
        WHERE $1::text = 'all' OR to_char(l."entryDate", 'YYYY-MM') = $1::text
        ORDER BY l."entryDate" DESC, l.seq DESC`,
      [period],
    );
  }

  /**
   * Where cash came from and where it went, grouped by kind of document
   * (capital, distributor collections, approved spend, bills paid, manufacturer payments ...).
   * Built from the "Cash & Bank" lines of the ledger, so it always adds up to the cash balance.
   */
  async cashFlows() {
    const rows: { label: string; cashIn: number; cashOut: number }[] = await this.db.query(`
      SELECT
        CASE
          WHEN l."refType" = 'COLLECTION'     THEN 'Distributor collections'
          WHEN l."refType" = 'MFR_PAYMENT'    THEN 'Manufacturer payments'
          WHEN l."refType" = 'EXPORT_RECEIPT' THEN 'Export receipts'
          WHEN l."refType" = 'EXPORT_COST'    THEN 'Export costs paid'
          WHEN l."refType" = 'VOUCHER'        THEN 'Journal vouchers'
          WHEN l."refType" = 'FUNDING_REPAY'  THEN 'Loan and advance repayments'
          WHEN l."refType" = 'DIST_RECEIPT'   THEN 'Distributor payments on invoices'
          WHEN l."refType" = 'DIST_ORDER_PAY' THEN 'Distributor payments on orders'
          WHEN l."refType" = 'MFR_REQ_PAY'    THEN 'Manufacturer invoices paid'
          WHEN l."refType" = 'REMITTANCE'     THEN 'International remittances'
          WHEN l."refType" = 'SHIPMENT'       THEN 'Shipments'
          WHEN l."refType" = 'DELIVERY_CLAIM' THEN 'Delivery claims'
          WHEN l."refType" = 'EXPORT_CLAIM'   THEN 'Export claims'
          WHEN l."refType" = 'CREDIT_NOTE'    THEN 'Credit notes'
          WHEN l."refType" = 'MFR_ADV_APPLY'  THEN 'Manufacturer advances applied'
          WHEN l."refType" = 'DIST_INVOICE'   THEN 'Distributor invoices'
          WHEN l."refType" = 'DIST_ORDER_APPLY' THEN 'Order payments set against invoices'
          WHEN l."refType" = 'ORDER'          THEN 'Sales orders'
          WHEN l."refType" = 'BATCH'          THEN 'Production batches'
          WHEN l."refType" = 'EXPORT'         THEN 'Export containers'
          WHEN l."refType" = 'FINANCE' THEN
            CASE f.type
              WHEN 'Capital Injection'  THEN CASE f.direction WHEN 'out' THEN 'Advances paid to partners' ELSE 'Capital and partner loans' END
              WHEN 'Other Receipt'      THEN 'Other receipts'
              WHEN 'Operating Expense'  THEN 'Approved operating expenses'
              ELSE 'Capital asset purchases'
            END
          WHEN l."refType" = 'ACC_SETTLEMENT' THEN
            CASE d.kind WHEN 'Income' THEN 'Other income collected' ELSE 'Bills paid' END
          ELSE l."refType"
        END AS label,
        COALESCE(SUM(l.debit), 0)::float8  AS "cashIn",
        COALESCE(SUM(l.credit), 0)::float8 AS "cashOut"
      FROM ledger_entries l
      JOIN accounts a ON a.code = l."accountCode" AND a.name = 'Cash & Bank'
      LEFT JOIN finance_entries f ON l."refType" = 'FINANCE' AND f.id = l."refId"
      LEFT JOIN accounting_settlements s ON l."refType" = 'ACC_SETTLEMENT' AND s.id = l."refId"
      LEFT JOIN accounting_documents d ON d.id = s."documentId"
      GROUP BY 1
      ORDER BY 1`);
    const inflows = rows.filter((r) => r.cashIn > 0).map((r) => ({ label: r.label, amount: round2(r.cashIn) }));
    const outflows = rows.filter((r) => r.cashOut > 0).map((r) => ({ label: r.label, amount: round2(r.cashOut) }));
    const cashIn = round2(inflows.reduce((n, r) => n + r.amount, 0));
    const cashOut = round2(outflows.reduce((n, r) => n + r.amount, 0));
    return { inflows, outflows, cashIn, cashOut, net: round2(cashIn - cashOut) };
  }

  async periods(): Promise<string[]> {
    const rows: { p: string }[] = await this.db.query(`SELECT DISTINCT to_char("entryDate", 'YYYY-MM') AS p FROM ledger_entries ORDER BY p DESC`);
    return rows.map((r) => r.p);
  }

  // ───────────── stock ─────────────

  async stock() {
    const [products, stock, s] = await Promise.all([
      // kept: goods that went into the warehouse at least once; the others go straight to distributors and never run low there
      this.db.query(`SELECT p.id, p.sku, p.name, p.pack, p."packsPerCarton", p.active,
          (EXISTS (SELECT 1 FROM production_batches b WHERE b."productId" = p.id AND b.status = 'Released')
            OR EXISTS (SELECT 1 FROM production_shipments s WHERE s."productId" = p.id AND s.destination = 'Warehouse' AND s.status = 'Received')) AS kept
        FROM products p ORDER BY p.sku`),
      this.stockSvc.stockByProduct(),
      this.settings.get(),
    ]);
    return products.map((p: any) => {
      const cartons = stock[p.id] ?? 0;
      const packs = cartons * (p.packsPerCarton || s.packsPerCarton);
      return { productId: p.id, sku: p.sku, name: p.name, pack: p.pack, cartons, packs, low: cartons < s.lowStockCartons, kept: p.kept, active: p.active };
    });
  }

  // ───────────── money owed ─────────────

  async receivables() {
    const [orders, docs, shipments, dis] = await Promise.all([
      this.orders.list(), this.accounting.list(), this.exportsSvc.list(), this.distInvoices.list({ id: '', name: 'system', role: 'Admin' }),
    ]);
    const rows = [
      ...dis.filter((i) => i.status === 'Verified' && i.due > 0.01).map((i) => ({
        reference: i.refNo, type: 'Distributor sales', party: i.distributor.name, date: i.date, dueDate: i.dueDate ?? i.date, outstanding: i.due,
      })),
      ...shipments.filter((e) => e.status === 'Shipped' && e.due > 0.01).map((e) => ({
        reference: e.refNo, type: `Export · ${e.currency}`, party: e.buyer,
        date: e.shipDate ?? e.date, dueDate: e.shipDate ?? e.date, outstanding: round2(e.due * Number(e.fxRate)),
      })),
      ...orders.filter((o) => o.status === 'Dispatched' && o.outstanding > 0.01).map((o) => ({
        reference: o.refNo, type: 'Distributor invoice', party: o.distributor.name,
        date: o.dispatchDate ?? o.date, dueDate: o.dueDate, outstanding: o.outstanding,
      })),
      ...docs.filter((d) => d.kind === 'Income' && d.approved && d.due > 0.01).map((d) => ({
        reference: d.refNo, type: 'Other income', party: d.party, date: d.date, dueDate: d.dueDate ?? d.date, outstanding: d.due,
      })),
      ...(await this.receivedNotInvoiced(dis)),
    ].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
    return { total: round2(rows.reduce((s, r) => s + r.outstanding, 0)), rows };
  }

  /**
   * Distributor orders: goods the distributor received and has not paid for, beyond what its verified sales
   * invoices already ask for (those are listed on their own), one row per order, oldest first.
   */
  private async receivedNotInvoiced(dis: { status: string; due: number; distributorId: string }[]) {
    const ids: { id: string; name: string }[] = await this.db.query(
      `SELECT DISTINCT d.id, d.name FROM distributors d JOIN production_orders o ON o."distributorId" = d.id`);
    const out: { reference: string; type: string; party: string; date: string; dueDate: string; outstanding: number }[] = [];
    for (const d of ids) {
      const open = (await this.orderMoney.ordersOf(this.db.manager, d.id))
        .filter((o) => o.receivedContainers > 0 && o.balance > 0.01)
        .sort((a, b) => String(a.receivedDate ?? a.date).localeCompare(String(b.receivedDate ?? b.date)));
      // what the verified sales invoices of this distributor still ask for is already a receivable row
      let covered = round2(dis.filter((i) => i.distributorId === d.id && i.status === 'Verified').reduce((n, i) => n + Math.max(0, i.due), 0));
      for (const o of open) {
        const take = Math.min(covered, o.balance);
        covered = round2(covered - take);
        const left = round2(o.balance - take);
        if (left > 0.01) {
          out.push({
            reference: o.orderRef, type: 'Distributor order', party: d.name, date: o.receivedDate ?? o.date,
            dueDate: o.dueDate ?? o.receivedDate ?? o.date, outstanding: left,
          });
        }
      }
    }
    return out;
  }

  async payables() {
    const [docs, batches, shipments] = await Promise.all([this.accounting.list(), this.batches.list(), this.exportsSvc.list()]);
    const rows = [
      ...shipments.filter((e) => e.status === 'Shipped' && e.costDue > 0.01).map((e) => ({
        reference: e.refNo, type: 'Export costs', party: `Export logistics · ${e.buyer}`,
        dueDate: e.shipDate ?? e.date, outstanding: e.costDue,
      })),
      ...docs.filter((d) => d.kind === 'Expense' && d.approved && d.due > 0.01).map((d) => ({
        reference: d.refNo, type: d.category, party: d.party, dueDate: d.dueDate ?? d.date, outstanding: d.due,
      })),
      ...batches.filter((b) => b.status === 'Released' && b.due > 0.01).map((b) => ({
        reference: b.refNo, type: 'Manufacturer', party: b.manufacturer.name, dueDate: b.date, outstanding: b.due,
      })),
      // production orders: goods received and not yet covered by what was paid on the order
      ...(await this.db.query(`
        SELECT o."refNo" AS reference, m.name AS party, MAX(s."receivedDate")::text AS "dueDate",
               (SUM(s."receivedContainers" * s."bundlesPerContainer" * s."packetsPerBundle" * s.rate)
                - COALESCE((SELECT SUM(c.value) FROM delivery_claims c WHERE c."orderId" = o.id AND c.status = 'Accepted' AND c.resolution = 'Credit'), 0)
                - LEAST(SUM(s."receivedContainers" * s."bundlesPerContainer" * s."packetsPerBundle" * s.rate)
                          - COALESCE((SELECT SUM(c.value) FROM delivery_claims c WHERE c."orderId" = o.id AND c.status = 'Accepted' AND c.resolution = 'Credit'), 0),
                        COALESCE((SELECT SUM(p.amount) FROM mfr_request_payments p JOIN mfr_payment_requests r ON r.id = p."requestId" WHERE r."orderId" = o.id), 0)))::float8 AS outstanding
          FROM production_shipments s JOIN production_orders o ON o.id = s."orderId" JOIN manufacturers m ON m.id = o."manufacturerId"
         WHERE s.status = 'Received' GROUP BY o.id, o."refNo", m.name`) as { reference: string; party: string; dueDate: string; outstanding: number }[])
        .filter((r) => Number(r.outstanding) > 0.01)
        .map((r) => ({ ...r, type: 'Manufacturer', outstanding: round2(Number(r.outstanding)) })),
    ];
    // manufacturer invoices (advance, or balance raised before the goods arrive) that ask for more than the goods
    // received on the order: the difference is owed too, due on the invoice's due date
    const reqs: { reference: string; party: string; dueDate: string; due: number }[] = await this.db.query(`
      SELECT o."refNo" AS reference, m.name AS party, MIN(COALESCE(r."dueDate", r.date))::text AS "dueDate",
             SUM(r.amount - COALESCE((SELECT SUM(p.amount) FROM mfr_request_payments p WHERE p."requestId" = r.id), 0))::float8 AS due
        FROM mfr_payment_requests r JOIN production_orders o ON o.id = r."orderId" JOIN manufacturers m ON m.id = r."manufacturerId"
       WHERE r.status = 'Submitted' GROUP BY o."refNo", m.name`);
    for (const q of reqs) {
      const due = round2(Number(q.due));
      if (due <= 0.01) continue;
      const goods = rows.find((r) => r.reference === q.reference && r.type === 'Manufacturer');
      if (!goods) rows.push({ reference: q.reference, type: 'Manufacturer invoice', party: q.party, dueDate: q.dueDate, outstanding: due });
      else if (due > goods.outstanding + 0.01) goods.outstanding = due;
    }
    rows.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
    return { total: round2(rows.reduce((s, r) => s + r.outstanding, 0)), rows };
  }

  // ───────────── budgets and alerts ─────────────

  async budgets() {
    const [centers, entries, docs] = await Promise.all([
      this.db.query(`SELECT id, name, budget::float8 AS budget, "streamType", "depreciationRate"::float8 AS "depreciationRate" FROM categories WHERE kind = 'COST_CENTER' ORDER BY name`),
      this.finance.list(),
      this.accounting.list(),
    ]);
    return centers.map((c: any) => {
      const spent = round2(
        entries.filter((f) => f.category === c.name && f.needsApproval && f.approved).reduce((s, f) => s + Number(f.amount), 0) +
        docs.filter((d) => d.kind === 'Expense' && d.category === c.name && d.approved).reduce((s, d) => s + Number(d.amount), 0),
      );
      return { ...c, spent, usedPct: Math.round((spent / Math.max(1, c.budget)) * 100) };
    });
  }

  async alerts() {
    const [docs, entries, stock, orders, batches, mos, prs, shs, dis] = await Promise.all([
      this.accounting.list(), this.finance.list(), this.stock(), this.orders.list(), this.batches.list(),
      this.productionOrders.list({ id: '', name: 'system', role: 'Admin' }),
      this.paymentRequests.list({ id: '', name: 'system', role: 'Admin' }),
      this.shipments.list({ id: '', name: 'system', role: 'Admin' }),
      this.distInvoices.list({ id: '', name: 'system', role: 'Admin' }),
    ]);
    const s = await this.settings.get();
    return [
      ...docs.filter((d) => d.needsApproval && !d.approved).map((d) => ({
        kind: 'approval', page: 'accounting', title: `Accounting expense approval · ${d.category}`,
        text: `PKR ${amt(d.amount)} for ${d.party} · ${d.signatures.length}/${d.requiredSignatures} approvals`,
      })),
      ...entries.filter((f) => f.needsApproval && !f.approved).map((f) => ({
        kind: 'approval', page: 'finance', title: `Approval required · ${f.category}`,
        text: `PKR ${amt(f.amount)} for ${f.party} · ${f.signatures.length}/${f.requiredSignatures} approvals`,
      })),
      // manufacturer payment requests: waiting for signatures, or approved and not yet paid
      ...prs.filter((r) => r.status === 'Submitted' && !r.approved).map((r) => ({
        kind: 'approval', page: 'manufacturing', title: `Manufacturer payment request · ${r.refNo}`,
        text: `PKR ${amt(r.amount)} ${r.kind.toLowerCase()} for ${r.manufacturer.name} (${r.order.refNo}) · ${r.signatures.length}/${r.requiredSignatures} approvals`,
      })),
      ...prs.filter((r) => r.approved && r.due > 0).map((r) => ({
        kind: 'payment', page: 'manufacturing', title: `Approved, not paid · ${r.refNo}`,
        text: `PKR ${amt(r.due)} to ${r.manufacturer.name} · ${r.bank.bank} ${r.bank.account}`,
      })),
      ...entries.filter((f) => f.type === 'Capital Injection' && f.chequeStatus === 'Pending').map((f) => ({
        kind: 'cheque', page: 'finance', title: `Cheque awaiting clearance · ${f.party}`,
        text: `PKR ${amt(f.amount)} · cheque ${f.chequeNo} · clears ${f.clearanceDate}`,
      })),
      // a loan or advance that is fully paid back no longer needs a reminder
      ...entries.filter((f) => f.type === 'Capital Injection' && f.cleared && f.expectedReturnDate && returnDue(f.expectedReturnDate) && (!f.liability || f.outstanding > 0)).map((f) => ({
        kind: 'return', page: 'finance', title: f.direction === 'out' ? `Advance due back · ${f.party}` : `Investor return due · ${f.party}`,
        text: f.liability
          ? `PKR ${amt(f.outstanding)} still outstanding of PKR ${amt(f.amount)} · due ${f.expectedReturnDate}`
          : `PKR ${amt(f.amount)} invested ${f.date} · expected back ${f.expectedReturnDate}`,
      })),
      ...stock.filter((p: any) => p.active && p.low && (p.kept || s.salesOrdersEnabled)).map((p: any) => ({
        kind: 'stock', page: 'manufacturing', title: `Low stock · ${p.sku}`,
        text: `${p.cartons} bundles available · replenish below ${s.lowStockCartons}`,
      })),
      ...orders.filter((o) => o.status === 'Draft').map((o) => ({
        kind: 'order', page: 'distribution', title: `Undispatched order · ${o.refNo}`,
        text: `${o.cartons} bundles for ${o.distributor.name}`,
      })),
      // distributor sales invoices: to verify, and overdue
      ...dis.filter((i) => i.status === 'Submitted').map((i) => ({
        kind: 'invoice', page: 'distribution', title: `Sales invoice to verify · ${i.refNo}`,
        text: `${i.distributor.name}: ${i.containers} container${i.containers > 1 ? 's' : ''} sold · PKR ${amt(i.amount)}`,
      })),
      ...dis.filter((i) => i.overdue).map((i) => ({
        kind: 'receivable', page: 'distribution', title: `Overdue · ${i.refNo}`,
        text: `${i.distributor.name} owes PKR ${amt(i.due)} · due ${i.dueDate}`,
      })),
      // shipments on the road, and distributor stock past its sell-by date
      ...shs.filter((s) => s.status === 'In transit').map((s) => ({
        kind: 'delivery', page: 'distribution', title: `Shipment to receive · ${s.refNo}`,
        text: `${s.containers} container${s.containers > 1 ? 's' : ''} of ${s.product.sku} for ${s.destination === 'Warehouse' ? 'the warehouse' : s.distributor?.name} · sent ${s.shipDate}`,
      })),
      ...shs.filter((s) => s.overdue).map((s) => ({
        kind: 'sellout', page: 'distribution', title: `Sell-out date passed · ${s.refNo}`,
        text: `${s.distributor?.name}: ${s.onHandContainers} container${s.onHandContainers > 1 ? 's' : ''} of ${s.product.sku} were due to be sold by ${s.sellBy}`,
      })),
      // production orders: waiting for the manufacturer, refused by it, or late
      ...mos.filter((o) => o.status === 'Sent').map((o) => ({
        kind: 'production', page: 'manufacturing', title: `Waiting for ${o.manufacturer.name} · ${o.refNo}`,
        text: `${o.containers} container${o.containers > 1 ? 's' : ''} of ${o.product.sku} · not accepted yet`,
      })),
      ...mos.filter((o) => o.status === 'Rejected').map((o) => ({
        kind: 'production', page: 'manufacturing', title: `Order rejected · ${o.refNo}`,
        text: `${o.manufacturer.name}: ${o.reason ?? 'no reason given'}`,
      })),
      ...mos.filter((o) => o.overdue).map((o) => ({
        kind: 'production', page: 'manufacturing', title: `Production late · ${o.refNo}`,
        text: `Due ${o.dueDate} · ${o.stage ?? 'no progress reported'}`,
      })),
      ...batches.filter((b) => b.status === 'Planned').map((b) => ({
        kind: 'batch', page: 'manufacturing', title: `Batch awaiting release · ${b.refNo}`,
        text: `${b.targetCartons} target bundles · ${b.qc} QC`,
      })),
      ...(await this.intlAlerts()),
    ];
  }

  /** international distributors: claims, market approvals and payment advices to decide, export invoices overdue */
  private async intlAlerts() {
    const q = (sql: string) => this.db.query(sql) as Promise<any[]>;
    const [claims, approvals, advices, overdue] = await Promise.all([
      q(`SELECT c."refNo", c.kind, c.quantity, x."refNo" AS ship, COALESCE(d.name, x.buyer) AS who FROM export_claims c JOIN export_shipments x ON x.id = c."shipmentId"
           LEFT JOIN distributors d ON d.id = c."distributorId" WHERE c.status = 'Submitted' ORDER BY c.date`),
      q(`SELECT a.country, p.sku FROM product_market_approvals a JOIN products p ON p.id = a."productId" WHERE a.status = 'Pending' ORDER BY a."createdAt"`),
      q(`SELECT a."refNo", a.currency, a.amount::float8 AS amount, d.name FROM remittance_advices a JOIN distributors d ON d.id = a."distributorId" WHERE a.status = 'Submitted' ORDER BY a.date`),
      q(`SELECT x."refNo", x."dueDate"::text AS due, d.name FROM export_shipments x JOIN distributors d ON d.id = x."distributorId"
           WHERE x.status = 'Shipped' AND x."dueDate" < CURRENT_DATE ORDER BY x."dueDate"`),
    ]);
    const open = new Set((await this.exportsSvc.list()).filter((x) => x.overdue).map((x) => x.refNo));
    return [
      ...claims.map((c) => ({ kind: 'claim', page: 'exports', title: `Claim to decide · ${c.refNo}`, text: `${c.who}: ${c.kind.toLowerCase()}, ${c.quantity} bundle(s) of ${c.ship}` })),
      ...approvals.map((a) => ({ kind: 'approval', page: 'exports', title: `Market approval to review · ${a.sku}`, text: `${a.sku} for ${a.country}` })),
      ...advices.map((a) => ({ kind: 'payment', page: 'exports', title: `Payment advice · ${a.refNo}`, text: `${a.name} says it paid ${a.currency} ${a.amount}` })),
      ...overdue.filter((x) => open.has(x.refNo)).map((x) => ({ kind: 'receivable', page: 'exports', title: `Export invoice overdue · ${x.refNo}`, text: `${x.name} · due ${x.due}` })),
    ];
  }

  // ───────────── the business chain ─────────────

  /**
   * One figure set per link of Investor -> Company -> Manufacturer -> Distributor -> Customer:
   * money invested, cash held, what is on order and owed to manufacturers, stock held by distributors,
   * and the sales they invoiced and paid.
   */
  async chain() {
    const sys = { id: '', name: 'system', role: 'Admin' as const };
    const [cash, advance, payable, distStock, capital, mos, lots, dis] = await Promise.all([
      this.accountNet('Cash & Bank'), this.accountNet('Advance to Manufacturer'), this.accountNet('Manufacturer Payable'),
      this.accountNet('Inventory at Distributor'),
      this.db.query(`SELECT COALESCE(SUM(amount), 0)::float8 AS total, COUNT(DISTINCT party)::int AS investors
                       FROM finance_entries WHERE type = 'Capital Injection' AND direction = 'in' AND "chequeStatus" IN ('', 'Cleared')`),
      this.productionOrders.list(sys), this.shipments.list(sys), this.distInvoices.list(sys),
    ]);
    const open = mos.filter((o) => o.status === 'Accepted' && o.receivedContainers < o.containers);
    const verified = dis.filter((i) => i.status === 'Verified');
    const held = lots.filter((s) => s.status === 'Received' && s.destination === 'Distributor');
    return {
      investors: { capital: round2(capital[0].total), investors: Number(capital[0].investors) },
      company: { cash: round2(cash) },
      manufacturers: {
        openOrders: open.length,
        containersOnOrder: open.reduce((n, o) => n + o.containers - o.receivedContainers, 0),
        valueOnOrder: round2(open.reduce((n, o) => n + (o.value * (o.containers - o.receivedContainers)) / o.containers, 0)),
        waiting: mos.filter((o) => o.status === 'Sent').length,
        inTransit: lots.filter((s) => s.status === 'In transit').reduce((n, s) => n + s.containers, 0),
        advances: round2(advance),
        owed: round2(-payable),
      },
      distributors: {
        containersHeld: held.reduce((n, s) => n + s.onHandContainers, 0),
        stockValue: round2(distStock),
        overdueLots: held.filter((s) => s.overdue).length,
        toVerify: dis.filter((i) => i.status === 'Submitted').length,
      },
      customers: {
        containersSold: verified.reduce((n, i) => n + i.containers, 0),
        invoiced: round2(verified.reduce((n, i) => n + Number(i.amount), 0)),
        collected: round2(verified.reduce((n, i) => n + i.paid, 0)),
        receivable: round2(verified.reduce((n, i) => n + i.due, 0)),
        margin: round2(verified.reduce((n, i) => n + i.margin, 0)),
      },
    };
  }

  // ───────────── the business in one line ─────────────

  /**
   * Gross and net profit as the business counts them (client, 2026-12-21): what distributors are charged for the goods
   * they received, less what the manufacturers are owed for those same goods, less the booked expenses.
   *
   * The ledger books a distributor sale only when the distributor reports it sold (consignment), so its own profit
   * stays 0 long after an order was delivered and paid. Here those sales are taken out of the ledger figure and the
   * delivered orders put in their place, so the same goods are never counted twice; exports, other income and the
   * earlier warehouse sales stay as the ledger has them.
   */
  async trade() {
    const q = (sql: string) => this.db.query(sql) as Promise<any[]>;
    const [ids, [goods], [credit], [open], [booked], [moved], ledger] = await Promise.all([
      q(`SELECT DISTINCT "distributorId" AS id FROM production_orders WHERE "distributorId" IS NOT NULL AND status NOT IN ('Draft', 'Rejected')`),
      q(`SELECT COALESCE(SUM("receivedContainers" * "bundlesPerContainer" * "packetsPerBundle" * rate), 0)::float8 AS v
           FROM production_shipments WHERE status = 'Received' AND destination = 'Distributor'`),
      // goods the manufacturer credited: neither the distributor nor Zen Foods pays for them
      q(`SELECT COALESCE(SUM(value), 0)::float8 AS v FROM delivery_claims WHERE status = 'Accepted' AND resolution = 'Credit'`),
      // accepted orders: the containers still to arrive, at both prices
      q(`SELECT COALESCE(SUM(x.n * (x.sale - x.rate)), 0)::float8 AS profit FROM (
           SELECT GREATEST(0, COALESCE(o."readyContainers", o.containers)
                    - COALESCE((SELECT SUM(COALESCE(s."receivedContainers", 0)) FROM production_shipments s WHERE s."orderId" = o.id AND s.status = 'Received'), 0))
                    * o."bundlesPerContainer" * o."packetsPerBundle" AS n, o.rate, COALESCE(o."distRate", r.rate, p.rate) AS sale
             FROM production_orders o JOIN products p ON p.id = o."productId"
             LEFT JOIN distributor_rates r ON r."distributorId" = o."distributorId" AND r."productId" = o."productId"
            WHERE o.status = 'Accepted' AND o."distributorId" IS NOT NULL) x`),
      q(`SELECT COALESCE(SUM(l.credit - l.debit), 0)::float8 AS v FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode"
           WHERE l."refType" = 'DIST_INVOICE' AND a.type IN ('Revenue', 'COGS')`),
      q(`SELECT COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l."refType" IN ('DIST_ORDER_PAY', 'DIST_RECEIPT', 'COLLECTION', 'REMITTANCE')), 0)::float8 AS "in",
                COALESCE(SUM(l.credit - l.debit) FILTER (WHERE l."refType" IN ('MFR_REQ_PAY', 'MFR_PAYMENT')), 0)::float8 AS "out"
           FROM ledger_entries l JOIN accounts a ON a.code = l."accountCode" WHERE a.name = 'Cash & Bank'`),
      this.incomeStatement('all'),
    ]);
    const orders = (await Promise.all(ids.map((d) => this.orderMoney.ordersOf(this.db.manager, d.id)))).flat();
    const distributorAmount = round2(orders.reduce((n, o) => n + o.receivedValue, 0));
    const manufacturerAmount = round2(Number(goods.v) - Number(credit.v));
    const margin = round2(distributorAmount - manufacturerAmount);
    const otherProfit = round2(ledger.grossProfit - Number(booked.v));
    const grossProfit = round2(margin + otherProfit);
    return {
      /** goods delivered to distributors: at their price, and at the manufacturers' price */
      distributorAmount, manufacturerAmount, margin,
      /** exports, other income and the earlier warehouse sales, from the ledger */
      otherProfit,
      grossProfit, expenses: ledger.operatingExpenses, netProfit: round2(grossProfit - ledger.operatingExpenses),
      /** margin still to come on accepted orders whose goods have not arrived */
      expectedProfit: round2(Number(open.profit)),
      /** cash: collected from distributors, paid to manufacturers */
      receivedFromDistributors: round2(Number(moved.in)), paidToManufacturers: round2(Number(moved.out)),
    };
  }

  // ───────────── dashboard ─────────────

  async dashboard() {
    const [cash, ar, ap, trade, stock, alerts, s, capital, owed, position] = await Promise.all([
      this.accountNet('Cash & Bank'),
      this.accountNet('Accounts Receivable'),
      this.accountNet('Accounts Payable'),
      this.trade(),
      this.stock(),
      this.alerts(),
      this.settings.get(),
      this.db.query(`SELECT COALESCE(SUM(amount), 0)::float8 AS total FROM finance_entries WHERE type = 'Capital Injection' AND direction = 'in' AND "chequeStatus" IN ('', 'Cleared')`),
      this.receivables(),
      this.paymentRequests.position({ id: '', name: 'system', role: 'Admin' }),
    ]);
    const open = position.rows.filter((r) => r.toPay > 0.01);
    return {
      cash,
      stockCartons: stock.reduce((n: number, p: any) => n + p.cartons, 0),
      stockPacks: stock.reduce((n: number, p: any) => n + p.packs, 0),
      netProfit: trade.netProfit,
      trade,
      openReceivables: ar,
      /** everything customers owe: the ledger's receivables plus goods received on orders and not yet paid */
      owedToUs: owed.total,
      /** accepted orders with money still to pay to the manufacturer (the latest ones), and the totals of all of them */
      manufacturers: { rows: open.slice(0, 8), open: open.length, totals: position.totals },
      payables: round2(-ap),
      capitalRaised: round2(capital[0].total),
      capitalTarget: s.capitalTarget,
      pendingApprovals: alerts.filter((a) => a.kind === 'approval').length,
      alerts,
      // the latest distributor orders and where each stands with its manufacturer
      latestOrders: await this.latestOrders(),
    };
  }

  /**
   * The latest distributor orders and where each stands with its manufacturer: the requests distributors placed, and the
   * orders Zen Foods sent to a manufacturer for a distributor without a request.
   */
  private async latestOrders() {
    const [requests, direct] = await Promise.all([
      this.db.manager.find(PortalRequest, {
        relations: ['distributor', 'product', 'productionOrder', 'productionOrder.manufacturer'], order: { createdAt: 'DESC' }, take: 8,
      }),
      this.db.manager.createQueryBuilder(ProductionOrder, 'o')
        .innerJoinAndSelect('o.distributor', 'd').innerJoinAndSelect('o.product', 'p').innerJoinAndSelect('o.manufacturer', 'm')
        .where(`o.status <> 'Draft'`)
        .andWhere((q) => `NOT EXISTS ${q.subQuery().select('1').from(PortalRequest, 'r').where('r."productionOrderId" = o.id').getQuery()}`)
        .orderBy('o.createdAt', 'DESC').take(8).getMany(),
    ]);
    const rows = [
      ...requests.map((r) => ({
        id: r.id, refNo: r.refNo, date: r.date, createdAt: r.createdAt, updatedAt: r.updatedAt, distributor: r.distributor.name,
        sku: r.product.sku, name: r.product.name, cartons: r.cartons, status: r.status as string, reviewNote: r.reviewNote, mo: r.productionOrder ?? null,
      })),
      ...direct.map((o) => ({
        id: o.id, refNo: o.groupRef ?? o.refNo, date: o.date, createdAt: o.createdAt, updatedAt: o.updatedAt, distributor: o.distributor!.name,
        sku: o.product.sku, name: o.product.name, cartons: o.containers * o.bundlesPerContainer, status: o.status as string, reviewNote: null, mo: o,
      })),
    ].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime()).slice(0, 8);
    const moIds = rows.map((r) => r.mo?.id).filter((x): x is string => !!x);
    const moved = await movementOf(this.db.manager, moIds);
    // both sides of the money on each: the distributor's price, the manufacturer's price and its invoices
    const money: { id: string; sale: number; cost: number; invoiced: number; paid: number }[] = moIds.length ? await this.db.query(
      `SELECT o.id, (x.n * COALESCE(o."distRate", d.rate, p.rate))::float8 AS sale, (x.n * o.rate)::float8 AS cost,
              COALESCE((SELECT SUM(r.amount) FROM mfr_payment_requests r WHERE r."orderId" = o.id AND r.status = 'Submitted'), 0)::float8 AS invoiced,
              COALESCE((SELECT SUM(y.amount) FROM mfr_request_payments y JOIN mfr_payment_requests r ON r.id = y."requestId" WHERE r."orderId" = o.id), 0)::float8 AS paid
         FROM production_orders o JOIN products p ON p.id = o."productId"
         LEFT JOIN distributor_rates d ON d."distributorId" = o."distributorId" AND d."productId" = o."productId"
         CROSS JOIN LATERAL (SELECT COALESCE(o."readyContainers", o.containers) * o."bundlesPerContainer" * o."packetsPerBundle" AS n) x
        WHERE o.id = ANY($1) AND o.status NOT IN ('Rejected', 'Cancelled')`, [moIds]) : [];
    const moneyOf = new Map(money.map((m) => [m.id, { sale: round2(m.sale), cost: round2(m.cost), invoiced: round2(m.invoiced), paid: round2(m.paid) }]));
    return rows.map(({ mo, ...r }) => ({
      ...r,
      productionOrder: mo ? {
        refNo: mo.refNo, status: mo.status, stage: mo.stage, readyDate: mo.readyDate, manufacturer: mo.manufacturer.name, containers: mo.containers,
        shipped: moved[mo.id]?.shipped ?? 0, received: moved[mo.id]?.received ?? 0, money: moneyOf.get(mo.id) ?? null,
      } : null,
    }));
  }
}
