import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { ReactiveFormsModule, Validators } from '@angular/forms';
import { SettingsStore } from '../../core/settings.store';
import { fmtMoney } from '../../shared/format';
import { Btn, Field, FileInput, MoneyInput, Offcanvas, Select } from '../../ui';
import { AttachmentMeta } from '../../core/attachments.api';
import { FormModal } from '../ops/form-modal';
import { ExportsApi } from './exports.api';
import { ExportRow } from './models';

const today = () => new Date().toISOString().slice(0, 10);

/** Pay the seller-side logistics costs of a shipped container (PKR). The cost was booked at shipping, so this moves cash only. */
@Component({
  selector: 'app-export-cost-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MoneyInput, ReactiveFormsModule, Offcanvas, Field, Btn, Select, FileInput],
  template: `
    <app-offcanvas #oc [(open)]="open" title="Pay export costs"
               [subtitle]="shipment() ? shipment()!.refNo + ' · ' + shipment()!.buyer : ''" size="lg" [dirty]="form.dirty">
      @if (shipment(); as s) {
        <div class="notice"><span>Export costs payable <strong>{{ money(s.costDue) }}</strong>. Paying them lowers cash, not profit again.</span></div>
      }
      @if (error()) {
        <div class="notice" data-tone="danger" role="alert">{{ error() }}</div>
      }
      <form [id]="formId" [formGroup]="form" (ngSubmit)="submit()" class="form-grid" novalidate>
        <app-field label="Payment date" [required]="true"><input type="date" formControlName="date" /></app-field>
        <app-field label="Amount to pay" [required]="true" [error]="invalid('amount') ? 'Enter an amount above zero' : null">
          <app-money-input formControlName="amount" />
        </app-field>
        <app-field label="Payment method" [wide]="true">
          <app-select formControlName="method">
            @for (m of methods(); track m) {
              <option [value]="m">{{ m }}</option>
            }
          </app-select>
        </app-field>
        <app-field label="Reference" [wide]="true"><input type="text" formControlName="note" maxlength="200" autocomplete="off" /></app-field>
        <app-field label="Proof of payment" [wide]="true" hint="Receipt, slip or transfer screenshot: picture or PDF, 5 MB at most"><app-file-input formControlName="proof" /></app-field>
      </form>
      <ng-container offcanvasFooter>
        <button appBtn type="button" (click)="oc.requestClose()">Cancel</button>
        <button appBtn variant="primary" type="submit" [attr.form]="formId" icon="banknote" [loading]="busy()">Pay costs</button>
      </ng-container>
    </app-offcanvas>
  `,
})
export class ExportCostForm extends FormModal {
  readonly shipment = input<ExportRow | null>(null);
  readonly formId = 'form-export-cost';
  protected methods = inject(SettingsStore).paymentMethods;
  protected money = fmtMoney;
  private exportsApi = inject(ExportsApi);

  readonly form = this.fb.nonNullable.group({
    date: [today(), Validators.required],
    amount: [0, [Validators.required, Validators.min(0.01)]],
    method: ['Bank Transfer'],
    note: [''],
    proof: this.fb.control<AttachmentMeta | null>(null),
  });

  protected reset() {
    this.form.reset({ date: today(), amount: Number(this.shipment()?.costDue ?? 0), method: 'Bank Transfer', note: '', proof: null });
  }

  protected request() {
    const { proof, ...v } = this.form.getRawValue();
    return this.exportsApi.payCosts(this.shipment()!.id, { ...v, ...(proof ? { proofId: proof.id } : {}) });
  }

  protected successMessage() {
    return 'Export costs paid; the payable is reduced.';
  }
}
