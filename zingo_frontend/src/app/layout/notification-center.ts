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

/** the partner whose portal staff are looking at */
export type PartnerLook = { distributorId: string } | { manufacturerId: string };

/**
 * Unread notices and open items of this login, shared by the bell and the pending-actions sidebar. Read again every
 * 45 seconds while the tab is visible and after every page change (the bell asks), and after any change saved on a
 * page (the HTTP interceptor asks).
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
  readonly partner = signal<{ name: string; items: PendingItem[] } | null>(null);
  private look: PartnerLook | null = null;
  private busy = false;
  private again = false;

  /** a partner portal page opened on this partner (null: it closed, or the partner looks at its own page) */
  lookAt(look: PartnerLook | null) {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    this.look = look;
    this.partner.set(null);
    if (look) this.refresh();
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
    this.api.get<{ unread: number; items: PendingItem[]; partner: { name: string; items: PendingItem[] } | null }>('notifications/pending', { ...look }).subscribe({
      next: (c) => {
        if (look === this.look) this.partner.set(c.partner);
        this.unread.set(c.unread);
        this.items.set(c.items);
        done('ready');
      },
      error: () => done('error'),
    });
  }
}
