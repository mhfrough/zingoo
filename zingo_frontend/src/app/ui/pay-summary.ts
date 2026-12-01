/**
 * pay-summary.ts - the part-payment picture shown on every pay form (app-pay-summary):
 * Invoice total · Paid so far · This payment · Left after this payment, a bar of what is paid, "Pay in full" /
 * "Half", and the earlier payments with the balance after each (and their proof, when there is one).
 */
import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input, output } from '@angular/core';
import { fmtAmount, fmtDate } from '../shared/format';
import { IconComponent } from './icon';

/** one earlier payment */
export interface PaidLine {
  ref: string;
  date: string;
  amount: number;
  method?: string | null;
  proofId?: string | null;
  proofName?: string | null;
}

@Component({
  selector: 'app-pay-summary',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  host: { class: 'pay-sum' },
  template: `
    <div class="pay-sum__boxes">
      <div><span>{{ totalLabel() }}</span><strong>{{ cur() }} {{ amt(total()) }}</strong></div>
      <div><span>Paid so far</span><strong data-tone="success">{{ cur() }} {{ amt(paid()) }}</strong></div>
      @if (paying()) {
        <div><span>This payment</span><strong data-tone="accent">{{ cur() }} {{ amt(now()) }}</strong></div>
        <div data-strong><span>Left after this payment</span><strong [attr.data-tone]="after() > 0.009 ? 'warning' : 'success'">{{ cur() }} {{ amt(after()) }}</strong></div>
      } @else {
        <div data-strong><span>Balance</span><strong [attr.data-tone]="after() > 0.009 ? 'warning' : 'success'">{{ cur() }} {{ amt(after()) }}</strong></div>
      }
    </div>
    <div class="pay-sum__bar" role="img" [attr.aria-label]="pctPaid() + '% paid before, ' + pctNow() + '% with this payment'">
      <span class="pay-sum__paid" [style.inline-size.%]="pctPaid()"></span>
      <span class="pay-sum__now" [style.inline-size.%]="pctNow()"></span>
    </div>
    <div class="pay-sum__quick">
      <span>{{ status() }}</span>
      @if (paying() && due() > 0.009) {
        <button type="button" class="btn" data-size="sm" (click)="fill.emit(due())">Pay in full · {{ cur() }} {{ amt(due()) }}</button>
        <button type="button" class="btn" data-size="sm" data-variant="ghost" (click)="fill.emit(half())">Half · {{ amt(half()) }}</button>
      }
    </div>
    @if (history().length) {
      <table class="pay-sum__table">
        <thead><tr><th>Earlier payment</th><th>Date</th><th>Amount</th><th>Balance after</th><th>Proof</th></tr></thead>
        <tbody>
          @for (h of rows(); track h.ref) {
            <tr>
              <td><strong>{{ h.ref }}</strong>@if (h.method) { <small>{{ h.method }}</small> }</td>
              <td>{{ day(h.date) }}</td>
              <td>{{ amt(h.amount) }}</td>
              <td>{{ amt(h.balance) }}</td>
              <td>
                @if (h.proofId) {
                  <button type="button" class="pay-sum__proof" (click)="proof.emit(h)"><app-icon name="download" [size]="14" />{{ h.proofName || 'Proof' }}</button>
                } @else { - }
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class PaySummary {
  /** the invoice / bill / order amount */
  readonly total = input.required<number>();
  /** paid before this payment */
  readonly paid = input(0);
  /** the amount typed in the form */
  readonly amount = input<number | null | undefined>(0);
  readonly currency = input('PKR');
  readonly totalLabel = input('Invoice total');
  readonly history = input<PaidLine[]>([]);
  /** false: a read-only statement (no "This payment", no quick fills) */
  readonly paying = input(true);
  /** a quick-fill button was pressed: put this amount in the form */
  readonly fill = output<number>();
  /** open the proof of an earlier payment */
  readonly proof = output<PaidLine>();

  protected cur = this.currency;
  protected amt = fmtAmount;
  protected day = fmtDate;
  protected due = computed(() => Math.max(0, round2(this.total() - this.paid())));
  protected now = computed(() => Math.max(0, Number(this.amount()) || 0));
  protected after = computed(() => round2(this.total() - this.paid() - this.now()));
  protected half = computed(() => round2(this.due() / 2));
  protected pctPaid = computed(() => pct(this.paid(), this.total()));
  protected pctNow = computed(() => Math.min(100 - this.pctPaid(), pct(this.now(), this.total())));
  protected status = computed(() => {
    if (this.due() <= 0.009) return 'Paid in full';
    if (this.after() < -0.009) return `This is ${this.currency()} ${fmtAmount(-this.after())} more than is due`;
    if (this.after() <= 0.009) return 'This payment settles it';
    return this.paid() > 0 || this.now() > 0 ? 'Part payment' : 'Nothing paid yet';
  });
  /** the earlier payments, oldest first, with the balance after each */
  protected rows = computed(() => {
    let left = this.total();
    return [...this.history()].sort((a, b) => a.date.localeCompare(b.date)).map((h) => ({ ...h, balance: (left = round2(left - h.amount)) }));
  });
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? Math.max(0, Math.min(100, Math.round((a / b) * 1000) / 10)) : 0);
