import { Injectable, signal } from '@angular/core';

/** a record another part of the app wants shown, and the row action to open on it */
export interface RowTarget {
  /** the record's id, or its reference on tables of references */
  target: string;
  /** id of the row action to run once the row is on screen; null = only show the row */
  act: string | null;
}

/** how long the exact action is looked for before any table showing the record will do */
const ACT_MS = 3_000;
/** after this the request is dropped (the record is gone, or its table is not on the page) */
const GIVE_UP_MS = 12_000;

/**
 * Points at one record on the page about to open: the pending-actions sidebar calls `show()`, then navigates; the
 * first `app-data-table` that holds the record takes it, turns to its page, scrolls to it, tints it and opens its form.
 * Kept in memory only, never in the address, so a link from outside can never press a button.
 */
@Injectable({ providedIn: 'root' })
export class RowFocus {
  readonly wanted = signal<RowTarget | null>(null);
  private timers: ReturnType<typeof setTimeout>[] = [];

  show(t: RowTarget) {
    this.take();
    this.wanted.set({ target: t.target, act: t.act });
    if (t.act) this.timers.push(setTimeout(() => this.wanted.update((w) => w && { ...w, act: null }), ACT_MS));
    this.timers.push(setTimeout(() => this.wanted.set(null), GIVE_UP_MS));
  }

  /** a table answers the request (or it is called off): nobody else answers it */
  take() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.wanted.set(null);
  }
}

/** true when a table row is this record: by id, by one of its grouped records, or by reference */
export function isTarget(row: unknown, target: string): boolean {
  const r = row as Record<string, unknown> | null;
  if (!r) return false;
  const group = Array.isArray(r['group']) ? (r['group'] as Record<string, unknown>[]) : [];
  return r['id'] === target || r['orderRef'] === target || r['reference'] === target || group.some((g) => g['id'] === target);
}
