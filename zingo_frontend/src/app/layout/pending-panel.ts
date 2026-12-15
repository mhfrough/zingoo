import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, inject, input, output, signal } from '@angular/core';
import { NAV } from '../portal.config';
import { fmtDate } from '../shared/format';
import { IconComponent, IconName, Offcanvas, Tag } from '../ui';
import { NotificationCenter, PendingItem } from './notification-center';

interface Group {
  key: string;
  label: string;
  icon: IconName;
  items: PendingItem[];
  /** items behind "Show more" */
  hidden: number;
}

/** the partner portals are one page each: their items are grouped by tab instead */
const PORTAL_TABS: Record<string, [label: string, icon: IconName]> = {
  'factory-portal/orders': ['Orders', 'package'],
  'factory-portal/payments': ['Invoices & payments', 'banknote'],
  'factory-portal/deliveries': ['Deliveries', 'truck'],
  'factory-portal/claims': ['Faulty goods claims', 'alert'],
  'partner-portal/dashboard': ['Payments due', 'banknote'],
  'partner-portal/stock': ['Deliveries & stock', 'boxes'],
  'partner-portal/cargo': ['Cargo & damage', 'truck'],
  'partner-portal/desk': ['Distributor requests', 'handshake'],
};
const ORDER = [...Object.keys(PORTAL_TABS), ...NAV.map((n) => n.path)];

/** rows shown per page before "Show more" */
const FIRST = 5;
const DOCK_KEY = 'zg-actions-docked';

/**
 * The pending-actions sidebar: every decision waiting on this login, grouped by the page it is made on, each one a
 * button that goes to the record and opens its form. The open page's own items come first; the other pages and what
 * waits on someone else are folded below. Staff on a partner's portal see what that partner has to do at the top.
 * On a wide screen (1536px up) it is a docked column that can be folded away; otherwise a notch on the right edge with
 * the count opens it as a panel. Styles: styles/components/pending.css.
 */
@Component({
  selector: 'app-pending-panel',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, NgTemplateOutlet, Offcanvas, Tag],
  host: { class: 'pending no-print', '[attr.data-docked]': "docked() ? '' : null" },
  template: `
    @if (docked()) {
      <aside class="pending__dock" aria-labelledby="pending-title">
        <header class="pending__head">
          <h2 id="pending-title">Pending actions</h2>
          @if (count()) { <span class="pending__count" [attr.data-late]="late() ? '' : null">{{ count() }}</span> }
          <button type="button" class="btn btn-icon" data-variant="ghost" data-size="sm" aria-label="Hide pending actions" title="Hide"
                  (click)="setDock(false)">
            <app-icon name="chevrons-right" [size]="16" />
          </button>
        </header>
        <div class="pending__body scroll-shadow"><ng-container [ngTemplateOutlet]="list" /></div>
      </aside>
    } @else {
      <button type="button" class="pending__notch" [attr.data-late]="late() ? '' : null" [attr.data-empty]="count() ? null : ''"
              [attr.aria-label]="notchLabel()" [title]="notchLabel()" [attr.aria-expanded]="open()" (click)="show()">
        <app-icon name="inbox" [size]="16" />
        @if (count()) { <span>{{ count() > 99 ? '99+' : count() }}</span> }
      </button>
      <app-offcanvas [(open)]="open" title="Pending actions" [subtitle]="subtitle()">
        <ng-container [ngTemplateOutlet]="list" />
      </app-offcanvas>
    }

    <ng-template #list>
      @if (emptyNote(); as note) { <p class="pending__none">{{ note }}</p> }
      @for (g of here(); track g.key) {
        <ng-container [ngTemplateOutlet]="group" [ngTemplateOutletContext]="{ $implicit: g }" />
      }
      @if (othersHere(); as g) {
        <ng-container [ngTemplateOutlet]="group" [ngTemplateOutletContext]="{ $implicit: g }" />
      }
      @if (page() === 'overview' || !elsewhere().length) {
        @for (g of elsewhere(); track g.key) {
          <ng-container [ngTemplateOutlet]="group" [ngTemplateOutletContext]="{ $implicit: g }" />
        }
      } @else {
        <details class="pending__fold" [open]="!here().length">
          <summary><app-icon name="chevron-right" [size]="14" /> Other pages <span>{{ elsewhereCount() }}</span></summary>
          @for (g of elsewhere(); track g.key) {
            <ng-container [ngTemplateOutlet]="group" [ngTemplateOutletContext]="{ $implicit: g }" />
          }
        </details>
      }
      @if (!here().length && !elsewhere().length && !emptyNote()) {
        <div class="pending__empty">
          @switch (center.state()) {
            @case ('loading') { <p>Loading…</p> }
            @case ('error') {
              <p>Could not load pending actions.</p>
              <button type="button" class="btn" data-size="sm" (click)="center.refresh()">Try again</button>
            }
            @default { <p>Nothing is waiting on you.</p> }
          }
        </div>
      }

      @if (others().length) {
        <details class="pending__fold">
          <summary><app-icon name="chevron-right" [size]="14" /> Waiting on others{{ othersHere() ? ', other pages' : '' }} <span>{{ others().length }}</span></summary>
          <ul>
            @for (i of others(); track i.kind + i.refNo + i.title) {
              <li><ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: i }" /></li>
            }
          </ul>
        </details>
      }
    </ng-template>

    <ng-template #group let-g>
      <section class="pending__group">
        <h3><app-icon [name]="g.icon" [size]="14" /> {{ g.label }} <span>{{ g.items.length + g.hidden }}</span></h3>
        <ul>
          @for (i of g.items; track i.kind + i.refNo + i.title) {
            <li><ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: i }" /></li>
          }
        </ul>
        @if (g.hidden) {
          <button type="button" class="pending__more" (click)="showAll(g.key)">Show {{ g.hidden }} more</button>
        }
      </section>
    </ng-template>

    <ng-template #card let-i>
      <button type="button" class="pending__item" (click)="pick(i)">
        <span class="pending__ref">{{ i.kind }} <b>{{ i.refNo }}</b></span>
        <span class="pending__title">{{ i.title }}</span>
        <span class="pending__meta">{{ i.mine ? i.party : 'With ' + i.waitingOn }}</span>
        <span class="pending__foot">
          @if (i.mine) { <span class="pending__cta">{{ i.action }} <app-icon name="arrow-right" [size]="14" /></span> }
          @if (i.overdue) { <app-tag tone="danger">due {{ day(i.due) }}</app-tag> } @else { <span class="pending__meta">{{ i.due ? 'due ' + day(i.due) : day(i.since) }}</span> }
        </span>
      </button>
    </ng-template>
  `,
})
export class PendingPanel {
  protected center = inject(NotificationCenter);
  /** path of the open page ("manufacturing", "partner-portal") */
  readonly page = input('');
  /** an item was chosen: the shell takes the reader there */
  readonly go = output<PendingItem>();

  /** "09 Nov": the year only when it is not this one */
  protected day(iso: string | null): string {
    return fmtDate(iso).replace(` ${new Date().getFullYear()}`, '');
  }
  protected open = signal(false);
  private wide = signal(false);
  /** the reader keeps the column open on wide screens (remembered on this computer) */
  private wantDock = signal(readDock());
  protected docked = computed(() => this.wide() && this.wantDock());

  protected count = computed(() => this.center.mine().length);
  protected late = computed(() => this.center.mine().some((i) => i.overdue));
  protected subtitle = computed(() => (this.count() ? `${this.count()} waiting on you` : 'Nothing is waiting on you'));
  protected notchLabel = computed(() => `Pending actions: ${this.count() || 'none'} waiting on you`);

  /** pages whose full list is shown */
  private full = signal<ReadonlySet<string>>(new Set());
  /** the reader's items by page, in menu order */
  private groups = computed<Group[]>(() => {
    const map = new Map<string, PendingItem[]>();
    for (const i of this.center.mine()) {
      const k = groupKey(i.link);
      map.set(k, [...(map.get(k) ?? []), i]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))
      .map(([key, items]) => {
        const nav = NAV.find((n) => n.path === key);
        const [label, icon] = PORTAL_TABS[key] ?? [nav?.label ?? 'Other', nav?.icon ?? 'inbox'];
        return this.group(key, label, icon, items);
      });
  });
  /** the open page: on a partner's portal what that partner has to do, then the reader's own items of the page */
  protected here = computed<Group[]>(() => {
    const partner = this.center.partner();
    const todo = partner?.items.filter((i) => i.mine) ?? [];
    return [
      ...(todo.length ? [this.group('partner', partner!.name, this.page() === 'factory-portal' ? 'factory' : 'truck', todo)] : []),
      ...this.groups().filter((g) => g.key.split('/')[0] === this.page()),
    ];
  });
  protected elsewhere = computed(() => this.groups().filter((g) => g.key.split('/')[0] !== this.page()));
  protected elsewhereCount = computed(() => this.elsewhere().reduce((n, g) => n + g.items.length + g.hidden, 0));
  /** said above the list when the open page has nothing to do */
  protected emptyNote = computed(() => {
    const partner = this.center.partner();
    if (partner && !partner.items.some((i) => i.mine)) return `${partner.name} has nothing to do.`;
    return !this.here().length && this.elsewhere().length && this.page() !== 'overview' ? 'Nothing to do on this page.' : null;
  });
  /** open items someone else has to answer: the partner's on its portal, else the reader's */
  private allOthers = computed(() => this.center.partner()?.items.filter((i) => !i.mine) ?? this.center.others());
  private onPage = (i: PendingItem) => groupKey(i.link).split('/')[0] === this.page();
  /** those of the open page stand in the open; the rest is folded */
  protected othersHere = computed(() => {
    const items = this.allOthers().filter(this.onPage);
    return items.length ? this.group('others', 'Waiting on others', 'clock', items) : null;
  });
  protected others = computed(() => this.allOthers().filter((i) => !this.onPage(i)));

  private group(key: string, label: string, icon: IconName, items: PendingItem[]): Group {
    const shown = this.full().has(key) ? items : items.slice(0, FIRST);
    return { key, label, icon, items: shown, hidden: items.length - shown.length };
  }

  constructor() {
    const mq = window.matchMedia('(min-width: 1536px)');
    const onChange = () => {
      this.wide.set(mq.matches);
      this.open.set(false);
    };
    onChange();
    mq.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', onChange));
  }

  /** the notch: puts the column back on a wide screen, opens the panel on a smaller one */
  protected show() {
    this.center.refresh();
    if (this.wide()) this.setDock(true);
    else this.open.set(true);
  }

  protected setDock(on: boolean) {
    this.wantDock.set(on);
    try { localStorage.setItem(DOCK_KEY, on ? '1' : '0'); } catch { /* storage blocked: lasts for this visit */ }
  }

  protected showAll(key: string) {
    this.full.update((s) => new Set([...s, key]));
  }

  protected pick(i: PendingItem) {
    this.open.set(false);
    this.go.emit(i);
  }
}

/** "manufacturing", or "factory-portal/orders" for a tab of a partner portal */
function groupKey(link: string): string {
  const url = new URL(link, location.origin);
  const page = url.pathname.split('/')[2] ?? '';
  const tab = `${page}/${url.searchParams.get('tab')}`;
  return PORTAL_TABS[tab] ? tab : page;
}

function readDock(): boolean {
  try { return localStorage.getItem(DOCK_KEY) !== '0'; } catch { return true; }
}
