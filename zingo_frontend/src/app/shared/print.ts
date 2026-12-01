/**
 * Printable vouchers (production order, payment request, sales invoice, income invoice, bill).
 * The voucher is written into a hidden frame and the browser's print dialog opens on it, so nothing pops up
 * and the user can print it or save it as a PDF. Plain HTML with its own small style sheet, light colours only.
 */

import { isRich, richToPlain } from '../ui/rich-text';

/** one printed document */
export interface Voucher {
  /** "Sales invoice", "Production order" ... */
  title: string;
  /** the reference, e.g. DI-001 */
  ref: string;
  /** the issuing company (Settings company name) */
  company?: string;
  /** label / value pairs printed as a two-column table */
  facts: [string, string][];
  /** optional item table */
  table?: { head: string[]; rows: string[][]; foot?: string[] };
  /** a closing line in small type */
  note?: string;
  /** signature boxes at the foot: who signs (e.g. "Dispatched by", "Driver", "Received by") */
  signatures?: string[];
  /** set for an invoice or bill: printed as a proper invoice (parties, totals box, balance due, payments, stamp) */
  invoice?: InvoiceParts;
}

/** the parts of an invoice page */
export interface InvoiceParts {
  /** who issues the invoice, and who it is addressed to */
  from: { name: string; lines?: string[] };
  to: { name: string; lines?: string[] };
  /** short facts in the header band: invoice date, due date, order, their number ... */
  meta: [string, string][];
  /** amounts under the items: subtotal, deductions, tax ...; `strong` marks the invoice total */
  totals: { label: string; value: string; strong?: boolean }[];
  /** paid so far and the balance due, shown in the highlighted box */
  paid: string;
  balance: string;
  /** PAID, PART PAID, UNPAID, OVERDUE, DRAFT, REJECTED ... printed as a stamp */
  status: string;
  /** earlier payments */
  payments?: { head: string[]; rows: string[][] };
  /** where to pay (bank lines) */
  payTo?: string[];
}

/** who issues the documents (the signed-in party, else the platform), set by PlatformStore */
let brand: { company: string; logo: string | null; footer: string } = { company: 'Zingoo', logo: null, footer: '' };
export function setVoucherBrand(b: { company: string; logo: string | null; footer: string }) {
  brand = b;
}

/** escapes text for the page; a note written in the rich-text editor prints as its plain text */
const esc = (s: unknown) =>
  (isRich(String(s ?? '')) ? richToPlain(String(s)).replace(/\s*\n\s*/g, ' · ') : String(s ?? ''))
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** an invoice or bill as a complete A4 page */
function invoiceHtml(v: Voucher, inv: InvoiceParts): string {
  const party = (label: string, p: { name: string; lines?: string[] }) =>
    `<div class="party"><span>${esc(label)}</span><strong>${esc(p.name)}</strong>${(p.lines ?? []).filter(Boolean).map((l) => `<div>${esc(l)}</div>`).join('')}</div>`;
  const tone = /^PAID/.test(inv.status) ? 'ok' : /OVERDUE|REJECT/.test(inv.status) ? 'bad' : /PART/.test(inv.status) ? 'part' : 'open';
  const rows = (t: { head: string[]; rows: string[][] }, cls = 'items') =>
    `<table class="${cls}"><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const cols = Math.min(4, Math.max(1, inv.meta.length));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.title)} ${esc(v.ref)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font: 12.5px/1.5 Inter, system-ui, -apple-system, 'Segoe UI', sans-serif; color: #141f33; max-width: 760px; margin: 0 auto; font-variant-numeric: tabular-nums; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 14px; border-bottom: 3px solid #c9480c; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand img { inline-size: 48px; block-size: 48px; object-fit: contain; }
  .brand strong { font-size: 17px; }
  .title { text-align: right; }
  .title h1 { margin: 0; font-size: 26px; letter-spacing: .06em; text-transform: uppercase; color: #c9480c; }
  .title .ref { font-size: 14px; font-weight: 700; }
  .stamp { display: inline-block; margin-top: 6px; padding: 3px 10px; border: 2px solid; border-radius: 4px; font-size: 11px; font-weight: 800; letter-spacing: .12em; }
  .stamp.ok { color: #0c6554; } .stamp.part { color: #854e00; } .stamp.bad { color: #9c2639; } .stamp.open { color: #35415a; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 18px 0 12px; }
  .party { padding: 10px 12px; border: 1px solid #d5dbe6; border-radius: 6px; }
  .party span, .payto span { display: block; font-size: 10.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #5f6c82; }
  .party strong { display: block; font-size: 14px; margin: 2px 0; }
  .party div { color: #4a566b; }
  .meta { display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: 1px; margin-bottom: 16px; background: #d5dbe6; border: 1px solid #d5dbe6; border-radius: 6px; overflow: hidden; }
  .meta div { padding: 7px 10px; background: #f7f8fb; }
  .meta span { display: block; font-size: 10.5px; color: #5f6c82; }
  .meta b { font-size: 12.5px; }
  .items { width: 100%; border-collapse: collapse; }
  .items th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; color: #fff; background: #19294a; padding: 7px 8px; }
  .items td { padding: 7px 8px; border-bottom: 1px solid #e5e9f0; }
  .items tbody tr:nth-child(even) td { background: #f7f8fb; }
  .items td:not(:first-child), .items th:not(:first-child) { text-align: right; white-space: nowrap; }
  .items.small th { background: #f0f3f8; color: #4a566b; }
  .sum { display: grid; grid-template-columns: 1fr 300px; gap: 24px; margin-top: 14px; align-items: start; }
  .totals { border: 1px solid #d5dbe6; border-radius: 6px; overflow: hidden; }
  .totals div { display: flex; justify-content: space-between; gap: 12px; padding: 6px 12px; border-bottom: 1px solid #e5e9f0; }
  .totals div.strong { font-weight: 700; font-size: 13.5px; }
  .totals div.paid { color: #0c6554; }
  .totals div.due { background: #c9480c; color: #fff; font-weight: 800; font-size: 15px; border-bottom: 0; }
  .payto { padding: 10px 12px; border: 1px dashed #bcc5d3; border-radius: 6px; }
  .payto span { margin-bottom: 4px; }
  h3 { margin: 20px 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #5f6c82; }
  .note { color: #4a566b; font-size: 11.5px; margin-top: 16px; }
  .signs { display: flex; gap: 24px; margin-top: 44px; }
  .signs div { flex: 1; border-top: 1px solid #141f33; padding-top: 6px; font-size: 11px; color: #5f6c82; }
  .signs b { display: block; color: #141f33; font-size: 12px; }
  footer { margin-top: 28px; padding-top: 6px; border-top: 1px solid #e5e9f0; color: #5f6c82; font-size: 10px; text-align: center; }
</style></head><body>
<div class="top">
  <div class="brand">${brand.logo && (!v.company || v.company === brand.company) ? `<img src="${esc(brand.logo)}" alt="">` : ''}<strong>${esc(v.company ?? brand.company)}</strong></div>
  <div class="title"><h1>${esc(v.title)}</h1><div class="ref">No. ${esc(v.ref)}</div><span class="stamp ${tone}">${esc(inv.status)}</span></div>
</div>
<div class="parties">${party('From', inv.from)}${party('Bill to', inv.to)}</div>
<div class="meta">${inv.meta.map(([k, val]) => `<div><span>${esc(k)}</span><b>${esc(val)}</b></div>`).join('')}</div>
${v.table ? rows(v.table) : ''}
<div class="sum">
  <div>${inv.payTo?.length ? `<div class="payto"><span>Pay to</span>${inv.payTo.map((l) => `<div>${esc(l)}</div>`).join('')}</div>` : ''}</div>
  <div class="totals">
    ${inv.totals.map((t) => `<div class="${t.strong ? 'strong' : ''}"><span>${esc(t.label)}</span><span>${esc(t.value)}</span></div>`).join('')}
    <div class="paid"><span>Paid</span><span>${esc(inv.paid)}</span></div>
    <div class="due"><span>Balance due</span><span>${esc(inv.balance)}</span></div>
  </div>
</div>
${inv.payments?.rows.length ? `<h3>Payments received</h3>${rows(inv.payments, 'items small')}` : ''}
${v.note ? `<p class="note">${esc(v.note)}</p>` : ''}
${v.signatures?.length ? `<div class="signs">${v.signatures.map((s) => `<div><b>${esc(s)}</b>Name, signature and date</div>`).join('')}</div>` : ''}
${brand.footer ? `<footer>${esc(brand.footer)}</footer>` : ''}
</body></html>`;
}

/** the voucher as a complete HTML page */
export function voucherHtml(v: Voucher): string {
  if (v.invoice) return invoiceHtml(v, v.invoice);
  const table = v.table
    ? `<table class="items"><thead><tr>${v.table.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${v.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
${v.table.foot ? `<tfoot><tr>${v.table.foot.map((c) => `<td>${esc(c)}</td>`).join('')}</tr></tfoot>` : ''}</table>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.title)} ${esc(v.ref)}</title>
<style>
  @page { margin: 16mm; }
  body { font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #0c1727; max-width: 720px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #0c1727; padding-bottom: 8px; margin-bottom: 16px; }
  header strong { font-size: 15px; display: inline-flex; align-items: center; gap: 8px; }
  header img { inline-size: 36px; block-size: 36px; object-fit: contain; }
  footer { margin-top: 32px; padding-top: 6px; border-top: 1px solid #dde3ec; color: #556070; font-size: 10px; text-align: center; }
  h1 { font-size: 20px; margin: 0; }
  .facts { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
  .facts td { padding: 5px 0; border-bottom: 1px solid #dde3ec; vertical-align: top; }
  .facts td:first-child { color: #556070; width: 38%; }
  .items { width: 100%; border-collapse: collapse; }
  .items th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #556070; border-bottom: 1px solid #0c1727; padding: 6px 4px; }
  .items td { padding: 6px 4px; border-bottom: 1px solid #dde3ec; font-variant-numeric: tabular-nums; }
  .items td:not(:first-child), .items th:not(:first-child) { text-align: right; }
  .items tfoot td { font-weight: 600; border-top: 1px solid #0c1727; border-bottom: 0; }
  .note { color: #556070; font-size: 11px; margin-top: 24px; }
  .signs { display: flex; gap: 24px; margin-top: 48px; }
  .signs div { flex: 1; border-top: 1px solid #0c1727; padding-top: 6px; font-size: 11px; color: #556070; }
  .signs b { display: block; color: #0c1727; font-size: 12px; }
</style></head><body>
<header><strong>${brand.logo ? `<img src="${esc(brand.logo)}" alt="">` : ''}${esc(v.company ?? brand.company)}</strong><h1>${esc(v.title)} · ${esc(v.ref)}</h1></header>
<table class="facts">${v.facts.map(([k, val]) => `<tr><td>${esc(k)}</td><td>${esc(val)}</td></tr>`).join('')}</table>
${table}
${v.note ? `<p class="note">${esc(v.note)}</p>` : ''}
${v.signatures?.length ? `<div class="signs">${v.signatures.map((s) => `<div><b>${esc(s)}</b>Name, signature and date</div>`).join('')}</div>` : ''}
${brand.footer ? `<footer>${esc(brand.footer)}</footer>` : ''}
</body></html>`;
}

/**
 * Shows the voucher in a pop-up: the voucher itself, with Download (the print dialog, where it can be saved as a
 * PDF) and Close. Esc or a click outside closes it. Every "Voucher" button of the app opens this.
 */
export function printVoucher(v: Voucher) {
  const html = voucherHtml(v);
  const dlg = document.createElement('dialog');
  dlg.className = 'voucher-dialog';
  dlg.setAttribute('aria-label', `${v.title} ${v.ref}`);
  const head = document.createElement('header');
  const h = document.createElement('h2');
  h.textContent = `${v.title} · ${v.ref}`;
  const actions = document.createElement('div');
  const button = (label: string, primary: boolean, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.dataset['size'] = 'sm';
    if (primary) b.dataset['variant'] = 'primary';
    b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };
  actions.append(button('Download PDF', true, () => downloadVoucher(html)), button('Close', false, () => dlg.close()));
  head.append(h, actions);
  const frame = document.createElement('iframe');
  frame.title = `${v.title} ${v.ref}`;
  frame.srcdoc = html;
  dlg.append(head, frame);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.appendChild(dlg);
  dlg.showModal();
}

/** opens the print dialog on a voucher page (from a hidden frame that is removed afterwards): print or save as PDF */
function downloadVoucher(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;inset-inline-end:0;inset-block-end:0;inline-size:0;block-size:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  const done = () => setTimeout(() => frame.remove(), 1000);
  frame.contentWindow!.addEventListener('afterprint', done, { once: true });
  setTimeout(() => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    done();
  }, 50);
}
