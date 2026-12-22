import { recall, remember } from '../../shared/remember';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { of } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { NotificationCenter } from '../../layout/notification-center';
import { Tone, docDate, fmtMoney, fmtNumber, productLabel, subLine } from '../../shared/format';
import { Attention, AttentionItem, Btn, DataTable, Kpi, TableColumn, PageHeader, SelectOption, TabItem, TabPanel, Tabs, ViewAs } from '../../ui';
import { OpsApi } from '../ops/ops.api';
import { FactoryApi, ORDER_TONE, OrderRow, groupOrders, groupTotals, orderRef, orderState } from './factory.api';
import { OrdersPanel } from './orders-panel';
import { RequestsPanel } from './requests-panel';
import { ShipmentsPanel } from './shipments-panel';
import { DeliveryClaimsPanel } from './delivery-claims-panel';
import { MfrStatement } from './trail-panel';
import { ORDER_AUDIENCE } from './order-detail';

/**
 * Manufacturer portal. A Manufacturer login sees only its own orders: it accepts or rejects each one and reports
 * every production step, and Zen Foods sees the progress at once. Staff open the same page to look at (or answer
 * for) any manufacturer.
 */
@Component({
  selector: 'app-factory',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // staff on this page see the order panel as the manufacturer does
  providers: [{ provide: ORDER_AUDIENCE, useValue: 'Manufacturer' }],
  imports: [Attention, Btn, DataTable, Kpi, PageHeader, ViewAs, Tabs, TabPanel, OrdersPanel, RequestsPanel, ShipmentsPanel, DeliveryClaimsPanel, MfrStatement],
  styles: `
    .terms {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
      gap: var(--space-3) var(--space-5);
      margin: 0;

      & dt {
        font-size: var(--text-xs);
        color: var(--text-3);
      }

      & dd {
        margin: var(--space-1) 0 0;
      }
    }

  `,
  template: `
    <app-page-header eyebrow="Zingoo · Manufacturer portal" [title]="profile.value()?.manufacturer?.name ?? 'Manufacturer portal'"
      description="Orders from Zen Foods: accept or reject them, then report each production step." />

    <div class="stack">
      @if (!isManufacturer()) {
        <app-view-as kind="Manufacturer" icon="factory" [options]="manufacturerOptions()"
          [value]="picked() ?? profile.value()?.manufacturer?.id" (valueChange)="pickManufacturer($event)" />
      }

      <app-tabs [tabs]="tabs()" [(active)]="tab" ariaLabel="Manufacturer portal sections">
        <ng-template appTabPanel="dashboard">
          <div class="stack" data-empty-last>
            <div class="grid-auto">
              <app-kpi label="Waiting for your answer" [value]="num(profile.value()?.waiting ?? 0)" icon="clock" tone="warning" foot="Accept or reject" />
              <app-kpi label="In production" [value]="num(profile.value()?.inProduction ?? 0)" icon="factory" tone="info"
                [foot]="num(profile.value()?.containersInProduction ?? 0) + ' containers'" />
              <app-kpi label="Completed orders" [value]="num(completed().length)" icon="check" tone="success"
                [foot]="num(completedContainers()) + ' containers dispatched'" />
              <app-kpi label="Payments received" [value]="money(position.value()?.totals?.paid ?? 0)" icon="coins" tone="success"
                [foot]="'Still to receive ' + money(position.value()?.totals?.toPay ?? 0)" />
              <app-kpi label="Invoices sent" [value]="num(invoices().length)" icon="file" tone="accent"
                [foot]="money(invoicedAmount()) + ' invoiced'" />
            </div>
            <section class="stack" aria-labelledby="mfr-attention">
              <h2 id="mfr-attention" class="section-title">Needs attention</h2>
              <app-attention [items]="attention()" (go)="tab.set($event)" />
            </section>
            <!-- the latest orders with what was invoiced and paid on each (client, 2026-12-21) -->
            <div class="card" data-flush>
              <div class="card__head">
                <div><h2>Recent orders</h2><p>What each order comes to, what you invoiced and what Zen Foods paid</p></div>
                <button appBtn size="sm" icon="arrow-right" (click)="tab.set('orders')">All orders</button>
              </div>
              <div class="card__body">
                <app-data-table [columns]="recentColumns" [rows]="recentOrders()" [loading]="orders.isLoading() || position.isLoading()" [searchable]="false" [stamp]="false"
                  emptyTitle="No orders yet" emptyText="Orders from Zen Foods appear here." />
              </div>
            </div>
          </div>
        </ng-template>
        <ng-template appTabPanel="orders">
          <app-orders-panel mode="factory" [orders]="visibleOrders()" [loading]="orders.isLoading()"
            [error]="orders.error() ? 'The server did not answer.' : null" [stages]="profile.value()?.stages ?? []"
            [canAnswer]="canAnswer()" [requests]="requests.value() ?? []" [position]="position.value() ?? null"
            [manufacturer]="profile.value()?.manufacturer ?? null" (changed)="reload()" />
        </ng-template>
        <ng-template appTabPanel="deliveries">
          <app-shipments-panel mode="factory" [shipments]="shipments.value() ?? []" [orders]="orders.value() ?? []"
            [loading]="shipments.isLoading()" [error]="shipments.error() ? 'The server did not answer.' : null"
            [canShip]="canAnswer()" (changed)="reload()" />
        </ng-template>
        <ng-template appTabPanel="claims">
          <app-delivery-claims-panel mode="factory" [manufacturerId]="isManufacturer() ? null : (profile.value()?.manufacturer?.id ?? null)"
            [tick]="tick()" [canDecide]="canAnswer()" (changed)="reload()" />
        </ng-template>
        <ng-template appTabPanel="payments">
          <app-requests-panel mode="factory" [requests]="requests.value() ?? []" [position]="position.value() ?? null"
            [loading]="requests.isLoading()" [error]="requests.error() ? 'The server did not answer.' : null"
            [manufacturer]="profile.value()?.manufacturer ?? null" [canRequest]="canAnswer()" (changed)="reload()" />
        </ng-template>
        <ng-template appTabPanel="statement">
          <app-mfr-statement [rows]="statement.value()?.entries ?? []" [loading]="statement.isLoading()" />
        </ng-template>
      </app-tabs>
    </div>
  `,
})
export class Factory {
  private api = inject(FactoryApi);
  private ops = inject(OpsApi);
  private auth = inject(AuthService);

  protected isManufacturer = computed(() => this.auth.user()?.role === 'Manufacturer');
  /** the manufacturer itself, or staff who may write production data */
  protected canAnswer = computed(() => this.isManufacturer() || this.auth.can('manufacturing'));

  protected tick = signal(0);
  /** staff: the manufacturer picked in the selector (empty = the first one); kept in this browser */
  protected picked = signal<string | null>(recall('factory-manufacturer'));

  protected pickManufacturer(id: string | null | undefined) {
    this.picked.set(id ?? null);
    remember('factory-manufacturer', id);
  }

  protected profile = rxResource({
    params: () => ({ t: this.tick(), m: this.picked() }),
    stream: ({ params }) => this.api.profile(params.m ?? undefined),
  });
  protected orders = rxResource({
    params: () => ({ t: this.tick(), m: this.profile.value()?.manufacturer?.id }),
    stream: ({ params }) => (params.m ? this.api.orders(params.m) : of([])),
  });
  protected shipments = rxResource({
    params: () => ({ t: this.tick(), m: this.profile.value()?.manufacturer?.id }),
    stream: ({ params }) => (params.m ? this.api.shipments({ manufacturerId: params.m }) : of([])),
  });
  protected statement = rxResource({
    params: () => ({ t: this.tick(), m: this.profile.value()?.manufacturer?.id }),
    stream: ({ params }) => (params.m ? this.api.statement(params.m) : of(null)),
  });
  protected requests = rxResource({
    params: () => ({ t: this.tick(), m: this.profile.value()?.manufacturer?.id }),
    stream: ({ params }) => (params.m ? this.api.requests(params.m) : of([])),
  });
  protected position = rxResource({
    params: () => ({ t: this.tick(), m: this.profile.value()?.manufacturer?.id }),
    stream: ({ params }) => (params.m ? this.api.position(params.m) : of(null)),
  });
  /** what the manufacturer sees: never the company's drafts (staff looking at the portal see the same) */
  protected visibleOrders = computed(() => (this.orders.value() ?? []).filter((o) => o.status !== 'Draft'));
  private manufacturers = rxResource({
    params: () => (this.isManufacturer() ? undefined : true),
    stream: () => this.ops.manufacturers(),
  });
  protected manufacturerOptions = computed<SelectOption<string>[]>(() =>
    (this.manufacturers.value() ?? []).map((m) => ({ value: m.id, label: m.name, sub: m.poc || m.contact || undefined })));

  constructor() {
    // someone else changed something here (the bell's read saw it): read the lists again
    effect(() => {
      if (this.center.changes()) untracked(() => this.reload());
    });
    // staff: the pending-actions sidebar shows what the chosen manufacturer has to do
    const center = this.center;
    effect(() => {
      const id = this.profile.value()?.manufacturer?.id;
      if (id && !this.isManufacturer()) untracked(() => center.lookAt({ manufacturerId: id }));
    });
    inject(DestroyRef).onDestroy(() => center.lookAt(null));
  }

  protected num = fmtNumber;
  protected money = fmtMoney;

  // ───────── counters and sections ─────────
  /** orders whose goods all left the factory (Ready to dispatch done, or everything delivered) */
  protected completed = computed(() => this.visibleOrders().filter((o) => o.status === 'Accepted'
    && ((o.readyContainers != null && o.shippedContainers >= o.readyContainers) || o.receivedContainers >= o.containers)));
  protected completedContainers = computed(() => this.completed().reduce((n, o) => n + (o.shippedContainers || o.receivedContainers), 0));
  /** invoices (payment requests) sent to Zen Foods; rejected and withdrawn ones do not count */
  protected invoices = computed(() => (this.requests.value() ?? []).filter((r) => r.status === 'Submitted'));
  /** the latest orders, one row per order, with the money on each (from the same position as Invoices & payments) */
  protected recentOrders = computed(() => groupOrders(this.visibleOrders()).slice(0, 6));
  private moneyOf(o: OrderRow) {
    const ids = new Set(o.group.map((x) => x.id));
    const rows = (this.position.value()?.rows ?? []).filter((r) => ids.has(r.orderId));
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
    return { invoiced: sum((r) => r.requested), paid: sum((r) => r.paid), left: sum((r) => r.toPay) };
  }
  protected recentColumns: TableColumn<OrderRow>[] = [
    { id: 'order', label: 'Order', kind: 'title', value: (o) => (o.group.length > 1 ? `${o.group.length} products` : productLabel(o.product)), sub: (o) => subLine(orderRef(o), docDate(o)) },
    { id: 'value', label: 'Order value', kind: 'money', value: (o) => groupTotals(o).value },
    { id: 'invoiced', label: 'Invoice amount', kind: 'money', value: (o) => this.moneyOf(o).invoiced, sub: (o) => (o.status === 'Accepted' && !this.moneyOf(o).invoiced ? 'Not invoiced yet' : null) },
    { id: 'paid', label: 'Paid', kind: 'money', priority: 2, value: (o) => this.moneyOf(o).paid, valueTone: (o): Tone | null => (this.moneyOf(o).paid <= 0 ? null : this.moneyOf(o).left > 0.01 ? 'warning' : 'success') },
    { id: 'left', label: 'Still to receive', kind: 'money', value: (o) => this.moneyOf(o).left },
    { id: 'status', label: 'Progress', kind: 'tag', value: (o) => orderState(o), tone: (o) => (o.overdue ? 'danger' : ORDER_TONE[o.status]) },
  ];
  protected invoicedAmount = computed(() => this.invoices().reduce((n, r) => n + Number(r.amount), 0));
  private center = inject(NotificationCenter);
  /** the sections; a tab's number is what waits there (the manufacturer's own, or for staff the chosen one's) */
  protected tab = signal('dashboard');
  protected tabs = computed<TabItem[]>(() => {
    const n = (id: string) => this.center.portalTab('factory', id, this.isManufacturer());
    return [
      { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
      { id: 'orders', label: 'Orders', icon: 'package', count: n('orders') },
      { id: 'payments', label: 'Invoices & payments', icon: 'banknote', count: n('payments') },
      { id: 'deliveries', label: 'Deliveries', icon: 'truck', count: n('deliveries') },
      { id: 'claims', label: 'Faulty goods claims', icon: 'alert', count: n('claims') },
      { id: 'statement', label: 'Statement', icon: 'file' },
    ];
  });
  /** what waits for the manufacturer, and the tab where it is done */
  protected attention = computed<AttentionItem[]>(() => {
    const orders = this.visibleOrders();
    const toReport = orders.filter((o) => o.status === 'Accepted' && o.readyContainers == null && !o.shippedContainers).length;
    // dispatched goods not yet fully invoiced
    const toInvoice = (this.position.value()?.rows ?? []).filter((r) => {
      const o = orders.find((x) => x.id === r.orderId);
      return !!o && (o.readyContainers != null || o.shippedContainers > 0) && r.toInvoice > 0.01;
    }).length;
    const unpaid = this.invoices().filter((r) => r.paid < r.amount - 0.01).length;
    return [
      { label: 'Orders to accept', hint: 'Accept or reject each one', count: this.profile.value()?.waiting ?? 0, icon: 'clock', tone: 'warning', go: 'orders' },
      { label: 'Progress to report', hint: 'In production, not yet dispatched', count: toReport, icon: 'factory', tone: 'info', go: 'orders' },
      { label: 'Orders to invoice', hint: 'Dispatched, not yet fully invoiced', count: toInvoice, icon: 'file', tone: 'accent', go: 'orders' },
      { label: 'Invoices waiting for payment', hint: 'Sent to Zen Foods, not fully paid', count: unpaid, icon: 'banknote', tone: 'warning', go: 'payments' },
    ];
  });

  protected reload() {
    this.tick.update((n) => n + 1);
  }
}
