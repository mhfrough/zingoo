import { fmtAmount2, fmtDate, fmtMoney, fmtNumber } from '../../shared/format';
import { Voucher, issuerLines } from '../../shared/print';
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
    title: received ? 'Invoice' : 'Pro-forma invoice', ref: o.orderRef, facts: [],
    table: {
      head: ['Products', 'Ordered', 'Received', 'Amount (PKR)'],
      rows: [[o.products.join(', '), boxes(o.containers), boxes(o.receivedContainers), fmtAmount2(received ? o.receivedValue : o.orderedValue)]],
    },
    note: received
      ? `Goods received${o.receivedDate ? ` on ${fmtDate(o.receivedDate)}` : ''}, at the agreed distributor price. Payment is due ${o.creditDays ? `${o.creditDays} days after receipt` : 'on receipt'}.`
      : `Pro-forma for the goods ordered, at the agreed distributor price. The invoice follows when the goods are received; payment is then due ${o.creditDays ? `within ${o.creditDays} days` : 'on receipt'}.`,
    signatures: ['Issued by (Zen Foods)', 'Received by (distributor)'],
    invoice: {
      from: { name: company, lines: issuerLines() },
      to: { name: to.name, lines: to.region ? [to.region] : [] },
      meta: [
        ['Date Issue', o.receivedDate ? fmtDate(o.receivedDate) : fmtDate(o.date)],
        ['Due Date', o.dueDate ? fmtDate(o.dueDate) : received ? 'On receipt' : 'After receipt'],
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
