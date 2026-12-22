import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { errorText } from '../../shared/errors';
import { Tone, docDate, subLine, fmtDate, fmtMoney, fmtNumber, productLabel, qtyLabel } from '../../shared/format';
import { Btn, ConfirmService, DataTable, RowAction, RowActionEvent, TableColumn, ToastService } from '../../ui';
import { Distributor, Manufacturer, Product } from '../ops/models';
import { AcceptOrderForm, OrderReasonForm, OrderStageForm, OrderTimeline } from './answer-forms';
import { OrderMoney } from '../portal/portal.models';
import { invoiceState } from '../portal/order-invoice';
import { FactoryApi, ORDER_TONE, OrderRow, PaymentRequest, Position, ProductionOrder, groupOrders, groupTotals, orderRef, orderState } from './factory.api';
import { PaymentRequestForm } from './request-forms';
import { Observable } from 'rxjs';
import { ProductionOrderForm } from './order-form';
import { printVoucher } from '../../shared/print';
import { orderVoucher } from './vouchers';

type OrderView = 'all' | 'draft' | 'hold' | 'accepted' | 'delivered' | 'rejected' | 'cancelled';

/**
 * The production orders table with every action on it, used by both sides:
 * - `company` (Manufacturing page): place, edit, send and delete orders; staff may also answer for a
 *   manufacturer that does not use its portal.
 * - `factory` (manufacturer portal): accept or reject an order and report each production step.
 */
@Component({
  selector: 'app-orders-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Btn, DataTable, ProductionOrderForm, AcceptOrderForm, OrderReasonForm, OrderStageForm, OrderTimeline, PaymentRequestForm],
  template: `
    <div class="card" data-flush>
      <div class="card__head">
        <div>
          <h2>{{ heading() ?? (mode() === 'company' ? 'Production orders' : 'Orders from Zen Foods') }}</h2>
          <p>{{ subtitle() ?? (mode() === 'company'
            ? 'Containers ordered from manufacturers: sent, accepted and in production'
            : 'Accept or reject each order, then report every production step') }}</p>
        </div>
        @if (mode() === 'company' && canPlace()) {
          <button appBtn variant="primary" icon="plus" (click)="openNew()">New production order</button>
        }
      </div>
      <div class="card__body">
        <div class="status-chips" role="group" aria-label="Show orders by status">
          @for (c of chips(); track c.id) {
            <button type="button" class="status-chip" [attr.data-tone]="c.count ? c.tone : null" [attr.aria-pressed]="view() === c.id"
                    [attr.title]="c.hint" (click)="view.set(c.id)">
              {{ c.label }} <span class="status-chip__count">{{ c.count }}</span>
            </button>
          }
        </div>
        <app-data-table [columns]="columns()" [rows]="shown()" [actions]="actions" [loading]="loading()" [error]="error()"
          [stamp]="mode() === 'company'" [known]="rows().length"
          searchPlaceholder="Search orders" [emptyTitle]="mode() === 'company' ? 'No production orders yet' : 'No orders yet'"
          [emptyText]="mode() === 'company' ? 'Place the first order with a manufacturer.' : 'Orders from Zen Foods appear here.'"
          (retry)="changed.emit()" (action)="onAction($event)" />
      </div>
    </div>

    <app-production-order-form [(open)]="formOpen" [order]="editing()" [products]="products()" [manufacturers]="manufacturers()"
      [distributors]="distributors()" (saved)="changed.emit()" />
    <app-accept-order-form [(open)]="acceptOpen" [order]="current()" [group]="current()?.group ?? []" (saved)="changed.emit()" />
    <app-order-stage-form [(open)]="stageOpen" [order]="current()" [group]="current()?.group ?? []" [stages]="stages()" (saved)="changed.emit()" />
    <app-order-reason-form [(open)]="reasonOpen" [order]="current()" [heading]="reason().heading" [actionLabel]="reason().action"
      [hint]="reason().hint" [run]="reason().run" [done]="reason().done" (saved)="changed.emit()" />
    <app-order-timeline [(open)]="timelineOpen" [order]="current()" />
    @if (mode() === 'factory') {
      <app-payment-request-form [(open)]="invoiceOpen" [rows]="position()?.rows ?? []" [manufacturer]="manufacturer()" [orderId]="invoiceFor()" kind="Balance" (saved)="changed.emit()" />
    }
  `,
})
export class OrdersPanel {
  private api = inject(FactoryApi);
  private confirm = inject(ConfirmService);
  private toast = inject(ToastService);

  readonly mode = input<'company' | 'factory'>('company');
  readonly orders = input<ProductionOrder[]>([]);
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly products = input<Product[]>([]);
  readonly manufacturers = input<Manufacturer[]>([]);
  readonly distributors = input<Distributor[]>([]);
  /** the production steps, in order (Settings list) */
  readonly stages = input<string[]>([]);
  /** may place and change orders (company staff) */
  readonly canPlace = input(false);
  /** may accept, reject and report progress (the manufacturer, or staff acting for it) */
  readonly canAnswer = input(false);
  /** manufacturer portal: its invoices and payment position, so an order row can raise a payment request */
  readonly requests = input<PaymentRequest[]>([]);
  readonly position = input<Position | null>(null);
  readonly manufacturer = input<Manufacturer | null>(null);
  /** card title and line under it, when the page shows a part of the orders (Distribution: distributor orders) */
  readonly heading = input<string>();
  readonly subtitle = input<string>();
  /** something changed: reload */
  readonly changed = output<void>();
  /**
   * Distribution > Distributor orders: the money on each distributor order. When given, the list shows Zen Foods'
   * invoice with the day count, and its row buttons (Issue invoice, Invoice / PDF, Pro-forma) go to `bill`.
   */
  readonly money = input<OrderMoney[] | null>(null);
  readonly bill = output<{ id: 'issue' | 'print'; money: OrderMoney }>();
  private moneyMap = computed(() => new Map((this.money() ?? []).map((m) => [`${m.distributorId}|${m.orderRef}`, m])));
  protected moneyOf = (o: OrderRow) => (o.distributorId ? this.moneyMap().get(`${o.distributorId}|${o.groupRef ?? o.refNo}`) : undefined);
  protected invoiceOpen = signal(false);
  protected invoiceFor = signal<string | null>(null);
  /** the first line of the order that left the factory and still has something to ask for */
  private invoiceLine = (o: OrderRow) => o.group.find((x) => {
    const row = this.position()?.rows.find((r) => r.orderId === x.id);
    return (x.readyContainers != null || x.shippedContainers > 0) && !!row && row.toInvoice > 0.01;
  }) ?? null;

  protected formOpen = signal(false);
  protected acceptOpen = signal(false);
  protected stageOpen = signal(false);
  protected reasonOpen = signal(false);
  protected timelineOpen = signal(false);
  protected editing = signal<ProductionOrder | null>(null);
  protected current = signal<OrderRow | null>(null);
  /** one row per combined order (a distributor order of several products is one order here) */
  protected rows = computed(() => groupOrders(this.orders()));

  /** the status chip that is on: all orders, or one stage of them */
  protected view = signal<OrderView>('all');
  /**
   * Where an order stands, for the chips: on hold until the manufacturer answers, accepted while it is made and on its
   * way, delivered once every container arrived (client, 2026-12-18: "show counts: on hold, accepted or not").
   */
  protected viewOf = (o: OrderRow): OrderView => {
    switch (o.status) {
      case 'Draft': return 'draft';
      case 'Sent': return 'hold';
      case 'Rejected': return 'rejected';
      case 'Cancelled': return 'cancelled';
      default: return o.group.every((x) => (x.receivedContainers ?? 0) >= x.containers) ? 'delivered' : 'accepted';
    }
  };
  protected chips = computed(() => {
    const rows = this.rows();
    const n = (v: OrderView) => rows.filter((o) => this.viewOf(o) === v).length;
    const factory = this.mode() === 'factory';
    const all: { id: OrderView; label: string; hint: string; tone: Tone; count: number; always?: boolean }[] = [
      { id: 'all', label: 'All', hint: 'Every order', tone: 'neutral', count: rows.length, always: true },
      { id: 'draft', label: 'Drafts', hint: 'Not sent to the manufacturer yet', tone: 'neutral', count: n('draft') },
      { id: 'hold', label: factory ? 'To accept' : 'On hold', hint: 'Sent, waiting for the manufacturer to accept or reject', tone: 'warning', count: n('hold'), always: true },
      { id: 'accepted', label: 'Accepted', hint: 'Accepted: in production or on the way', tone: 'info', count: n('accepted'), always: true },
      { id: 'delivered', label: 'Delivered', hint: 'Every container arrived', tone: 'success', count: n('delivered') },
      { id: 'rejected', label: 'Rejected', hint: 'The manufacturer declined', tone: 'danger', count: n('rejected'), always: true },
      { id: 'cancelled', label: 'Cancelled', hint: 'Cancelled by Zen Foods', tone: 'neutral', count: n('cancelled') },
    ];
    // the chip that is on stays visible even when it empties
    return all.filter((c) => c.always || c.count > 0 || c.id === this.view());
  });
  protected shown = computed(() => (this.view() === 'all' ? this.rows() : this.rows().filter((o) => this.viewOf(o) === this.view())));
  protected reason = signal<{ heading: string; action: string; hint: string; done: string; run: ((r: string) => Observable<unknown>) | undefined }>({
    heading: '', action: '', hint: '', done: '', run: undefined,
  });

  protected columns = computed<TableColumn<OrderRow>[]>(() => [
    {
      // the manufacturer is not told who the goods are for
      id: 'order', label: this.mode() === 'company' ? 'Order / Deliver to' : 'Product', kind: 'title',
      value: (o) => (o.group.length > 1 ? `${o.group.length} products` : productLabel(o.product)),
      sub: (o) => subLine(o.group.length > 1 ? o.group.map((x) => x.product.name).join(', ') : null, this.mode() === 'company' ? destination(o) : null),
    },
    {
      id: 'ref', label: 'Order no. / quantity', kind: 'mono', value: (o) => orderRef(o), sortValue: (o) => o.date,
      sub: (o) => {
        const t = groupTotals(o);
        return subLine(docDate(o), o.group.length > 1 ? o.group.map((x) => x.refNo).join(', ') : null,
          o.group.length > 1 ? `${fmtNumber(t.containers)} containers · ${fmtNumber(t.bundles)} bundles`
            : qtyLabel(o.containers, o.bundles, o.containerUnit ?? o.product.containerUnit), `${fmtNumber(t.packets)} packets`);
      },
    },
    this.mode() === 'company'
      ? { id: 'who', label: 'Manufacturer', priority: 2, value: (o) => o.manufacturer.name, sub: (o) => (o.dueDate ? `due ${fmtDate(o.dueDate)}` : null) }
      : { id: 'who', label: 'Due date', priority: 2, value: (o) => (o.dueDate ? fmtDate(o.dueDate) : 'No date'), sortValue: (o) => o.dueDate ?? '' },
    { id: 'value', label: 'Order value', kind: 'money', value: (o) => groupTotals(o).value, sub: (o) => `Advance ${o.advancePct}% · ${fmtMoney(groupTotals(o).advance)}`,
      // with the distributor invoice column beside it this folds on a laptop: the margin column shows the same amount as "Out"
      priority: this.money() ? 3 : 2 },
    ...(this.mode() === 'company' ? [{
      id: 'margin', label: 'Margin', kind: 'money' as const, priority: 2 as const,
      value: (o: OrderRow) => groupTotals(o).margin,
      valueTone: (o: OrderRow): Tone => ((groupTotals(o).margin ?? 0) < 0 ? 'danger' : 'success'),
      sub: (o: OrderRow) => {
        const t = groupTotals(o);
        return t.inflow === null ? null : `In ${fmtMoney(t.inflow)} · Out ${fmtMoney(t.value)}`;
      },
      tip: () => 'Inflow: what the distributor pays for these goods (its price on the day the order was sent). Outflow: what the manufacturer is paid. Margin = inflow − outflow.',
    }] : []),
    ...(this.money() ? [{
      id: 'bill', label: 'Invoice / days', kind: 'tag' as const,
      value: (o: OrderRow) => { const m = this.moneyOf(o); return m ? invoiceState(m).label : '—'; },
      tone: (o: OrderRow): Tone => { const m = this.moneyOf(o); return m ? invoiceState(m).tone : 'neutral'; },
      sub: (o: OrderRow) => { const m = this.moneyOf(o); return m ? invoiceState(m).sub : null; },
      sortValue: (o: OrderRow) => this.moneyOf(o)?.daysLeft ?? 9999,
      tip: () => "Zen Foods' invoice to the distributor. Days: since the invoice date (since the goods arrived while it is not issued) of the payment terms, and what is left.",
    }] : []),
    ...(this.mode() === 'factory' ? [{
      id: 'invoice', label: 'Invoice', kind: 'tag' as const,
      value: (o: OrderRow) => this.invoiceOf(o).label, tone: (o: OrderRow) => this.invoiceOf(o).tone,
      sub: (o: OrderRow) => this.invoiceOf(o).sub, sortValue: (o: OrderRow) => this.invoiceOf(o).label,
    }] : []),
    {
      id: 'status', label: 'Progress', kind: 'tag', value: (o) => orderState(o), tone: (o) => (o.overdue ? 'danger' : ORDER_TONE[o.status]),
      meter: (o) => this.progressOf(o)?.share ?? null,
      valueTone: (o) => (this.progressOf(o)?.share === 1 ? 'success' : 'info'),
      sub: (o) => subLine(this.progressOf(o)?.text ?? null,
        o.overdue ? `Late · due ${fmtDate(o.dueDate!)}` : this.mode() === 'company' && o.readyDate ? `Ready by ${fmtDate(o.readyDate)}` : null),
    },
  ]);

  /** step x of y on the way Sent > Accepted > each production step > Left the factory > Arrived (null for drafts and closed orders) */
  protected progressOf(o: OrderRow): { share: number; text: string } | null {
    if (o.status !== 'Sent' && o.status !== 'Accepted') return null;
    const stages = this.stages();
    const total = stages.length + 4;
    let step = 1;
    if (o.status === 'Accepted') {
      step = 2 + (o.stage ? stages.indexOf(o.stage) + 1 : 0);
      if (o.shippedContainers > 0) step = stages.length + 3;
      if (o.containers > 0 && o.receivedContainers >= o.containers) step = total;
    }
    return { share: step / total, text: `Step ${step} of ${total}` };
  }

  /** manufacturer portal: where its invoices on the order stand (Zen Foods' signing steps are not shown to it) */
  protected invoiceOf(o: OrderRow): { label: string; tone: Tone; sub: string | null } {
    const ids = new Set(o.group.map((x) => x.id));
    const list = this.requests().filter((r) => ids.has(r.orderId) && r.status === 'Submitted');
    if (!list.length) return { label: 'Not invoiced', tone: 'neutral', sub: null };
    const amount = list.reduce((n, r) => n + r.amount, 0);
    const paid = list.reduce((n, r) => n + r.paid, 0);
    const refs = list.map((r) => r.refNo).join(', ');
    // everything invoiced so far is paid; the order is only "Paid" once nothing is left on it (an advance alone is not)
    const left = (this.position()?.rows ?? []).filter((r) => ids.has(r.orderId)).reduce((n, r) => n + r.toPay, 0);
    if (paid >= amount - 0.01) {
      return left > 0.01 ? { label: 'Part paid', tone: 'info', sub: `${refs} · ${fmtMoney(paid)} paid · ${fmtMoney(left)} to come` }
        : { label: 'Paid', tone: 'success', sub: `${refs} · ${fmtMoney(paid)}` };
    }
    const late = list.some((r) => r.paid < r.amount - 0.01 && !!r.dueDate && r.dueDate.slice(0, 10) < new Date().toISOString().slice(0, 10));
    if (paid > 0) return { label: 'Part paid', tone: late ? 'danger' : 'warning', sub: `${refs} · ${fmtMoney(amount - paid)} left` };
    return { label: late ? 'Payment late' : 'Waiting for Zen Foods', tone: late ? 'danger' : 'warning', sub: `${refs} · ${fmtMoney(amount)}` };
  }

  protected actions = (o: OrderRow): RowAction[] => {
    const list: RowAction[] = [];
    const company = this.mode() === 'company';
    if (company && this.canPlace() && o.status === 'Draft') {
      list.push({ id: 'send', label: 'Send to manufacturer', tone: 'success' }, { id: 'edit', label: 'Edit' }, { id: 'delete', label: 'Delete', tone: 'danger' });
    }
    if (this.canAnswer() && o.group.every((x) => x.status === 'Sent')) {
      list.push({ id: 'accept', label: company ? 'Accept for manufacturer' : 'Accept order', tone: 'success' }, { id: 'reject', label: company ? 'Reject for manufacturer' : 'Reject order', tone: 'danger' });
    }
    // until it is dispatched: the last step opens the Ready to Dispatch form
    // (an order whose goods already left the factory, e.g. shipped before Ready to dispatch existed, is done)
    if (this.canAnswer() && o.group.every((x) => x.status === 'Accepted') && o.group.some((x) => x.readyContainers == null && x.shippedContainers < x.containers)) {
      const last = this.stages()[this.stages().length - 1];
      list.push({ id: 'stage', label: o.stage === last ? 'Ready to dispatch' : 'Report progress', tone: o.stage === last ? 'success' : undefined });
    }
    // after Ready to dispatch: ask Zen Foods to pay (the invoice), straight from the order
    if (!company && this.canAnswer() && this.invoiceLine(o)) list.push({ id: 'invoice', label: 'Payment request', tone: 'success' });
    const m = this.moneyOf(o);
    if (m && m.state !== 'Cancelled') {
      if (m.receivedContainers > 0 && !m.invoiceRef) list.push({ id: 'bill-issue', label: 'Issue invoice', tone: 'success' });
      list.push({ id: 'bill-print', label: m.invoiceRef ? 'Invoice / PDF' : m.receivedContainers > 0 ? 'Draft invoice / PDF' : 'Pro-forma / PDF' });
    }
    list.push({ id: 'view', label: 'View order and timeline' }, { id: 'print', label: 'Voucher' });
    return list;
  };

  /** open the form for a new order (also used by page buttons) */
  openNew() {
    this.editing.set(null);
    this.formOpen.set(true);
  }

  protected async onAction(e: RowActionEvent<OrderRow>) {
    const o = e.row;
    this.current.set(o);
    if (e.id === 'bill-issue' || e.id === 'bill-print') {
      const m = this.moneyOf(o);
      if (m) this.bill.emit({ id: e.id === 'bill-issue' ? 'issue' : 'print', money: m });
      return;
    }
    switch (e.id) {
      case 'edit':
        this.editing.set(o);
        this.formOpen.set(true);
        return;
      case 'view':
        this.timelineOpen.set(true);
        return;
      case 'print':
        printVoucher(orderVoucher(o));
        return;
      case 'accept':
        this.acceptOpen.set(true);
        return;
      case 'stage':
        this.stageOpen.set(true);
        return;
      case 'invoice':
        this.invoiceFor.set(this.invoiceLine(o)?.id ?? null);
        this.invoiceOpen.set(true);
        return;
      case 'reject':
        this.reason.set({
          heading: `Reject ${orderRef(o)}`, action: 'Reject order', hint: this.mode() === 'company' ? 'Recorded as the manufacturer\'s answer' : 'Zen Foods sees this',
          done: 'Order rejected.', run: (r) => this.api.rejectGroup(o.group.map((x) => x.id), r),
        });
        this.reasonOpen.set(true);
        return;
      case 'send': {
        const ok = await this.confirm.ask({
          title: `Send ${o.refNo} to ${o.manufacturer.name}?`,
          message: `${fmtNumber(o.containers)} container${o.containers > 1 ? 's' : ''} of ${o.product.sku} for ${fmtMoney(o.value)}, ${o.advancePct}% advance. A sent order can no longer be edited.`,
          confirmLabel: 'Send order',
        });
        if (!ok) return;
        this.api.send(o.id).subscribe({
          next: () => { this.toast.success('Order sent. The manufacturer sees it in its portal.'); this.changed.emit(); },
          error: (err) => this.toast.error(errorText(err)),
        });
        return;
      }
      case 'delete': {
        const ok = await this.confirm.ask({
          title: `Delete draft ${o.refNo}?`, message: 'This draft order will be removed. This cannot be undone.', confirmLabel: 'Delete draft', tone: 'danger',
        });
        if (!ok) return;
        this.api.remove(o.id).subscribe({
          next: () => { this.toast.success('Draft deleted.'); this.changed.emit(); },
          error: (err) => this.toast.error(errorText(err)),
        });
      }
    }
  }
}

/** where the containers go */
const destination = (o: ProductionOrder) => (o.destination === 'Warehouse' ? 'Zen Foods warehouse' : o.distributor?.name ?? 'a distributor');
