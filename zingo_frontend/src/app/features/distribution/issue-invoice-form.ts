import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { errorText } from '../../shared/errors';
import { fmtDate, fmtMoney } from '../../shared/format';
import { Btn, Field, Modal, ToastService } from '../../ui';
import { PortalApi } from '../portal/portal.api';
import { OrderMoney } from '../portal/portal.models';

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Zen Foods issues its invoice on a distributor order whose goods arrived (client, 2026-12-18): the invoice date
 * (today by default) starts the payment terms, so the due date is that many days later. The distributor is told.
 */
@Component({
  selector: 'app-issue-invoice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, Modal, Field, Btn],
  template: `
    <app-modal #dlg [(open)]="open" [dirty]="form.dirty" [title]="'Issue invoice on ' + (order()?.orderRef ?? '')"
      [subtitle]="distributor() + (order() ? ' · ' + order()!.products.join(', ') : '')" size="md">
      @if (order(); as o) {
        @if (error()) {
          <div class="notice" data-tone="danger" role="alert">{{ error() }}</div>
        }
        @if (o.invoiceAsked) {
          <div class="notice" data-tone="warning" role="status">The distributor asked for this invoice.</div>
        }
        <dl class="issue__sums">
          <div><dt>Invoice total</dt><dd>{{ money(o.amount) }}</dd></div>
          <div><dt>Paid so far</dt><dd>{{ money(o.paid) }}</dd></div>
          <div><dt>Payment terms</dt><dd>{{ o.creditDays }} days</dd></div>
          <div><dt>Due on</dt><dd>{{ due() }}</dd></div>
        </dl>
        <form id="form-issue-invoice" class="form-grid" [formGroup]="form" (ngSubmit)="send()" novalidate>
          <app-field label="Invoice date" [required]="true" hint="Payment is due the payment-terms days after this date">
            <input type="date" formControlName="date" [max]="today" />
          </app-field>
          <app-field label="Note" [wide]="true"><input type="text" formControlName="note" maxlength="500" autocomplete="off" /></app-field>
        </form>
      }
      <ng-container modalFooter>
        <button appBtn type="button" (click)="dlg.requestClose()">Cancel</button>
        <button appBtn variant="primary" type="submit" form="form-issue-invoice" icon="check" [loading]="busy()">Issue invoice</button>
      </ng-container>
    </app-modal>
  `,
  styles: `
    .issue__sums {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: var(--space-2);
      margin: 0 0 var(--space-4);
      padding: var(--space-3);
      border-radius: var(--radius-md);
      background: var(--surface-sunken);
      font-variant-numeric: tabular-nums;

      & dt {
        font-size: var(--text-xs);
        color: var(--text-3);
      }

      & dd {
        margin: 0;
        font-weight: var(--weight-semibold);
      }

      @media (max-width: 560px) {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  `,
})
export class IssueInvoiceForm {
  private api = inject(PortalApi);
  private toast = inject(ToastService);
  private fb = inject(FormBuilder);

  readonly open = model(false);
  readonly order = input<OrderMoney | null>(null);
  readonly distributor = input('');
  readonly saved = output<OrderMoney>();

  protected today = today();
  protected busy = signal(false);
  protected error = signal<string | null>(null);
  protected form = this.fb.nonNullable.group({ date: today(), note: '' });
  private date = signal(today());
  protected due = computed(() => {
    const o = this.order();
    return o ? fmtDate(addDays(this.date() || today(), o.creditDays)) : '';
  });
  protected money = fmtMoney;

  constructor() {
    this.form.controls.date.valueChanges.subscribe((v) => this.date.set(v));
    effect(() => {
      if (!this.open()) return;
      this.error.set(null);
      this.form.reset({ date: today(), note: '' });
    });
  }

  protected send() {
    const o = this.order();
    if (!o || this.busy()) return;
    const v = this.form.getRawValue();
    this.busy.set(true);
    this.api.issueInvoice(o.orderRef, { distributorId: o.distributorId, date: v.date || undefined, note: v.note.trim() || undefined }).subscribe({
      next: (m) => {
        this.busy.set(false);
        this.toast.success(`Invoice ${m.invoiceRef} issued on ${o.orderRef}`);
        this.open.set(false);
        this.saved.emit(m);
      },
      error: (err) => {
        this.busy.set(false);
        this.error.set(errorText(err));
      },
    });
  }
}
