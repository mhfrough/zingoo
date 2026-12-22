import { Tone, fmtDate, fmtNumber } from '../../shared/format';
import { showPrintPage } from '../../shared/print';
import { InvoiceRow, distributorInvoiceHtml } from './distributor-invoice-page';
import { OrderLine, OrderMoney } from './portal.models';

/**
 * Opens the company's invoice to a distributor for one order in the print / PDF preview, in the client's own invoice
 * format (their Excel invoice MF/2605, 2026-12-22). Once goods arrived: the containers received at the distributor's
 * price, less accepted damage credits. Before that: a pro-forma for the goods ordered. Used by the distributor
 * portal and by Distribution > Invoices to distributors.
 */
export function openDistOrderInvoice(o: OrderMoney, to: { name: string; region?: string | null }) {
  const received = o.receivedContainers > 0;
  const rows: InvoiceRow[] = [];
  for (const l of o.lines) {
    const qty = received ? l.receivedContainers : l.containers;
    if (qty <= 0) continue;
    const amount = received ? l.receivedGross : l.orderedValue;
    rows.push({ detail: productDetail(l), qty, rate: amount / qty, amount });
    if (received && l.credit > 0.009) rows.push({ detail: ['Less: damaged goods', l.name], qty: null, rate: null, amount: -l.credit });
  }
  const title = o.invoiceRef ? 'Original invoice' : received ? 'Draft invoice (not issued)' : 'Pro-forma invoice';
  const ref = o.invoiceRef ?? o.orderRef;
  const place = to.region?.trim() ?? '';
  showPrintPage(title, ref, distributorInvoiceHtml({
    title, ref, date: o.invoiceDate ?? o.receivedDate ?? o.date, client: to.name, address: place, rows,
    total: received ? o.amount : o.orderedValue,
    note: place ? `Goods ${received ? 'Delivered' : 'to be Delivered'} to ${place}` : '',
  }));
}

/** "MASALA MASTI" over "(RS.10/-) (SMALL)"; a name or size that already says the price ("Rs 10 pack") does not repeat it */
function productDetail(p: OrderLine): string[] {
  const saysPrice = (t: string) => /\brs\.?\s*\d/i.test(t);
  const price = p.pack > 0 && !saysPrice(p.name) ? `(Rs.${fmtNumber(p.pack)}/-)` : '';
  const size = p.packetSize && !saysPrice(p.packetSize) ? `(${p.packetSize})` : '';
  return [p.name, [price, size].filter(Boolean).join(' ')].filter(Boolean);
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
