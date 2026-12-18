import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { SettingsStore } from '../../core/settings.store';
import { Tone, fmtDate } from '../../shared/format';
import { DataTable, RowAction, RowActionEvent, Select, SelectOption, TableColumn, ToastService } from '../../ui';
import { Distributor } from '../ops/models';
import { invoiceState, openDistOrderInvoice } from '../portal/order-invoice';
import { PortalApi } from '../portal/portal.api';
import { OrderMoney } from '../portal/portal.models';
import { IssueInvoiceForm } from './issue-invoice-form';

/**
 * Distribution > Invoices to distributors (client, 2026-12-18: the manufacturer can raise its invoice, the company
 * could not). Every distributor order with what it comes to, what was paid and what is left. Once goods arrive
 * Distribution issues Zen Foods' invoice (the distributor may ask for it); payment falls due the payment-terms days
 * after the invoice date, and the Days column counts them. Before that the button prints a pro-forma.
 */
@Component({
  selector: 'app-distributor-bills-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Select, IssueInvoiceForm],
  template: `
    <div class="card" data-flush>
      <div class="card__head">
        <div><h2>Invoices to distributors</h2><p>Issue Zen Foods' invoice once goods arrive; payment is due the payment-terms days after it</p></div>
        <app-select class="bills__pick" [options]="options()" [value]="picked()" (valueChange)="picked.set($any($event) || '')"
          [clearable]="false" placeholder="All distributors" ariaLabel="Distributor" />
      </div>
      <div class="card__body">
        <app-data-table keepOrder [columns]="columns" [rows]="rows()" [actions]="actions" [loading]="loading()"
          [error]="error()" searchPlaceholder="Search orders" emptyTitle="No distributor orders yet"
          emptyText="Orders distributors place appear here." (retry)="changed.emit()" (action)="onAction($event)" />
      </div>
    </div>
    <app-issue-invoice [(open)]="issueOpen" [order]="issuing()" [distributor]="nameOf(issuing()?.distributorId)" (saved)="changed.emit()" />
  `,
  styles: `.bills__pick { min-inline-size: 16rem; }`,
})
export class DistributorBillsPanel {
  private api = inject(PortalApi);
  private store = inject(SettingsStore);
  private toast = inject(ToastService);

  readonly distributors = input<Distributor[]>([]);
  /** every distributor's order money (Distribution reads it once for the page) */
  readonly money = input<OrderMoney[]>([]);
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly changed = output<void>();

  /** '' = all distributors */
  protected picked = signal('');
  protected options = computed<SelectOption<string>[]>(() => [
    { value: '', label: 'All distributors' },
    ...this.distributors().map((d) => ({ value: d.id, label: d.name, sub: d.region })),
  ]);
  protected rows = computed(() => this.money()
    .filter((o) => o.state !== 'Cancelled' && (!this.picked() || o.distributorId === this.picked()))
    // to invoice (asked first), then the oldest due date
    .sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || b.date.localeCompare(a.date)));
  protected nameOf = (id?: string) => this.distributors().find((d) => d.id === id)?.name ?? '';

  protected issueOpen = signal(false);
  protected issuing = signal<OrderMoney | null>(null);

  protected columns: TableColumn<OrderMoney>[] = [
    { id: 'order', label: 'Order / distributor', kind: 'title', value: (o) => o.orderRef, sub: (o) => [this.nameOf(o.distributorId), o.products.join(', ')].filter(Boolean).join(' · ') },
    {
      id: 'status', label: 'Goods', kind: 'tag', priority: 2,
      value: (o) => o.state.replace('Part received', 'Part delivered').replace(/^Received$/, 'Delivered'),
      tone: (o): Tone => (o.state === 'Received' ? 'success' : o.state === 'Acceptance pending' ? 'warning' : 'info'),
      sub: (o) => (o.receivedDate ? `Received ${fmtDate(o.receivedDate)}` : null),
    },
    {
      id: 'invoice', label: 'Invoice / days', kind: 'tag', value: (o) => invoiceState(o).label, tone: (o) => invoiceState(o).tone, sub: (o) => invoiceState(o).sub,
      sortValue: (o) => o.daysLeft ?? 9999,
      tip: () => 'Days since the invoice date of the payment terms, and what is left (counted from the day goods arrived while no invoice is issued).',
    },
    { id: 'amount', label: 'Amount', kind: 'money', value: (o) => (o.receivedContainers > 0 ? o.amount : o.orderedValue), sub: (o) => (o.receivedContainers > 0 ? null : 'Pro-forma') },
    {
      id: 'paid', label: 'Paid', kind: 'money', value: (o) => o.paid, priority: 2,
      valueTone: (o) => (o.balance <= 0.01 && o.receivedContainers > 0 ? 'success' : o.paid > 0 ? 'warning' : null),
    },
    { id: 'balance', label: 'Balance', kind: 'money', value: (o) => (o.receivedContainers > 0 ? o.balance : Math.max(0, o.orderedValue - o.paid)), valueTone: (o) => (o.overdue ? 'danger' : null) },
    { id: 'due', label: 'Due', kind: 'text', value: (o) => (o.dueDate ? fmtDate(o.dueDate) : '—'), sortValue: (o) => o.dueDate ?? '', priority: 2 },
  ];
  protected actions = (o: OrderMoney): RowAction[] => [
    ...(o.receivedContainers > 0 && !o.invoiceRef ? [{ id: 'issue', label: 'Issue invoice', tone: 'success' as const }] : []),
    { id: 'print', label: o.invoiceRef ? 'Invoice / PDF' : o.receivedContainers > 0 ? 'Draft invoice / PDF' : 'Pro-forma / PDF' },
  ];

  protected onAction(e: RowActionEvent<OrderMoney>) {
    if (e.id === 'issue') {
      this.issuing.set(e.row);
      this.issueOpen.set(true);
      return;
    }
    const d = this.distributors().find((x) => x.id === e.row.distributorId);
    openDistOrderInvoice(this.api, this.toast, e.row, { name: d?.name ?? 'Distributor', region: d?.region }, this.store.settings()?.companyName ?? '');
  }
}

/** asked for, then still to invoice, then the rest */
const rank = (o: OrderMoney) => (o.receivedContainers > 0 && !o.invoiceRef ? (o.invoiceAsked ? 0 : 1) : 2);
