import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { SettingsStore } from '../../core/settings.store';
import { AttachmentMeta } from '../../core/attachments.api';
import { fmtMoney } from '../../shared/format';
import { isChequeMethod } from '../../shared/payments';
import { Btn, Field, FileInput, MoneyInput, Offcanvas, RichText, Select } from '../../ui';
import { FormModal } from '../ops/form-modal';
import { FinanceApi } from './finance.api';
import { InvestorAccount, InvestorType } from './models';

const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;
/** the largest gap between two amounts that still counts as equal (rounding of percentages) */
const SLACK = 0.05;

type Basis = 'amount' | 'pct';

/** One stream an investor's money goes against; the last edited of amount / percent is the one that is kept exact. */
const streamGroup = (fb: NonNullableFormBuilder, stream = '', amount = 0, pct = 100, by: Basis = 'pct') =>
  fb.group({ stream: [stream, Validators.required], amount: [amount], pct: [pct], by: [by] });

/** an account is told apart by its kind and id: "Person:<id>" */
const accountKey = (a: InvestorAccount) => `${a.type}:${a.id}`;

/** One investor (an account: a person, a manufacturer or a distributor) with everything about their payment. */
const investorGroup = (fb: NonNullableFormBuilder, stream: string) =>
  fb.group({
    account: ['', Validators.required],
    amount: [0, [Validators.required, Validators.min(0.01)]],
    pct: [0],
    by: ['amount' as Basis],
    date: [today(), Validators.required],
    paymentSource: ['Bank Transfer'],
    paymentReference: [''],
    bankAccount: [''],
    paymentAgainst: [''],
    paidBy: [''],
    receivedBy: [''],
    issueDate: [''],
    expectedReturnDate: [''],
    chequeNo: [''],
    clearanceDate: [''],
    proof: [null as AttachmentMeta | null],
    streams: fb.array([streamGroup(fb, stream, 0, 100, 'pct')]),
  });

type InvestorForm = ReturnType<typeof investorGroup>;
type StreamForm = ReturnType<typeof streamGroup>;

/**
 * Capital injection: one investor, or several investing together. The type of funding (Equity, Shareholder Loan,
 * Partner Advance ... from Settings) is the first choice and applies to the whole injection. Each investor is an
 * account (a person, a manufacturer or a distributor) with its own amount (and share of the total), payment details,
 * cheque and proof, and says which streams the money is invested against, by amount or by percent. The terms and the
 * agreement are shared. One finance entry is created per investor, each booked to that investor's own account.
 */
@Component({
  selector: 'app-capital-injection-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, Offcanvas, Field, Btn, MoneyInput, FileInput, RichText, Select],
  styles: `
    .investors {
      display: contents;
    }

    /* the type of funding: the first choice, one card per capital source */
    .types {
      grid-column: 1 / -1;
      min-inline-size: 0;
      margin: 0;
      padding: 0;
      border: 0;

      & legend {
        padding: 0;
        margin-block-end: var(--space-2);
        font-size: var(--text-sm);
        font-weight: var(--weight-semibold);
        color: var(--text-2);
      }
    }

    .types__row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr));
      gap: var(--space-2);
    }

    .type {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      padding: var(--space-3) var(--space-4);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
      background: var(--surface-card);
      cursor: pointer;

      & input {
        position: absolute;
        inset: 0;
        margin: 0;
        opacity: 0;
        cursor: pointer;
      }

      &:has(input:checked) {
        border-color: var(--accent);
        background: var(--accent-soft);
        box-shadow: inset 0 0 0 1px var(--accent);
      }

      &:has(input:focus-visible) {
        box-shadow: var(--focus-ring);
      }

      & .type__name {
        font-size: var(--text-md);
        font-weight: var(--weight-semibold);
      }

      & .type__hint {
        font-size: var(--text-xs);
        color: var(--text-3);
      }
    }

    .sum--line {
      grid-column: 1 / -1;
    }

    .investor {
      grid-column: 1 / -1;
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      padding: var(--space-3);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface-sunken);
    }

    .investor__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-2);

      & h3 {
        margin: 0;
        font-size: var(--text-md);
      }
    }

    .investor__section {
      grid-column: 1 / -1;
      margin: 0;
      font-size: var(--text-xs);
      font-weight: var(--weight-semibold);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--text-3);
    }

    /* streams: stream, amount, percent, remove. On a narrow panel the stream takes its own line. */
    .streams {
      grid-column: 1 / -1;
      container-type: inline-size;
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      align-items: flex-start;

      & .streams__head,
      & .stream-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(9.5rem, 13rem) minmax(5rem, 6.5rem) var(--btn-h-sm);
        gap: var(--space-2);
        inline-size: 100%;
        align-items: center;
      }

      & .streams__head {
        font-size: var(--text-xs);
        font-weight: var(--weight-semibold);
        color: var(--text-3);
      }

      & .cell {
        min-inline-size: 0;
      }

      & .cell__cap {
        display: none;
        margin-block-end: var(--space-1);
        font-size: var(--text-xs);
        font-weight: var(--weight-semibold);
        color: var(--text-3);
      }
    }

    @container (max-width: 36rem) {
      .streams .streams__head {
        display: none;
      }

      .streams .stream-row {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) var(--btn-h-sm);
        align-items: end;
      }

      .streams .cell--stream {
        grid-column: 1 / -1;
      }

      .streams .cell__cap {
        display: block;
      }
    }

    .add-row {
      grid-column: 1 / -1;
      display: flex;
      gap: var(--space-2);
    }

    .sum {
      font-size: var(--text-xs);
      color: var(--text-3);

      &[data-bad] {
        color: var(--negative);
      }
    }
  `,
  template: `
    <app-offcanvas #oc [(open)]="open" title="New capital injection" subtitle="One investor or several. Amounts are in PKR."
                   size="lg" [dirty]="form.dirty">
      @if (error()) {
        <div class="notice" data-tone="danger" role="alert">{{ error() }}</div>
      }
      <form [id]="formId" [formGroup]="form" (ngSubmit)="submit()" class="form-grid" novalidate>
        <fieldset class="types" role="radiogroup">
          <legend>Type of funding <span aria-hidden="true">*</span></legend>
          <div class="types__row">
            @for (s of fundingTypes(); track s.code) {
              <label class="type">
                <input type="radio" formControlName="funding" [value]="s.code" />
                <span class="type__name">{{ s.code }}</span>
                <span class="type__hint">{{ s.description || (s.flags['liability'] ? 'Money to pay back' : 'Owner capital') }}</span>
              </label>
            }
          </div>
        </fieldset>

        <app-field label="Investment type" [required]="true">
          <app-select formControlName="mode" (valueChange)="onMode()">
            <option value="solo">Solo investor</option>
            <option value="shared">Shared investment</option>
          </app-select>
        </app-field>
        @if (shared()) {
          <app-field label="Total amount" [required]="true" hint="All investors together">
            <app-money-input formControlName="total" (input)="onTotal()" />
          </app-field>
        }

        <div class="investors" formArrayName="investors">
          @for (inv of investors.controls; track inv; let i = $index) {
            <div class="investor" [formGroupName]="i">
              <div class="investor__head">
                <h3>{{ shared() ? 'Investor ' + (i + 1) : 'Investor' }}</h3>
                @if (shared() && investors.length > 2) {
                  <button appBtn type="button" size="sm" variant="ghost" icon="x" (click)="removeInvestor(i)">Remove</button>
                }
              </div>
              <div class="form-grid">
                <app-field [label]="paidOut() ? 'Partner account' : 'Investor account'" [required]="true" [error]="bad(inv, 'account') ? 'Choose the account' : null"
                           [hint]="accounts().length ? '' : 'No accounts yet. Add people in Settings & Data'">
                  <app-select formControlName="account">
                    <option value="">Choose an account</option>
                    @if (people().length) {
                      <optgroup label="People">
                        @for (a of people(); track a.id) {
                          <option [value]="key(a)" [disabled]="taken(inv, key(a))">{{ a.name }}</option>
                        }
                      </optgroup>
                    }
                    @if (manufacturers().length) {
                      <optgroup label="Manufacturers">
                        @for (a of manufacturers(); track a.id) {
                          <option [value]="key(a)" [disabled]="taken(inv, key(a))">{{ a.name }}</option>
                        }
                      </optgroup>
                    }
                    @if (distributors().length) {
                      <optgroup label="Distributors">
                        @for (a of distributors(); track a.id) {
                          <option [value]="key(a)" [disabled]="taken(inv, key(a))">{{ a.name }}</option>
                        }
                      </optgroup>
                    }
                  </app-select>
                </app-field>
                <app-field label="Amount invested" [required]="true" [error]="bad(inv, 'amount') ? 'Enter an amount above zero' : null">
                  <app-money-input formControlName="amount" [max]="investorMax()" (input)="onAmount(inv)" />
                </app-field>
                @if (shared()) {
                  <app-field label="Share of total" hint="Type a % instead of the amount">
                    <app-money-input formControlName="pct" currency="" [decimals]="2" [max]="100" (input)="onPct(inv)" />
                  </app-field>
                }
                <app-field label="Investment date" [required]="true"><input type="date" formControlName="date" /></app-field>
                <app-field label="Payment source">
                  <app-select formControlName="paymentSource">
                    @for (m of methods(); track m) {
                      <option [value]="m">{{ m }}</option>
                    }
                  </app-select>
                </app-field>

                <h4 class="investor__section">Invested against</h4>
                <div class="streams" formArrayName="streams">
                  <span class="sum" [attr.data-bad]="streamGap(inv) ? '' : null">{{ streamText(inv) }}</span>
                  <div class="streams__head" aria-hidden="true"><span>Stream</span><span>Amount (PKR)</span><span>%</span><span></span></div>
                  @for (s of inv.controls.streams.controls; track s; let si = $index) {
                    <div class="stream-row" [formGroupName]="si">
                      <div class="cell cell--stream">
                        <span class="cell__cap" aria-hidden="true">Stream</span>
                        <div class="field"><div class="field__control">
                          <app-select formControlName="stream" [ariaLabel]="'Stream, investor ' + (i + 1) + ', line ' + (si + 1)">
                            <option value="">Choose a stream</option>
                            @for (o of streamOptions(); track o.name) {
                              <option [value]="o.name" [disabled]="usedElsewhere(inv, s, o.name)">{{ o.name }}{{ o.type ? ' · ' + o.type : '' }}</option>
                            }
                          </app-select>
                        </div></div>
                      </div>
                      <div class="cell">
                        <span class="cell__cap" aria-hidden="true">Amount (PKR)</span>
                        <div class="field"><div class="field__control">
                          <app-money-input formControlName="amount" currency="" [max]="amountMax(inv)" (input)="onStreamAmount(inv, s)"
                            [ariaLabel]="'Stream amount, investor ' + (i + 1) + ', line ' + (si + 1)" />
                        </div></div>
                      </div>
                      <div class="cell">
                        <span class="cell__cap" aria-hidden="true">%</span>
                        <div class="field"><div class="field__control">
                          <app-money-input formControlName="pct" currency="" [decimals]="2" [max]="100" (input)="onStreamPct(inv, s)"
                            [ariaLabel]="'Stream percent, investor ' + (i + 1) + ', line ' + (si + 1)" />
                        </div></div>
                      </div>
                      <button appBtn type="button" size="sm" variant="ghost" icon="x" [disabled]="inv.controls.streams.length <= 1"
                              [attr.aria-label]="'Remove stream line ' + (si + 1)" (click)="removeStream(inv, si)"></button>
                    </div>
                  }
                  <div class="add-row">
                    <button appBtn type="button" size="sm" icon="plus" (click)="addStream(inv)">Add a stream</button>
                    <button appBtn type="button" size="sm" [disabled]="!streamGap(inv)" (click)="fillRemainder(inv)">Allocate remainder</button>
                  </div>
                </div>

                <h4 class="investor__section">Payment details</h4>
                <app-field label="Payment reference"><input type="text" formControlName="paymentReference" placeholder="Transfer or receipt no." /></app-field>
                @if (kind() === 'equity') {
                  <app-field label="Bank" hint="From Settings">
                    <app-select formControlName="bankAccount">
                      <option value="">Choose</option>
                      @for (t of bankAccounts(); track t) {
                        <option [value]="t">{{ t }}</option>
                      }
                    </app-select>
                  </app-field>
                }
                <app-field label="Payment against"><input type="text" formControlName="paymentAgainst" placeholder="Agreement or invoice no." /></app-field>
                <app-field label="Payment issued on"><input type="date" formControlName="issueDate" /></app-field>
                <app-field label="Paid by"><input type="text" formControlName="paidBy" /></app-field>
                <app-field label="Received by"><input type="text" formControlName="receivedBy" /></app-field>
                <app-field [label]="isLoan() ? 'Repayment due date' : 'Expected return date'" hint="Optional. A reminder, nothing posts">
                  <input type="date" formControlName="expectedReturnDate" />
                </app-field>
                @if (isCheque(inv)) {
                  <app-field label="Cheque number" [required]="true" [error]="chequeGap(inv, 'chequeNo') ? 'Enter the cheque number' : null">
                    <input type="text" formControlName="chequeNo" />
                  </app-field>
                  <app-field label="Clearance date" [required]="true" hint="Counts as cash once it clears"
                             [error]="chequeGap(inv, 'clearanceDate') ? 'Enter the clearance date' : null">
                    <input type="date" formControlName="clearanceDate" />
                  </app-field>
                }
                <app-field label="Payment proof" [wide]="true"><app-file-input formControlName="proof" label="Attach proof" /></app-field>
              </div>
            </div>
          }
        </div>

        @if (shared()) {
          <div class="add-row">
            <button appBtn type="button" size="sm" icon="plus" [disabled]="investors.length >= 20" (click)="addInvestor()">Add another investor</button>
            <span class="sum" [attr.data-bad]="totalGap() ? '' : null">{{ totalText() }}</span>
          </div>
        } @else {
          <span class="sum sum--line">Total {{ money(summary().allocated) }}</span>
        }

        @if (kind() !== 'equity') {
          <h4 class="investor__section">{{ kind() === 'loan' ? 'Loan terms' : 'Advance terms' }}</h4>
        }
        @if (kind() === 'loan') {
          <app-field label="Loan tenure">
            <app-select formControlName="tenure">
              <option value="">Choose</option>
              @for (t of tenures(); track t) {
                <option [value]="t">{{ t }}</option>
              }
            </app-select>
          </app-field>
          <app-field label="Repayment plan">
            <app-select formControlName="repaymentPlan">
              <option value="">Choose</option>
              @for (t of plans(); track t) {
                <option [value]="t">{{ t }}</option>
              }
            </app-select>
          </app-field>
          @if (showFrequency()) {
            <app-field label="Repayment frequency">
              <app-select formControlName="repaymentFrequency">
                <option value="">Choose</option>
                @for (t of frequencies(); track t) {
                  <option [value]="t">{{ t }}</option>
                }
              </app-select>
            </app-field>
          }
          @if (instalments(); as n) {
            <div class="notice field--wide" data-tone="info">
              <strong>{{ n.count }} instalments</strong> · {{ n.tenure }} months ÷ every {{ n.every }} {{ n.every === 1 ? 'month' : 'months' }}
            </div>
          }
          <app-field label="Annual markup %" hint="0 for an interest-free loan. Markup is booked when it is paid">
            <app-money-input formControlName="markupPct" currency="" [decimals]="2" [max]="100" />
          </app-field>
        }
        @if (kind() === 'advance') {
          <app-field label="Advance direction" [required]="true">
            <app-select formControlName="direction">
              <option value="in">Partner → Zen Foods</option>
              <option value="out">Zen Foods → Partner</option>
            </app-select>
          </app-field>
          <app-field label="Advance purpose">
            <app-select formControlName="purpose">
              <option value="">Choose</option>
              @for (t of purposes(); track t) {
                <option [value]="t">{{ t }}</option>
              }
            </app-select>
          </app-field>
          <app-field label="Settlement method">
            <app-select formControlName="settlementMethod">
              <option value="">Choose</option>
              @for (t of settlements(); track t) {
                <option [value]="t">{{ t }}</option>
              }
            </app-select>
          </app-field>
          <app-field label="Linked invoice / PO" hint="Optional"><input type="text" formControlName="linkedReference" placeholder="Invoice, PO or activity" /></app-field>
        }
        @if (kind() !== 'equity') {
          <app-field [label]="paidOut() ? 'Paying account' : 'Receiving account'" hint="Which bank or cash account. From Settings">
            <app-select formControlName="bankAccount">
              <option value="">Choose</option>
              @for (t of bankAccounts(); track t) {
                <option [value]="t">{{ t }}</option>
              }
            </app-select>
          </app-field>
        }

        <app-field label="Terms" [wide]="true"><app-rich-text formControlName="note" [max]="2000" placeholder="Optional. Return, profit share, repayment" /></app-field>
        <app-field label="Agreement" [wide]="true" hint="Optional. One agreement serves every investor">
          <app-file-input formControlName="agreement" label="Upload agreement" />
        </app-field>
      </form>
      <ng-container offcanvasFooter>
        <button appBtn type="button" (click)="oc.requestClose()">Cancel</button>
        <button appBtn variant="primary" type="submit" [attr.form]="formId" icon="check" [loading]="busy()">Record capital</button>
      </ng-container>
    </app-offcanvas>
  `,
})
export class CapitalInjectionForm extends FormModal {
  /** the streams offered as "invested against", with their type */
  readonly streams = input<{ name: string; type: string }[]>([]);
  /** the accounts that can invest: people (Settings), manufacturers and distributors */
  readonly accounts = input<InvestorAccount[]>([]);
  readonly formId = 'form-capital-injection';
  protected money = fmtMoney;
  private store = inject(SettingsStore);
  protected methods = this.store.paymentMethods;
  /** the types of funding from Settings (Equity, Shareholder Loan, Partner Advance ...) */
  protected fundingTypes = this.store.capitalSourceEntries;
  protected people = computed(() => this.accounts().filter((a) => a.type === 'Person'));
  protected manufacturers = computed(() => this.accounts().filter((a) => a.type === 'Manufacturer'));
  protected distributors = computed(() => this.accounts().filter((a) => a.type === 'Distributor'));
  protected key = accountKey;
  protected streamOptions = computed(() => this.streams());
  protected streamNames = computed(() => this.streams().map((s) => s.name));
  private fin = inject(FinanceApi);
  private nfb = this.fb.nonNullable;

  // the choices of the loan and advance terms come from Settings
  protected tenures = this.store.loanTenures;
  protected plans = this.store.repayPlans;
  protected frequencies = this.store.repayFrequencies;
  protected purposes = this.store.advancePurposes;
  protected settlements = this.store.settlementMethods;
  protected bankAccounts = this.store.bankAccounts;

  readonly form = this.nfb.group({
    funding: ['Equity'],
    mode: ['solo' as 'solo' | 'shared'],
    total: [0],
    // loan terms
    tenure: [''],
    repaymentPlan: [''],
    repaymentFrequency: [''],
    markupPct: [0],
    // advance terms
    direction: ['in' as 'in' | 'out'],
    purpose: [''],
    settlementMethod: [''],
    linkedReference: [''],
    // every type
    bankAccount: [''],
    note: [''],
    agreement: [null as AttachmentMeta | null],
    investors: this.nfb.array<InvestorForm>([]),
  });

  protected get investors() {
    return this.form.controls.investors;
  }

  private value = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });
  protected shared = computed(() => this.value().mode === 'shared');
  /** equity, a loan, or an advance: what the chosen type of funding is (from its switches in Settings) */
  protected kind = computed<'equity' | 'loan' | 'advance'>(() => {
    const s = this.fundingTypes().find((x) => x.code === this.value().funding);
    return !s?.flags['liability'] ? 'equity' : s.flags['advance'] ? 'advance' : 'loan';
  });
  /** a loan or an advance is money to pay back: its date is a repayment date, not an expected return */
  protected isLoan = computed(() => this.kind() !== 'equity');
  /** an advance the company pays out to a partner */
  protected paidOut = computed(() => this.kind() === 'advance' && this.value().direction === 'out');
  /** a loan repaid in installments has a frequency */
  protected showFrequency = computed(() => /install/i.test(this.value().repaymentPlan ?? ''));
  /** tenure months ÷ months between instalments, when both are fixed in Settings */
  protected instalments = computed(() => {
    const v = this.value();
    if (!this.showFrequency()) return null;
    const tenure = this.store.monthsOf('LOAN_TENURE', v.tenure);
    const every = this.store.monthsOf('REPAY_FREQUENCY', v.repaymentFrequency);
    return tenure && every ? { tenure, every, count: Math.ceil(tenure / every) } : null;
  });
  protected summary = computed(() => {
    const v = this.value();
    const allocated = round2((v.investors ?? []).reduce((n, i) => n + (Number(i?.amount) || 0), 0));
    return { allocated, total: this.shared() ? round2(Number(v.total) || 0) : allocated };
  });
  /** shared: how much of the total is not placed on an investor yet (negative = too much) */
  protected totalGap = computed(() => {
    const s = this.summary();
    const gap = round2(s.total - s.allocated);
    return Math.abs(gap) > SLACK ? gap : 0;
  });

  protected reset() {
    const codes = this.fundingTypes().map((s) => s.code);
    this.form.reset({
      funding: codes.includes('Equity') ? 'Equity' : codes[0] ?? 'Equity', mode: 'solo', total: 0,
      tenure: '', repaymentPlan: '', repaymentFrequency: '', markupPct: 0,
      direction: 'in', purpose: '', settlementMethod: '', linkedReference: '', bankAccount: '',
      note: '', agreement: null,
    });
    this.investors.clear();
    this.addInvestor();
  }

  // ───────────── investors ─────────────

  protected addInvestor() {
    this.investors.push(investorGroup(this.nfb, this.streamNames()[0] ?? ''));
    this.form.markAsDirty();
  }

  /** an account that another investor of this injection already uses cannot be picked twice */
  protected taken(inv: InvestorForm, key: string) {
    return this.investors.controls.some((o) => o !== inv && o.controls.account.value === key);
  }

  protected removeInvestor(i: number) {
    this.investors.removeAt(i);
    this.form.markAsDirty();
  }

  /** solo has one investor; shared starts with two */
  protected onMode() {
    if (this.form.controls.mode.value === 'solo') {
      while (this.investors.length > 1) this.investors.removeAt(this.investors.length - 1);
      const inv = this.investors.at(0);
      inv.controls.by.setValue('amount');
    } else {
      while (this.investors.length < 2) this.addInvestor();
    }
  }

  protected bad(inv: InvestorForm, name: 'account' | 'amount') {
    const c = inv.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  protected isCheque(inv: InvestorForm) {
    return isChequeMethod(inv.controls.paymentSource.value);
  }

  protected chequeGap(inv: InvestorForm, name: 'chequeNo' | 'clearanceDate') {
    const c = inv.controls[name];
    return this.isCheque(inv) && !c.value.trim() && (c.touched || c.dirty || this.form.touched);
  }

  // ───────────── amount <-> percent ─────────────
  // The shared total is what percents are of. Whichever of amount / percent was typed last is kept exact;
  // the other is worked out from it, also when the total or the investor's amount changes.

  protected onTotal() {
    const total = Number(this.form.controls.total.value) || 0;
    for (const inv of this.investors.controls) this.fromBasis(inv, total);
  }

  protected onAmount(inv: InvestorForm) {
    inv.controls.by.setValue('amount');
    this.fromBasis(inv, Number(this.form.controls.total.value) || 0);
  }

  protected onPct(inv: InvestorForm) {
    inv.controls.by.setValue('pct');
    this.fromBasis(inv, Number(this.form.controls.total.value) || 0);
  }

  private fromBasis(inv: InvestorForm, total: number) {
    if (this.shared()) {
      if (inv.controls.by.value === 'pct') inv.controls.amount.setValue(round2((total * (Number(inv.controls.pct.value) || 0)) / 100));
      else inv.controls.pct.setValue(total > 0 ? round3(((Number(inv.controls.amount.value) || 0) / total) * 100) : 0);
    }
    this.refreshStreams(inv);
  }

  // ───────────── streams ─────────────

  protected addStream(inv: InvestorForm) {
    const base = Number(inv.controls.amount.value) || 0;
    const left = Math.max(0, round2(base - this.streamSum(inv)));
    const unused = this.streamNames().find((n) => !inv.controls.streams.controls.some((s) => s.controls.stream.value === n)) ?? '';
    inv.controls.streams.push(streamGroup(this.nfb, unused, left, base > 0 ? round3((left / base) * 100) : 0, 'amount'));
  }

  protected removeStream(inv: InvestorForm, i: number) {
    inv.controls.streams.removeAt(i);
    this.form.updateValueAndValidity();
  }

  protected onStreamAmount(inv: InvestorForm, s: StreamForm) {
    s.controls.by.setValue('amount');
    const base = Number(inv.controls.amount.value) || 0;
    s.controls.pct.setValue(base > 0 ? round3(((Number(s.controls.amount.value) || 0) / base) * 100) : 0);
  }

  protected onStreamPct(inv: InvestorForm, s: StreamForm) {
    s.controls.by.setValue('pct');
    s.controls.amount.setValue(round2(((Number(inv.controls.amount.value) || 0) * (Number(s.controls.pct.value) || 0)) / 100));
  }

  /** the investor's amount changed: keep each stream's own basis exact and recompute the other number */
  private refreshStreams(inv: InvestorForm) {
    const base = Number(inv.controls.amount.value) || 0;
    for (const s of inv.controls.streams.controls) {
      if (s.controls.by.value === 'pct') s.controls.amount.setValue(round2((base * (Number(s.controls.pct.value) || 0)) / 100));
      else s.controls.pct.setValue(base > 0 ? round3(((Number(s.controls.amount.value) || 0) / base) * 100) : 0);
    }
  }

  private streamSum(inv: InvestorForm) {
    return round2(inv.controls.streams.controls.reduce((n, s) => n + (Number(s.controls.amount.value) || 0), 0));
  }

  /** amount of the investment not placed on a stream yet (negative = too much); 0 when it adds up */
  protected streamGap(inv: InvestorForm) {
    this.value(); // re-read on every change of the form
    const gap = round2((Number(inv.controls.amount.value) || 0) - this.streamSum(inv));
    return Math.abs(gap) > SLACK ? gap : 0;
  }

  /** put what is left (or take what is too much) on the last stream line, so the streams add up to the amount */
  protected fillRemainder(inv: InvestorForm) {
    const gap = this.streamGap(inv);
    const rows = inv.controls.streams.controls;
    if (!gap || !rows.length) return;
    const last = rows[rows.length - 1];
    last.controls.amount.setValue(Math.max(0, round2((Number(last.controls.amount.value) || 0) + gap)));
    this.onStreamAmount(inv, last);
    this.form.markAsDirty();
  }

  /** a stream amount never goes over the investor's amount (no cap while that is still empty) */
  protected amountMax(inv: InvestorForm): number | null {
    const base = Number(inv.controls.amount.value) || 0;
    return base > 0 ? base : null;
  }

  /** an investor never puts in more than the total of a shared investment */
  protected investorMax(): number | null {
    const total = Number(this.form.controls.total.value) || 0;
    return this.shared() && total > 0 ? total : null;
  }

  protected streamText(inv: InvestorForm): string {
    const gap = this.streamGap(inv);
    return gap ? `${fmtMoney(Math.abs(gap))} ${gap > 0 ? 'left to place' : 'too much'}` : 'Fully placed.';
  }

  protected totalText(): string {
    const gap = this.totalGap();
    const s = this.summary();
    return `Added up ${fmtMoney(s.allocated)} of ${fmtMoney(s.total)}` + (gap ? ` · ${fmtMoney(Math.abs(gap))} ${gap > 0 ? 'left to place' : 'too much'}` : ' · matches.');
  }

  protected usedElsewhere(inv: InvestorForm, current: StreamForm, name: string) {
    return inv.controls.streams.controls.some((s) => s !== current && s.controls.stream.value === name);
  }

  // ───────────── save ─────────────

  /** the first thing wrong that the field rules cannot show, or null */
  private problem(): string | null {
    const v = this.form.getRawValue();
    if (v.mode === 'shared') {
      if (v.investors.length < 2) return 'Add at least two investors for a shared investment.';
      if (!(Number(v.total) > 0)) return 'Enter the total amount of the shared investment.';
      if (this.totalGap()) return `The investors add up to ${fmtMoney(this.summary().allocated)} but the total is ${fmtMoney(this.summary().total)}.`;
    }
    for (const [n, inv] of this.investors.controls.entries()) {
      const say = (msg: string) => (v.mode === 'shared' ? `Investor ${n + 1}: ${msg}` : msg);
      if (this.streamGap(inv)) return say(`The streams must add up to ${fmtMoney(Number(inv.controls.amount.value))} (${fmtMoney(Math.abs(this.streamGap(inv)))} ${this.streamGap(inv) > 0 ? 'left to place' : 'too much'}).`);
      if (inv.controls.streams.controls.some((s) => !s.controls.stream.value)) return say('Choose a stream on every line.');
      if (this.isCheque(inv)) {
        if (!inv.controls.chequeNo.value.trim()) return say('Enter the cheque number.');
        if (!inv.controls.clearanceDate.value) return say('Enter the cheque clearance date.');
        if (inv.controls.clearanceDate.value < inv.controls.date.value) return say('The cheque cannot clear before the investment date.');
      }
      const back = inv.controls.expectedReturnDate.value;
      if (back && back < inv.controls.date.value) return say('The expected return date cannot be before the investment date.');
    }
    return null;
  }

  protected override submit() {
    this.form.markAllAsTouched();
    const p = this.problem();
    if (p) {
      this.error.set(p);
      return;
    }
    super.submit();
  }

  protected request() {
    const v = this.form.getRawValue();
    const kind = this.kind();
    // only the terms of the chosen type are sent: equity has none, a loan has loan terms, an advance has advance terms
    const terms =
      kind === 'loan'
        ? { tenure: v.tenure, repaymentPlan: v.repaymentPlan, repaymentFrequency: this.showFrequency() ? v.repaymentFrequency : '', markupPct: Number(v.markupPct) || 0 }
        : kind === 'advance'
          ? { direction: v.direction, purpose: v.purpose, settlementMethod: v.settlementMethod, linkedReference: v.linkedReference.trim() }
          : {};
    return this.fin.saveCapital({
      funding: v.funding,
      ...terms,
      bankAccount: kind === 'equity' ? '' : v.bankAccount,
      note: v.note.trim() || undefined,
      investors: v.investors.map((i) => {
        const cheque = isChequeMethod(i.paymentSource);
        const at = i.account.indexOf(':');
        return {
          partyType: i.account.slice(0, at) as InvestorType, partyId: i.account.slice(at + 1), amount: i.amount, date: i.date, paymentSource: i.paymentSource,
          paymentReference: i.paymentReference, bankAccount: kind === 'equity' ? i.bankAccount || undefined : undefined, paymentAgainst: i.paymentAgainst, paidBy: i.paidBy, receivedBy: i.receivedBy,
          issueDate: i.issueDate || undefined, expectedReturnDate: i.expectedReturnDate || undefined,
          chequeNo: cheque ? i.chequeNo : undefined, clearanceDate: cheque ? i.clearanceDate : undefined,
          proofId: i.proof?.id, agreementId: v.agreement?.id,
          streams: i.streams.map((s) => ({ stream: s.stream, amount: s.amount })),
        };
      }),
    });
  }

  protected successMessage() {
    const v = this.form.getRawValue();
    const cheques = v.investors.filter((i) => isChequeMethod(i.paymentSource)).length;
    const base = v.investors.length > 1 ? `Shared investment recorded for ${v.investors.length} investors.` : 'Capital injection recorded.';
    return cheques ? `${base} ${cheques > 1 ? 'Cheques count' : 'The cheque counts'} as cash once cleared.` : `${base} Cash is updated.`;
  }
}
