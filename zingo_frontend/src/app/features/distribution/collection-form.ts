import { ChangeDetectionStrategy, Component, input, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { AttachmentMeta } from '../../core/attachments.api';
import { ReactiveFormsModule, Validators } from '@angular/forms';
import { SettingsStore } from '../../core/settings.store';
import { fmtMoney } from '../../shared/format';
import { Btn, Field, FileInput, MoneyInput, Offcanvas, PaySummary, Select } from '../../ui';
import { FormModal } from '../ops/form-modal';
import { Order } from '../ops/models';

const today = () => new Date().toISOString().slice(0, 10);

/** Record money received from a distributor against a dispatched order. */
@Component({
  selector: 'app-collection-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MoneyInput, ReactiveFormsModule, Offcanvas, Field, Btn, Select, FileInput, PaySummary],
  template: `
    <app-offcanvas #oc [(open)]="open" title="Record payment collection"
               [subtitle]="order() ? order()!.refNo + ' · ' + order()!.distributor.name : ''" size="lg" [dirty]="form.dirty">
      @if (error()) {
        <div class="notice" data-tone="danger" role="alert">{{ error() }}</div>
      }
      <form [id]="formId" [formGroup]="form" (ngSubmit)="submit()" class="form-grid" novalidate>
        @if (order(); as o) {
          <app-pay-summary [total]="o.billed" [paid]="o.collected" [amount]="amountNow()" (fill)="form.controls.amount.setValue($event); form.markAsDirty()" />
        }
        <app-field label="Receipt date" [required]="true"><input type="date" formControlName="date" /></app-field>
        <app-field label="Amount received" [required]="true"
                   [error]="invalid('amount') ? 'Enter an amount above zero' : null">
          <app-money-input formControlName="amount" />
        </app-field>
        <app-field label="Payment method" [wide]="true">
          <app-select formControlName="method">
            @for (m of methods(); track m) {
              <option [value]="m">{{ m }}</option>
            }
          </app-select>
        </app-field>
        <app-field label="Reference / notes" [wide]="true"><textarea formControlName="note" rows="2" maxlength="2000"></textarea></app-field>
        <app-field label="Proof of payment" [wide]="true" hint="Bank slip, cheque or transfer screenshot: picture or PDF, 5 MB at most"><app-file-input formControlName="proof" /></app-field>
      </form>
      <ng-container offcanvasFooter>
        <button appBtn type="button" (click)="oc.requestClose()">Cancel</button>
        <button appBtn variant="primary" type="submit" [attr.form]="formId" icon="banknote" [loading]="busy()">Post payment</button>
      </ng-container>
    </app-offcanvas>
  `,
})
export class CollectionForm extends FormModal {
  readonly order = input<Order | null>(null);
  readonly formId = 'form-collection';
  protected methods = inject(SettingsStore).paymentMethods;
  protected money = fmtMoney;

  readonly form = this.fb.nonNullable.group({
    date: [today(), Validators.required],
    amount: [0, [Validators.required, Validators.min(0.01)]],
    method: ['Bank Transfer'],
    note: [''],
    proof: this.fb.control<AttachmentMeta | null>(null),
  });
  protected amountNow = toSignal(this.form.controls.amount.valueChanges, { initialValue: 0 });

  protected reset() {
    this.form.reset({ date: today(), amount: this.order()?.outstanding ?? 0, method: 'Bank Transfer', note: '', proof: null });
  }

  protected request() {
    const { proof, ...v } = this.form.getRawValue();
    return this.api.collect({ ...v, orderId: this.order()!.id, ...(proof ? { proofId: proof.id } : {}) });
  }

  protected successMessage() {
    return 'Payment posted. Cash and receivables are updated.';
  }
}
