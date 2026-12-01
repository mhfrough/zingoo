import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule, Validators } from '@angular/forms';
import { SettingsStore } from '../../core/settings.store';
import { fmtAmount2, fmtMoney } from '../../shared/format';
import { Btn, Field, FileInput, MoneyInput, Offcanvas, Select } from '../../ui';
import { AttachmentMeta } from '../../core/attachments.api';
import { FormModal } from '../ops/form-modal';
import { ExportsApi } from './exports.api';
import { ExportRow } from './models';

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Money from the foreign buyer, in the invoice currency, at the bank rate of the day.
 * The difference to the invoice rate is booked as a realised FX gain or loss.
 */
@Component({
  selector: 'app-export-collect-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, Offcanvas, Field, MoneyInput, Btn, Select, FileInput],
  template: `
    <app-offcanvas #oc [(open)]="open" title="Collect from the buyer"
               [subtitle]="shipment() ? shipment()!.refNo + ' · ' + shipment()!.buyer : ''" size="lg" [dirty]="form.dirty">
      @if (shipment(); as s) {
        <div class="notice">
          <span>Outstanding <strong>{{ s.currency }} {{ amount(s.due) }}</strong> · invoice rate PKR {{ amount(s.fxRate, 4) }} per {{ s.currency }}</span>
        </div>
      }
      @if (error()) {
        <div class="notice" data-tone="danger" role="alert">{{ error() }}</div>
      }
      <form [id]="formId" [formGroup]="form" (ngSubmit)="submit()" class="form-grid" novalidate>
        <app-field label="Collection date" [required]="true"><input type="date" formControlName="date" /></app-field>
        <app-field [label]="'Amount received (' + (shipment()?.currency ?? '') + ')'" [required]="true"
                   [error]="invalid('foreignAmount') ? 'Enter an amount above zero' : null">
          <app-money-input formControlName="foreignAmount" [currency]="shipment()?.currency ?? ''" />
        </app-field>
        <app-field label="Bank exchange rate" hint="PKR per 1 unit, on the day it arrived" [required]="true"
                   [error]="invalid('fxRate') ? 'Enter the rate' : null">
          <input type="number" formControlName="fxRate" min="0" step="any" />
        </app-field>
        <app-field label="Payment method">
          <app-select formControlName="method">
            @for (m of methods(); track m) {
              <option [value]="m">{{ m }}</option>
            }
          </app-select>
        </app-field>
        <app-field label="Bank advice / reference" [wide]="true"><textarea formControlName="note" rows="2" maxlength="2000"></textarea></app-field>
        <app-field label="Proof of payment" [wide]="true" hint="Bank advice, SWIFT copy or slip: picture or PDF, 5 MB at most"><app-file-input formControlName="proof" /></app-field>
      </form>
      @if (preview(); as p) {
        <div class="notice" [attr.data-tone]="p.diff < 0 ? 'warning' : null">
          <span>
            PKR received <strong>{{ money(p.cash) }}</strong> against {{ money(p.base) }} invoiced:
            @if (p.diff > 0) { an FX <strong>gain</strong> of {{ money(p.diff) }}. }
            @else if (p.diff < 0) { an FX <strong>loss</strong> of {{ money(-p.diff) }}. }
            @else { no exchange difference. }
          </span>
        </div>
      }
      <ng-container offcanvasFooter>
        <button appBtn type="button" (click)="oc.requestClose()">Cancel</button>
        <button appBtn variant="primary" type="submit" [attr.form]="formId" icon="banknote" [loading]="busy()">Post collection</button>
      </ng-container>
    </app-offcanvas>
  `,
})
export class ExportCollectForm extends FormModal {
  readonly shipment = input<ExportRow | null>(null);
  readonly formId = 'form-export-collect';
  protected methods = inject(SettingsStore).paymentMethods;
  protected money = fmtMoney;
  protected amount = fmtAmount2;
  private exportsApi = inject(ExportsApi);

  readonly form = this.fb.nonNullable.group({
    date: [today(), Validators.required],
    foreignAmount: [0, [Validators.required, Validators.min(0.01)]],
    fxRate: [1, [Validators.required, Validators.min(0.000001)]],
    method: ['Bank Transfer'],
    note: [''],
    proof: this.fb.control<AttachmentMeta | null>(null),
  });

  private value = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });
  protected preview = computed(() => {
    const s = this.shipment();
    const v = this.value();
    if (!s || !(Number(v.foreignAmount) > 0) || !(Number(v.fxRate) > 0)) return null;
    const base = Math.round(Number(v.foreignAmount) * Number(s.fxRate) * 100) / 100;
    const cash = Math.round(Number(v.foreignAmount) * Number(v.fxRate) * 100) / 100;
    return { base, cash, diff: Math.round((cash - base) * 100) / 100 };
  });

  protected reset() {
    const s = this.shipment();
    this.form.reset({ date: today(), foreignAmount: Number(s?.due ?? 0), fxRate: Number(s?.fxRate ?? 1), method: 'Bank Transfer', note: '', proof: null });
  }

  protected request() {
    const { proof, ...v } = this.form.getRawValue();
    return this.exportsApi.collect(this.shipment()!.id, { ...v, ...(proof ? { proofId: proof.id } : {}) });
  }

  protected successMessage() {
    return 'Collection posted to cash and receivables, with any realised FX gain or loss.';
  }
}
