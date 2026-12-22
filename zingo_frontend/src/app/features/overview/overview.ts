import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { docDate, subLine, Tone, fmtAmount, fmtDate, fmtMoney, fmtNumber, productLabel } from '../../shared/format';
import { Btn, DataTable, EmptyState, IconComponent, Kpi, PageHeader, TableColumn, Tag } from '../../ui';
import { Alert, Dashboard } from '../ops/models';
import { OpsApi } from '../ops/ops.api';
import { FactoryApi } from '../factory/factory.api';
import { Chain } from './chain';
import { SettingsStore } from '../../core/settings.store';
import { ManufacturerForm } from '../settings/manufacturer-form';

type LatestOrder = Dashboard['latestOrders'][number];

/** where a distributor order stands: waiting for Zingo, with the manufacturer, in production, declined */
const latestState = (o: LatestOrder): [string, Tone] => {
  const p = o.productionOrder;
  if (!p) return o.status === 'Requested' ? ['Waiting', 'warning'] : [o.status, o.status === 'Rejected' ? 'danger' : 'neutral'];
  if (p.status === 'Sent') return ['Acceptance pending', 'warning'];
  if (p.status === 'Accepted') {
    if (p.containers && p.received >= p.containers) return ['Delivered', 'success'];
    if (p.received) return [`Part delivered ${p.received}/${p.containers}`, 'info'];
    if (p.shipped) return ['On the way', 'warning'];
    return [p.stage ?? 'In production', 'info'];
  }
  if (p.status === 'Rejected') return ['Manufacturer declined', 'danger'];
  if (p.status === 'Cancelled') return ['Cancelled', 'danger'];
  return [p.status, 'neutral'];
};

const ALERT_ICON = {
  approval: 'lock', stock: 'boxes', order: 'truck', batch: 'factory', cheque: 'banknote', return: 'clock',
  production: 'factory', payment: 'banknote', delivery: 'truck', sellout: 'clock', invoice: 'receipt', receivable: 'wallet',
} as const;

@Component({
  selector: 'app-overview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Btn, DataTable, EmptyState, IconComponent, Kpi, PageHeader, Tag, Chain, ManufacturerForm],
  templateUrl: './overview.html',
  styleUrl: './overview.css',
})
export class Overview {
  private api = inject(OpsApi);
  protected auth = inject(AuthService);

  protected data = rxResource({ stream: () => this.api.dashboard() });
  /** live figures of investor -> company -> manufacturer -> distributor -> customer */
  private factory = inject(FactoryApi);
  /** the earlier sales-order flow is switched on in Settings */
  private store = inject(SettingsStore);
  protected legacy = computed(() => !!this.store.settings()?.salesOrdersEnabled);
  protected chain = rxResource({ stream: () => this.factory.chain() });

  protected d = computed(() => this.data.value());
  /** Admin: add a manufacturer here (the same form as Settings & Data) */
  protected manufacturerOpen = signal(false);
  protected alerts = computed(() => this.d()?.alerts.slice(0, 6) ?? []);
  /** gross profit in words: the two sides of the delivered goods, or what is still to come while nothing arrived */
  protected grossFoot = computed(() => {
    const t = this.d()?.trade;
    if (!t) return '';
    const parts = [`Distributors ${fmtAmount(t.distributorAmount)} - manufacturers ${fmtAmount(t.manufacturerAmount)}`];
    if (Math.abs(t.otherProfit) > 0.01) parts.push(`other ${fmtAmount(t.otherProfit)}`);
    if (Math.abs(t.expectedProfit) > 0.01) parts.push(`${fmtAmount(t.expectedProfit)} more when open orders arrive`);
    return parts.join(' · ');
  });
  protected oweColumns: TableColumn<Dashboard['manufacturers']['rows'][number]>[] = [
    { id: 'order', label: 'Order', kind: 'title', value: (r) => r.manufacturer, sub: (r) => `${r.refNo} · ${r.sku}` },
    { id: 'value', label: 'Order value', kind: 'money', value: (r) => r.value, sub: (r) => `Invoiced ${fmtAmount(r.requested)}`, priority: 2 },
    { id: 'paid', label: 'Paid', kind: 'money', value: (r) => r.paid, priority: 2 },
    { id: 'toPay', label: 'Still to pay', kind: 'money', value: (r) => r.toPay },
  ];
  /** the totals of every accepted order, not only the rows shown */
  protected oweTotals = computed(() => {
    const t = this.d()?.manufacturers?.totals;
    return t ? { order: 'All orders', value: fmtAmount(t.value), paid: fmtAmount(t.paid), toPay: fmtAmount(t.toPay) } : undefined;
  });
  protected raisedPct = computed(() => {
    const d = this.d();
    return d ? Math.min(100, Math.round((d.capitalRaised / Math.max(1, d.capitalTarget)) * 100)) : 0;
  });

  protected money = fmtMoney;
  protected amount = fmtAmount;
  protected number = fmtNumber;
  protected alertIcon = (a: Alert) => ALERT_ICON[a.kind];

  protected orderColumns: TableColumn<LatestOrder>[] = [
    { id: 'order', label: 'Order / Distributor', kind: 'title', value: (o) => productLabel(o), sub: (o) => o.distributor },
    { id: 'ref', label: 'Order no. / bundles', kind: 'mono', value: (o) => o.refNo, sub: (o) => subLine(docDate(o), `${fmtNumber(o.cartons)} bundles`), priority: 2 },
    { id: 'mfr', label: 'Manufacturer', value: (o) => o.productionOrder?.manufacturer ?? '-', sub: (o) => o.productionOrder?.refNo ?? null, priority: 2 },
    { id: 'sale', label: 'Distributor pays', kind: 'money', value: (o) => o.productionOrder?.money?.sale ?? null },
    {
      id: 'cost', label: 'Manufacturer invoice', kind: 'money',
      value: (o) => (o.productionOrder?.money ? o.productionOrder.money.invoiced : null),
      sub: (o) => {
        const m = o.productionOrder?.money;
        return m ? subLine(`of ${fmtAmount(m.cost)}`, m.paid > 0 ? `paid ${fmtAmount(m.paid)}` : null) : null;
      },
    },
    { id: 'margin', label: 'Margin', kind: 'money', priority: 3, value: (o) => (o.productionOrder?.money ? o.productionOrder.money.sale - o.productionOrder.money.cost : null) },
    {
      id: 'status', label: 'Status', kind: 'tag', value: (o) => latestState(o)[0], tone: (o) => latestState(o)[1],
      sub: (o) => (o.productionOrder?.readyDate ? `Ready ${fmtDate(o.productionOrder.readyDate)}` : null),
    },
  ];
}
