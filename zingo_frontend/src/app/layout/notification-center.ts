import { Injectable, computed, inject, signal } from '@angular/core';
import { ApiService } from '../core/api.service';
import { Tone } from '../shared/format';

/** something open, who has to act on it, and where in the app it is done */
export interface PendingItem {
  kind: string;
  refNo: string;
  title: string;
  party: string;
  waitingOn: string;
  /** this login has to act */
  mine: boolean;
  /** the next step, as a button label */
  action: string;
  since: string;
  due: string | null;
  overdue: boolean;
  /** app path with ?tab= */
  link: string;
  /** the record to show on that page */
  target: string;
  /** row action that opens its form; null = the row offers a choice */
  act: string | null;
  tone: Tone;
}

/**
 * The numbers on the menu and the tabs (worked out by the server): per page key (as in the role table: portal,
 * factory, manufacturing, distribution ...) and per tab id, what waits there. Zeros are left out.
 */
export interface Badges {
  pages: Record<string, number>;
  tabs: Record<string, Record<string, number>>;
}

/** the partner whose portal staff are looking at */
export type PartnerLook = { distributorId: string } | { manufacturerId: string };

/**
 * Unread notices and open items of this login, shared by the bell and the pending-actions sidebar. Read again every
 * 20 seconds while the tab is visible, when the window gets focus and after every page change (the bell asks), and
 * after any change saved on a page (the HTTP interceptor asks). When a read finds that someone else changed
 * something (a new notice, or the open items or badges moved), `changes` goes up and the open page reads its lists again.
 */
@Injectable({ providedIn: 'root' })
export class NotificationCenter {
  private api = inject(ApiService);

  readonly unread = signal(0);
  readonly items = signal<PendingItem[]>([]);
  /** 'loading' until the first answer; 'error' when the server did not answer (the last list stays) */
  readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  /** what this login has to do */
  readonly mine = computed(() => this.items().filter((i) => i.mine));
  readonly others = computed(() => this.items().filter((i) => !i.mine));
  /** staff looking at one partner's portal: that partner's name and its own open items */
  readonly partner = signal<{ name: string; items: PendingItem[]; tabs?: Record<string, number> } | null>(null);
  /** the menu and tab numbers of this login */
  readonly badges = signal<Badges>({ pages: {}, tabs: {} });
  /** goes up when a read finds a change made by someone else: pages watch it and reload their lists */
  readonly changes = signal(0);
  /** what the last read found (open items, badges, unread); null before the first answer */
  private seen: { work: string; unread: number } | null = null;
  /** a change saved on this page: the next read follows from it, so it does not count as someone else's */
  private ownUntil = 0;
  private look: PartnerLook | null = null;
  private busy = false;
  private again = false;

  /** the number on one tab of one page (page key as in the role table); null when nothing waits there */
  tab(page: string, tab: string): number | null {
    return this.badges().tabs[page]?.[tab] || null;
  }

  /**
   * The numbers on a partner portal's tabs: the partner's own login gets its own; staff get the chosen partner's
   * (once the server answered for it) and keep their own number on the staff-only tabs (the approval desk).
   */
  portalTab(page: 'portal' | 'factory', tab: string, own: boolean, staffTabs: string[] = []): number | null {
    if (own || staffTabs.includes(tab)) return this.tab(page, tab);
    return this.partner()?.tabs?.[tab] || null;
  }

  /** a partner portal page opened on this partner (null: it closed, or the partner looks at its own page) */
  lookAt(look: PartnerLook | null) {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    this.look = look;
    this.partner.set(null);
    if (look) this.refresh();
  }

  /** this login saved something (the page reloads by itself): read the counts, without telling the page again */
  saved() {
    this.ownUntil = Date.now() + 4000;
    this.refresh();
  }

  refresh() {
    // a change saved while a read is on its way: read once more after it, or the list would miss the change
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    const done = (state: 'ready' | 'error') => {
      this.state.set(state);
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.refresh();
      }
    };
    const look = this.look;
    this.api.get<{ unread: number; items: PendingItem[]; partner: { name: string; items: PendingItem[]; tabs?: Record<string, number> } | null; badges?: Badges }>(
      'notifications/pending', { ...look }).subscribe({
      next: (c) => {
        if (look === this.look) this.partner.set(c.partner);
        const work = JSON.stringify([c.badges ?? null, c.items.map((i) => [i.kind, i.refNo, i.mine])]);
        const before = this.seen;
        this.seen = { work, unread: c.unread };
        if (before && (work !== before.work || c.unread > before.unread) && Date.now() > this.ownUntil) this.changes.update((n) => n + 1);
        this.unread.set(c.unread);
        this.items.set(c.items);
        this.badges.set(c.badges ?? { pages: {}, tabs: {} });
        done('ready');
      },
      error: () => done('error'),
    });
  }
}
