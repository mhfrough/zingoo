import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { of } from 'rxjs';
import { SettingsStore } from '../../core/settings.store';
import { errorText } from '../../shared/errors';
import { fmtDate, Tone } from '../../shared/format';
import { printVoucher } from '../../shared/print';
import { DataTable, RowAction, RowActionEvent, Select, SelectOption, TableColumn, ToastService } from '../../ui';
import { Distributor } from '../ops/models';
import { distributorOrderInvoice } from '../portal/order-invoice';
import { PortalApi } from '../portal/portal.api';
import { OrderMoney } from '../portal/portal.models';

/**
 * Distribution > Invoices to distributors: Zen Foods' invoice to a distributor for each of its orders (client,
 * 2026-12-18: the manufacturer can raise its invoice, the company could not). Pick a distributor; every order shows
 * what it comes to, what was paid and what is left, and Invoice prints it (a pro-forma before the goods arrive).
 */
@Component({
  selector: 'app-distributor-bills-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Select],
  template: `
    <div class="card" data-flush>
      <div class="card__head">
        <div><h2>Invoices to distributors</h2><p>Zen Foods' invoice for each order: a pro-forma until the goods arrive, then the invoice with payments and balance</p></div>
        <app-select class="bills__pick" [options]="options()" [value]="picked()" (valueChange)="picked.set($any($event))"
          [clearable]="false" placeholder="Pick a distributor" ariaLabel="Distributor" />
      </div>
      <div class="card__body">
        <app-data-table keepOrder [columns]="columns" [rows]="rows()" [actions]="actions" [loading]="money.isLoading()"
          [error]="money.error() ? 'The server did not answer.' : null" searchPlaceholder="Search orders"
          [emptyTitle]="picked() ? 'No orders yet' : 'Pick a distributor'"
          [emptyText]="picked() ? 'Orders this distributor places appear here.' : 'Its orders and invoices appear here.'"
          (retry)="money.reload()" (action)="onAction($event)" />
      </div>
    </div>
  `,
  styles: `.bills__pick { min-inline-size: 16rem; }`,
})
export class DistributorBillsPanel {
  private api = inject(PortalApi);
  private store = inject(SettingsStore);
  private toast = inject(ToastService);

  readonly distributors = input<Distributor[]>([]);
  /** bumps when the page reloads */
  readonly tick = input(0);

  protected picked = signal<string | null>(null);
  protected options = computed<SelectOption<string>[]>(() =>
    this.distributors().map((d) => ({ value: d.id, label: d.name, sub: d.region })));
  protected money = rxResource({
    params: () => ({ d: this.picked(), t: this.tick() }),
    stream: ({ params }) => (params.d ? this.api.orderMoney(params.d) : of([] as OrderMoney[])),
  });
  protected rows = computed(() => (this.money.hasValue() ? this.money.value() : []).filter((o) => o.state !== 'Cancelled'));

  constructor() {
    // the first distributor is picked when the list arrives
    effect(() => {
      const list = this.distributors();
      if (!this.picked() && list.length) this.picked.set(list[0].id);
    });
  }

  protected columns: TableColumn<OrderMoney>[] = [
    { id: 'order', label: 'Order', kind: 'title', value: (o) => o.orderRef, sub: (o) => o.products.join(', ') },
    { id: 'date', label: 'Date', kind: 'date', value: (o) => o.date, priority: 2 },
    {
      id: 'status', label: 'Status', kind: 'tag',
      value: (o) => o.state.replace('Part received', 'Part delivered').replace(/^Received$/, 'Delivered'),
      tone: (o): Tone => (o.state === 'Received' ? 'success' : o.state === 'Acceptance pending' ? 'warning' : 'info'),
      sub: (o) => (o.receivedDate ? `Received ${fmtDate(o.receivedDate)}` : null),
    },
    { id: 'amount', label: 'Amount', kind: 'money', value: (o) => (o.receivedContainers > 0 ? o.amount : o.orderedValue), sub: (o) => (o.receivedContainers > 0 ? null : 'Pro-forma') },
    {
      id: 'paid', label: 'Paid', kind: 'money', value: (o) => o.paid, priority: 2,
      valueTone: (o) => (o.balance <= 0.01 && o.receivedContainers > 0 ? 'success' : o.paid > 0 ? 'warning' : null),
    },
    { id: 'balance', label: 'Balance', kind: 'money', value: (o) => (o.receivedContainers > 0 ? o.balance : Math.max(0, o.orderedValue - o.paid)), valueTone: (o) => (o.overdue ? 'danger' : null) },
    {
      id: 'due', label: 'Due', kind: 'text', value: (o) => (o.dueDate ? fmtDate(o.dueDate) : '—'), sortValue: (o) => o.dueDate ?? '',
      sub: (o) => (o.overdue ? 'Overdue' : null), priority: 2,
    },
  ];
  protected actions = (o: OrderMoney): RowAction[] => [
    { id: 'invoice', label: o.receivedContainers > 0 ? 'Invoice / PDF' : 'Pro-forma / PDF', tone: 'success' },
  ];

  protected onAction(e: RowActionEvent<OrderMoney>) {
    const o = e.row;
    const d = this.distributors().find((x) => x.id === this.picked());
    if (!d) return;
    this.api.orderLedger(o.orderRef, d.id).subscribe({
      next: ({ entries }) => printVoucher(distributorOrderInvoice(o, entries, d, this.store.settings()?.companyName ?? 'Zen Foods')),
      error: (err) => this.toast.error(errorText(err)),
    });
  }
}
