/**
 * Printable vouchers (production order, payment request, sales invoice, income invoice, bill).
 * The voucher is written into a hidden frame and the browser's print dialog opens on it, so nothing pops up
 * and the user can print it or save it as a PDF. One A4 layout for all of them (see PAGE_CSS), black on white in print.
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
let brand: { company: string; logo: string | null; footer: string; lines?: string[] } = { company: 'Zingoo', logo: null, footer: '' };
export function setVoucherBrand(b: { company: string; logo: string | null; footer: string; lines?: string[] }) {
  brand = b;
}

/** the issuing company's address, phone, e-mail and tax number, for "Billed by" / "Billed to" */
export const issuerLines = (): string[] => brand.lines ?? [];
export const issuerName = (): string => brand.company;

/** escapes text for the page; a note written in the rich-text editor prints as its plain text */
const esc = (s: unknown) =>
  (isRich(String(s ?? '')) ? richToPlain(String(s)).replace(/\s*\n\s*/g, ' · ') : String(s ?? ''))
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * One look for every printed document (invoice, bill, order and dispatch vouchers): a white A4 page with the title and
 * number at the top, the two parties side by side, the dates, the items in a soft rounded table with the totals under
 * it, a note box, and the payment details and signatures at the foot. On screen it sits on a grey desk like a sheet of
 * paper; printed or saved as PDF it is plain black on white, rows never split across pages and the table head repeats.
 */
const PAGE_CSS = `
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; background: #eef1f5; }
  body { margin: 0; padding: 24px 12px; font: 12.5px/1.5 Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #111827; font-variant-numeric: tabular-nums; }
  .sheet { max-width: 186mm; margin: 0 auto; padding: 34px 38px 30px; background: #fff; border: 1px solid #e5e7eb; border-radius: 14px; box-shadow: 0 10px 30px rgb(17 24 39 / .08); }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; margin-bottom: 26px; }
  .head h1 { margin: 0; font-size: 30px; font-weight: 800; letter-spacing: .02em; text-transform: uppercase; line-height: 1.1; }
  .num { margin-top: 6px; color: #6b7280; font-size: 12.5px; }
  .num b { margin-left: 10px; color: #374151; font-weight: 600; }
  .status { display: inline-block; margin-left: 10px; padding: 1px 9px; border: 1px solid currentColor; border-radius: 999px; font-size: 10.5px; font-weight: 700; letter-spacing: .06em; vertical-align: 1px; }
  .s-ok { color: #047857; } .s-part { color: #b45309; } .s-bad { color: #b91c1c; } .s-open { color: #4b5563; }
  .brand { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; text-align: right; color: #374151; font-weight: 600; }
  .brand img { inline-size: 54px; block-size: 54px; object-fit: contain; border-radius: 12px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 18px 32px; margin-bottom: 22px; }
  .lbl { display: block; margin-bottom: 3px; color: #6b7280; font-size: 11.5px; }
  .val { display: block; font-weight: 700; font-size: 13px; }
  .sub { display: block; color: #6b7280; font-size: 11.5px; }
  h2 { margin: 6px 0 10px; color: #374151; font-size: 12.5px; font-weight: 500; }
  .box { border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; margin-bottom: 18px; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th { padding: 9px 14px; background: #f3f4f6; color: #374151; font-size: 11.5px; font-weight: 600; text-align: left; }
  td { padding: 9px 14px; border-top: 1px solid #f0f1f3; }
  th:not(:first-child), td:not(:first-child) { text-align: right; white-space: nowrap; }
  tfoot td { border-top: 1px solid #e5e7eb; font-weight: 700; }
  .totals { border-top: 1px solid #e5e7eb; padding: 6px 14px 10px; break-inside: avoid; }
  .totals div { display: flex; justify-content: space-between; gap: 16px; padding: 5px 0 5px 45%; }
  .totals .strong { font-weight: 700; }
  .totals .paid { color: #047857; }
  .totals .grand { margin-top: 4px; padding-top: 9px; border-top: 1px solid #e5e7eb; font-size: 14px; font-weight: 800; }
  .note { margin: 0 0 18px; padding: 9px 14px; border: 1px solid #e5e7eb; border-radius: 10px; color: #4b5563; font-size: 11.5px; break-inside: avoid; }
  .small th, .small td { padding: 7px 14px; font-size: 11.5px; }
  .foot { display: grid; grid-template-columns: 1fr auto; gap: 24px; align-items: end; margin-top: 30px; break-inside: avoid; }
  .foot .val { margin-bottom: 2px; }
  .signs { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 26px; }
  .sign { min-width: 150px; text-align: center; }
  .sign .line { height: 38px; border-bottom: 1px solid #9ca3af; margin-bottom: 6px; }
  .sign b { display: block; font-size: 11.5px; }
  .sign span { color: #6b7280; font-size: 10.5px; }
  .signs.wide { justify-content: space-between; margin-top: 34px; }
  .signs.wide .sign { flex: 1; }
  .legal { margin-top: 22px; padding-top: 8px; border-top: 1px solid #f0f1f3; color: #9ca3af; font-size: 10px; text-align: center; }
  @media print {
    html, body { background: #fff; }
    body { padding: 0; }
    .sheet { max-width: none; padding: 0; border: 0; border-radius: 0; box-shadow: none; }
  }
`;

/** page shell: the fonts, the style sheet and the white sheet */
const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<style>${PAGE_CSS}</style></head><body><div class="sheet">${body}</div></body></html>`;

/** title, number (and status) on the left; the issuer's logo and name on the right */
function head(v: Voucher, numberLabel: string, status?: string) {
  const tone = !status ? '' : /^PAID/.test(status) ? 's-ok' : /OVERDUE|REJECT/.test(status) ? 's-bad' : /PART/.test(status) ? 's-part' : 's-open';
  const issuer = v.company ?? brand.company;
  const logo = brand.logo && (!v.company || v.company === brand.company) ? `<img src="${esc(brand.logo)}" alt="">` : '';
  return `<header class="head">
  <div><h1>${esc(v.title)}</h1><div class="num">${esc(numberLabel)}<b>#${esc(v.ref)}</b>${status ? `<span class="status ${tone}">${esc(status)}</span>` : ''}</div></div>
  <div class="brand">${logo}<span>${esc(issuer)}</span></div>
</header>`;
}

/** a label with its value (and smaller lines under it) */
const field = (label: string, value: string, lines: string[] = []) =>
  `<div><span class="lbl">${esc(label)}</span><span class="val">${esc(value)}</span>${lines.filter(Boolean).map((l) => `<span class="sub">${esc(l)}</span>`).join('')}</div>`;

const tableHtml = (t: { head: string[]; rows: string[][]; foot?: string[] }, cls = '') =>
  `<table class="${cls}"><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
${t.foot ? `<tfoot><tr>${t.foot.map((c) => `<td>${esc(c)}</td>`).join('')}</tr></tfoot>` : ''}</table>`;

const signBox = (s: string) => `<div class="sign"><div class="line"></div><b>${esc(s)}</b><span>Name, signature and date</span></div>`;

const legal = () => (brand.footer ? `<div class="legal">${esc(brand.footer)}</div>` : '');

/** an invoice or bill */
function invoiceHtml(v: Voucher, inv: InvoiceParts): string {
  const isBill = /bill/i.test(v.title);
  const [issued, due, ...rest] = inv.meta;
  const totals = [
    ...inv.totals.map((t) => `<div class="${t.strong ? 'strong' : ''}"><span>${esc(t.label)}</span><span>${esc(t.value)}</span></div>`),
    `<div class="paid"><span>Paid</span><span>${esc(inv.paid)}</span></div>`,
    `<div class="grand"><span>Balance due</span><span>${esc(inv.balance)}</span></div>`,
  ].join('');
  const body = `${head(v, isBill ? 'Bill Number' : 'Invoice Number', inv.status)}
<section class="grid2">${field('Billed by:', inv.from.name, inv.from.lines)}${field('Billed to:', inv.to.name, inv.to.lines)}</section>
<section class="grid2">
  ${issued ? field(issued[0].replace(/^Invoice date$/, 'Date Issue') + ':', issued[1]) : ''}
  ${due ? field(due[0] + ':', due[1]) : ''}
  ${rest.map(([k, val]) => field(k + ':', val)).join('')}
</section>
<h2>${isBill ? 'Bill items:' : 'Invoice Items/Service:'}</h2>
<div class="box">${v.table ? tableHtml(v.table) : ''}<div class="totals">${totals}</div></div>
${v.note ? `<p class="note">Note: ${esc(v.note)}</p>` : ''}
${inv.payments?.rows.length ? `<h2>Payments received:</h2><div class="box">${tableHtml(inv.payments, 'small')}</div>` : ''}
<footer class="foot">
  <div>${inv.payTo?.length
    ? `<span class="val">Payment Method</span><span class="sub">Bank transfer</span>${inv.payTo.map((l) => `<span class="sub">${esc(l)}</span>`).join('')}`
    : ''}</div>
  <div class="signs">${(v.signatures ?? []).map(signBox).join('')}</div>
</footer>
${legal()}`;
  return page(`${v.title} ${v.ref}`, body);
}

/** the voucher (or invoice) as a complete HTML page */
export function voucherHtml(v: Voucher): string {
  if (v.invoice) return invoiceHtml(v, v.invoice);
  const body = `${head(v, 'Number')}
${v.facts.length ? `<section class="grid2">${v.facts.map(([k, val]) => field(k + ':', val)).join('')}</section>` : ''}
${v.table ? `<h2>Items:</h2><div class="box">${tableHtml(v.table)}</div>` : ''}
${v.note ? `<p class="note">Note: ${esc(v.note)}</p>` : ''}
${v.signatures?.length ? `<div class="signs wide">${v.signatures.map(signBox).join('')}</div>` : ''}
${legal()}`;
  return page(`${v.title} ${v.ref}`, body);
}

/**
 * Shows the voucher in a pop-up: the voucher itself, with Download (the print dialog, where it can be saved as a
 * PDF) and Close. Esc or a click outside closes it. Every "Voucher" button of the app opens this.
 */
export function printVoucher(v: Voucher) {
  showPrintPage(v.title, v.ref, voucherHtml(v));
}

/** the same pop-up for a page with its own layout (the distributor invoice) */
export function showPrintPage(title: string, ref: string, html: string) {
  const dlg = document.createElement('dialog');
  dlg.className = 'voucher-dialog';
  dlg.setAttribute('aria-label', `${title} ${ref}`);
  const head = document.createElement('header');
  const h = document.createElement('h2');
  h.textContent = `${title} · ${ref}`;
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
  frame.title = `${title} ${ref}`;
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
  // print once the page's font and logo have loaded (at most 2 s), so the PDF looks like the preview
  const ready = Promise.race([
    Promise.all([doc.fonts?.ready, ...[...doc.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))]),
    new Promise((r) => setTimeout(r, 2000)),
  ]);
  void ready.then(() => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    done();
  });
}
