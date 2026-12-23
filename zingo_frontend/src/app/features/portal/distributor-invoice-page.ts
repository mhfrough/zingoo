import { formatDate } from '@angular/common';

/**
 * The client's own invoice to a distributor, rebuilt from their Excel invoice MF/2605 of 3 Dec 2026: same page size,
 * positions, colours, borders and wording. Lengths are the points measured in that PDF, so change them with care.
 */

/** who the invoice is from: fixed on the client's form */
const ISSUER = {
  name: 'MAMZ Foods LLP',
  logo: 'brand/mamz-foods-logo.jpg',
  address: 'First Floor, 33-C, 4th Commercial Lane, Shahbaz Commercial Area, DHA Phase 6, Karachi 75500, Pakistan',
};

/** the form has 7 item rows (empty ones stay blank) */
const FORM_ROWS = 7;
/** one more still fits on the page, with the address moved up; longer invoices run on to the next page */
const ONE_PAGE_ROWS = 8;

export interface InvoiceRow {
  /** the product and a second line under it */
  detail: string[];
  qty: number | null;
  rate: number | null;
  amount: number;
}

export interface DistributorInvoice {
  title: string;
  ref: string;
  /** ISO date */
  date: string;
  client: string;
  address: string;
  rows: InvoiceRow[];
  total: number;
  note: string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const num = (v: number, decimals: number) => v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
/** whole rupees as on the form; paisa only when there are any */
const amountText = (v: number): string => (v < 0 ? `(${amountText(-v)})` : num(v, Math.abs(v - Math.round(v)) < 0.005 ? 0 : 2));

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
  'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const SCALES = ['', 'Thousand', 'Million', 'Billion', 'Trillion'];

const below1000 = (n: number): string => {
  const rest = n % 100;
  const tail = rest < 20 ? ONES[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : '');
  return [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', tail].filter(Boolean).join(' ');
};
const whole = (value: number): string => {
  const parts: string[] = [];
  for (let n = value, i = 0; n > 0; n = Math.floor(n / 1000), i++) {
    if (n % 1000) parts.unshift(`${below1000(n % 1000)} ${SCALES[i]}`.trim());
  }
  return parts.join(' ') || 'Zero';
};
/** 2142240 -> "Two Million One Hundred Forty-Two Thousand Two Hundred Forty Only" */
export function amountInWords(v: number): string {
  const paisa = Math.round(Math.abs(v) * 100);
  return `${whole(Math.floor(paisa / 100))}${paisa % 100 ? ` and ${whole(paisa % 100)} Paisa` : ''} Only`;
}

const css = (rows: number) => {
  const onePage = rows <= ONE_PAGE_ROWS;
  return `
  @page { size: 612pt 792pt; margin: ${onePage ? '0' : '21.6pt 0'}; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; background: #eef1f5; }
  body { margin: 0; padding: 18pt 0; font: 700 9.6pt/12.6pt Calibri, Carlito, 'Segoe UI', Arial, sans-serif; color: #000; }
  .sheet { width: 612pt; min-height: 792pt; margin: 0 auto; padding: 21.6pt 23.4pt 24pt 17.6pt; background: #fff; box-shadow: 0 8pt 24pt rgb(17 24 39 / .12); }
  /* 1.25 inch: smaller than on their form, at the client's request (2026-12-23) */
  .logo { display: block; width: 90pt; height: 90pt; margin-left: .4pt; object-fit: contain; object-position: left center; }
  h1 { margin: 17.3pt 0 0; font-size: 13.92pt; line-height: 16.8pt; text-align: center; color: #8a4b24; }
  .parties { display: grid; grid-template-columns: 259.3pt 103.9pt 130pt 1fr; min-height: 42pt; padding-left: 1pt; border: 1.7pt solid #000; font-size: 10.44pt; line-height: 13.1pt; }
  .parties span { padding-right: 3pt; overflow-wrap: anywhere; }
  table { width: 571pt; margin-top: 19.3pt; border-collapse: collapse; table-layout: fixed; border: 1.7pt solid #000; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th, td { border: .85pt solid #000; padding: 0; height: 29.4pt; vertical-align: middle; }
  th { height: 35.3pt; background: #fff2cc; color: #8a4b24; font-size: 7.8pt; line-height: 10.3pt; }
  td { text-align: right; padding-right: 5.6pt; }
  td:first-child { text-align: left; padding: 0 4pt 0 1.8pt; text-transform: uppercase; overflow-wrap: anywhere; }
  .total { display: flex; width: 570.3pt; margin-top: 5.1pt; color: #8a4b24; break-inside: avoid; }
  .total span { width: 460.1pt; padding: 1pt 0 0 265pt; }
  .total b { width: 110.2pt; height: 15.6pt; padding-right: 5.6pt; border-top: .85pt solid #000; border-bottom: 2.6pt double #000; font-size: 10.44pt; line-height: 12.4pt; text-align: right; }
  .end { break-inside: avoid; color: #8a4b24; }
  .end > div { padding-left: 2.7pt; }
  .words { margin-top: 12.6pt; }
  .end > .sum { margin: 0 .7pt 0 .9pt; min-height: 20.3pt; padding: 3.1pt 0; background: #f2f2f2; text-align: center; }
  .note { display: flex; margin-top: 24.5pt; }
  .note u { flex: 0 0 259.3pt; font-style: italic; }
  .terms { margin-top: 25.6pt; }
  .pay { margin-top: 11.4pt; }
  .end > .address { margin-top: ${rows > FORM_ROWS ? '20' : '42.7'}pt; padding: 0; text-align: center; }
  /* the preview pop-up is a scrollbar narrower than the page */
  @media screen and (min-width: 700px) and (max-width: 840px) { .sheet { zoom: .96; } }
  @media print {
    html, body { background: #fff; }
    body { padding: 0; }
    .sheet { box-shadow: none; min-height: 0; ${onePage ? 'padding-bottom: 0;' : 'padding-top: 0; padding-bottom: 0;'} }
  }
`;
};

/** the invoice as a complete HTML page */
export function distributorInvoiceHtml(v: DistributorInvoice): string {
  const cells = (r: InvoiceRow) => [r.detail.map(esc).join('<br>'), r.qty === null ? '' : num(r.qty, 0), r.rate === null ? '' : num(r.rate, 2), amountText(r.amount)];
  const blank = Array.from({ length: Math.max(0, FORM_ROWS - v.rows.length) }, () => ['', '', '', '']);
  const rows = [...v.rows.map(cells), ...blank].map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  const day = (format: string) => formatDate(v.date, format, 'en-US');
  // the way the client names its invoice files: "Invoice # MF - 2605 DT 03-Dec-2026"
  const name = `${/^original/i.test(v.title) ? 'Invoice' : v.title} # ${v.ref} DT ${day('dd-MMM-yyyy')}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(name)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Carlito:ital,wght@0,700;1,700&display=swap">
<style>${css(v.rows.length)}</style></head><body><div class="sheet">
<img class="logo" src="${esc(new URL(ISSUER.logo, document.baseURI).href)}" alt="${esc(ISSUER.name)}">
<h1>${esc(v.title.toUpperCase())}</h1>
<section class="parties">
  <span>BILL TO</span><span></span><span>INVOICE DETAILS</span><span></span>
  <span>Client name</span><span>${esc(v.client)}</span><span>Invoice Number</span><span>${esc(v.ref)}</span>
  <span>Address</span><span>${esc(v.address)}</span><span>Invoice Date</span><span>${esc(day('d-MMM-yy'))}</span>
</section>
<table>
  <colgroup><col style="width:260.3pt"><col style="width:103.8pt"><col style="width:96pt"><col style="width:110.9pt"></colgroup>
  <thead><tr><th>PRODUCT DETAIL</th><th>QTY</th><th>RATE<br>(PKR)</th><th>AMOUNT (PKR)</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
<div class="total"><span>Invoice Amount PKR</span><b>${amountText(v.total)}</b></div>
<section class="end">
  <div class="words">TOTAL AMOUNT IN WORDS</div>
  <div class="sum">${esc(amountInWords(v.total))}</div>
  <div class="note"><u>Note:</u><span>${esc(v.note)}</span></div>
  <div class="terms">TERMS &amp; CONDITIONS:</div>
  <div class="pay">Payment shall be made through Cross Cheque / Pay Order in the name of ${esc(ISSUER.name)}</div>
  <div class="address">${esc(ISSUER.address)}</div>
</section>
</div></body></html>`;
}
