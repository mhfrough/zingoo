import { Tone, fmtAmount2, fmtDate, fmtMoney, fmtNumber } from '../../shared/format';
import { Voucher, issuerLines, issuerName, printVoucher } from '../../shared/print';
import { errorText } from '../../shared/errors';
import { ToastService } from '../../ui';
import { PortalApi } from './portal.api';
import { invoiceStamp } from '../factory/vouchers';
import { OrderLedgerEntry, OrderMoney } from './portal.models';

const boxes = (n: number) => `${fmtNumber(n)} container${n === 1 ? '' : 's'}`;

/**
 * Zen Foods' invoice to a distributor for one order. Once goods arrived: the goods received at the distributor's
 * price, less accepted damage credits, what was paid (advance and later payments) and the balance due. Before that:
 * a pro-forma for the goods ordered, so the advance can be asked for. Used by the distributor portal and by
 * Distribution > Invoices to distributors.
 */
export function distributorOrderInvoice(o: OrderMoney, entries: OrderLedgerEntry[], to: { name: string; region?: string | null }, company: string): Voucher {
  const pays = entries.filter((x) => x.status === 'Active' && x.amount > 0);
  const received = o.receivedContainers > 0;
  const credit = received ? Math.max(0, Math.round((o.receivedValue - o.amount) * 100) / 100) : 0;
  const total = received ? o.amount : o.orderedValue;
  const balance = Math.max(0, Math.round((total - o.paid) * 100) / 100);
  return {
    title: o.invoiceRef ? 'Invoice' : received ? 'Invoice (not issued yet)' : 'Pro-forma invoice', ref: o.invoiceRef ?? o.orderRef, facts: [],
    table: {
      head: ['Products', 'Ordered', 'Received', 'Amount (PKR)'],
      rows: [[o.products.join(', '), boxes(o.containers), boxes(o.receivedContainers), fmtAmount2(received ? o.receivedValue : o.orderedValue)]],
    },
    note: received
      ? `Goods received${o.receivedDate ? ` on ${fmtDate(o.receivedDate)}` : ''}, at the agreed distributor price. Payment is due ${o.creditDays ? `${o.creditDays} days after the invoice date` : 'on receipt'}.`
      : `Pro-forma for the goods ordered, at the agreed distributor price. The invoice follows when the goods are received; payment is then due ${o.creditDays ? `within ${o.creditDays} days` : 'on receipt'}.`,
    signatures: ['Issued by (Zen Foods)', 'Received by (distributor)'],
    invoice: {
      from: { name: company || issuerName() || 'Zen Foods', lines: issuerLines() },
      to: { name: to.name, lines: to.region ? [to.region] : [] },
      meta: [
        ['Date Issue', o.invoiceDate ? fmtDate(o.invoiceDate) : o.receivedDate ? fmtDate(o.receivedDate) : fmtDate(o.date)],
        ['Due Date', o.dueDate ? fmtDate(o.dueDate) : received ? 'On receipt' : 'After the invoice'],
        ['Payment terms', o.creditDays ? `${o.creditDays} days after the invoice` : 'On receipt'],
        ['Order date', fmtDate(o.date)], ['Order', o.orderRef],
      ],
      totals: [
        { label: received ? 'Goods received' : 'Goods ordered', value: fmtMoney(received ? o.receivedValue : o.orderedValue) },
        ...(credit > 0.009 ? [{ label: 'Less damage credit', value: '− ' + fmtMoney(credit) }] : []),
        { label: 'Invoice total', value: fmtMoney(total), strong: true },
      ],
      paid: fmtMoney(o.paid),
      balance: fmtMoney(balance),
      status: invoiceStamp(total, o.paid, o.dueDate, true),
      payments: { head: ['Payment', 'Date', 'Kind', 'Method', 'Amount (PKR)'], rows: pays.map((x) => [x.refNo, fmtDate(x.date), x.kind, x.method, fmtAmount2(x.amount)]) },
    },
  };
}

/** "Day 12 of 30 · 18 left", "Overdue 4 days", "Paid" (null before goods arrive) */
export function daysText(o: OrderMoney): string | null {
  if (o.receivedContainers <= 0 || o.daysSince === null) return null;
  if (o.balance <= 0.01) return 'Paid';
  if (o.daysLeft !== null && o.daysLeft < 0) return `Overdue ${plural(-o.daysLeft, 'day')}`;
  const left = o.daysLeft === null ? '' : ` · ${o.daysLeft} left`;
  return `Day ${o.daysSince} of ${o.creditDays}${left}${o.invoiceRef ? '' : ' (from receipt)'}`;
}

/** where Zen Foods' invoice on an order stands, for a table column */
export function invoiceState(o: OrderMoney): { label: string; tone: Tone; sub: string | null } {
  if (o.state === 'Cancelled') return { label: 'Cancelled', tone: 'neutral', sub: null };
  if (o.receivedContainers <= 0) return { label: 'Pro-forma', tone: 'neutral', sub: 'Invoice once goods arrive' };
  if (!o.invoiceRef) return { label: o.invoiceAsked ? 'Invoice asked' : 'To invoice', tone: 'warning', sub: daysText(o) };
  const paid = o.balance <= 0.01;
  return { label: o.invoiceRef, tone: paid ? 'success' : o.overdue ? 'danger' : 'info', sub: subParts(o.invoiceDate ? fmtDate(o.invoiceDate) : null, daysText(o)) };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const subParts = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ') || null;

/** read the order's payments and open its invoice (pro-forma before the goods arrive) in the print / PDF preview */
export function openDistOrderInvoice(api: PortalApi, toast: ToastService, o: OrderMoney, to: { name: string; region?: string | null }, company: string) {
  api.orderLedger(o.orderRef, o.distributorId).subscribe({
    next: ({ entries }) => printVoucher(distributorOrderInvoice(o, entries, to, company)),
    error: (err) => toast.error(errorText(err)),
  });
}
