import { Injectable } from '@nestjs/common';
import { plainText } from '../common/plain-text';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { Role } from '../common/enums';
import { Notification, NoteTone } from './notification.entity';

/** who did something (never told about it themselves) */
export interface Actor {
  id?: string | null;
  name?: string | null;
  role?: Role | string;
}

/** the signed-in reader */
export interface Reader {
  id: string;
  role: Role | string;
  distributorId?: string | null;
  manufacturerId?: string | null;
}

/** one audience: some staff roles (Admin always included), every login of one distributor, or of one manufacturer */
export type Audience = { staff: Role[] } | { distributorId: string | null | undefined } | { manufacturerId: string | null | undefined };

export interface Note {
  to: Audience;
  kind: string;
  title: string;
  body?: string | null;
  tone?: NoteTone;
  refNo?: string | null;
  link?: string | null;
}

/** staff groups that handle each flow */
export const TEAM = {
  /** distributor requests, claims and sales invoices */
  desk: ['Distribution', 'Finance'] as Role[],
  finance: ['Finance'] as Role[],
  manufacturing: ['Manufacturing'] as Role[],
  exports: ['Finance', 'Exports'] as Role[],
};

/** app paths the bell links to */
export const LINK = {
  portal: (tab: string) => `/admin/partner-portal?tab=${tab}`,
  desk: '/admin/partner-portal?tab=desk',
  factory: '/admin/factory-portal',
  manufacturing: (tab: string) => `/admin/manufacturing?tab=${tab}`,
  distribution: (tab: string) => `/admin/distribution?tab=${tab}`,
  finance: '/admin/finance',
  exports: '/admin/exports',
};

/** "1 container", "2 containers" */
export const plural = (count: number | string, word: string) => `${count} ${word}${Number(count) === 1 ? '' : 's'}`;

/**
 * In-app notifications. Every flow calls `send` inside its own transaction, so a notice exists exactly when the
 * action it describes was saved. What is still open, and on whom, is worked out in src/actions.
 */
@Injectable()
export class NotificationsService {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  // ───────────── writing ─────────────

  /** saves one row per note; a note without an audience (no distributor on the order, say) is skipped */
  async send(em: EntityManager, actor: Actor | null, ...notes: Note[]) {
    const rows = notes.flatMap((n): Partial<Notification>[] => {
      const base = {
        // notes come from the rich-text editor: a notice is plain text
        kind: n.kind, title: plainText(n.title).slice(0, 200), body: n.body ? plainText(n.body) : null, tone: n.tone ?? 'info', refNo: n.refNo ?? null,
        link: n.link ?? null, actorId: actor?.id && /^[0-9a-f-]{36}$/i.test(actor.id) ? actor.id : null, actorName: actor?.name ?? null,
      };
      if ('staff' in n.to) return [{ ...base, audience: 'staff' as const, targetId: null, roles: [...new Set<string>(['Admin', ...n.to.staff])] }];
      if ('distributorId' in n.to) return n.to.distributorId ? [{ ...base, audience: 'distributor' as const, targetId: n.to.distributorId, roles: null }] : [];
      return n.to.manufacturerId ? [{ ...base, audience: 'manufacturer' as const, targetId: n.to.manufacturerId, roles: null }] : [];
    });
    // a distributor never learns who makes the goods: manufacturer names in its notices read "Zen Foods"
    if (rows.some((r) => r.audience === 'distributor')) {
      const names: { name: string }[] = await em.query(`SELECT name FROM manufacturers WHERE length(trim(name)) > 1 ORDER BY length(name) DESC`);
      const hide = (t: string | null | undefined) => names.reduce((s, m) => (s ? s.split(m.name).join('Zen Foods') : s), t ?? null);
      for (const r of rows) {
        if (r.audience !== 'distributor') continue;
        r.title = hide(r.title) ?? '';
        r.body = hide(r.body);
        // nor the login that acted for the manufacturer
        if (actor?.role === 'Manufacturer') r.actorName = null;
      }
    }
    if (rows.length) await em.save(rows.map((r) => em.create(Notification, r)));
  }

  // ───────────── reading ─────────────

  /** the SQL condition for "rows this reader may see" with its parameters, starting at $2 ($1 = the reader's id) */
  private scope(user: Reader): { where: string; params: unknown[] } {
    if (user.role === 'Distributor') return { where: `audience = 'distributor' AND "targetId" = $2`, params: [user.distributorId ?? '00000000-0000-0000-0000-000000000000'] };
    if (user.role === 'Manufacturer') return { where: `audience = 'manufacturer' AND "targetId" = $2`, params: [user.manufacturerId ?? '00000000-0000-0000-0000-000000000000'] };
    return { where: `audience = 'staff' AND $2 = ANY(roles)`, params: [user.role] };
  }

  async list(user: Reader, limit = 40) {
    const { where, params } = this.scope(user);
    // notices saved before the login name was left out: hide it for a distributor on reading too
    const by = user.role === 'Distributor'
      ? `CASE WHEN EXISTS (SELECT 1 FROM users u WHERE u.id = "actorId" AND u.role = 'Manufacturer') THEN NULL ELSE "actorName" END AS "actorName"`
      : '"actorName"';
    const rows: (Notification & { read: boolean })[] = await this.db.query(
      `SELECT id, kind, tone, title, body, link, "refNo", ${by}, "createdAt", ($1 = ANY("readBy")) AS read
         FROM notifications WHERE ${where} AND ("actorId" IS NULL OR "actorId" <> $1)
        ORDER BY "createdAt" DESC LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`, [user.id, ...params]);
    return { items: rows, unread: await this.unread(user) };
  }

  async unread(user: Reader): Promise<number> {
    const { where, params } = this.scope(user);
    const [r] = await this.db.query(
      `SELECT COUNT(*)::int AS n FROM notifications
        WHERE ${where} AND ("actorId" IS NULL OR "actorId" <> $1) AND NOT ($1 = ANY("readBy"))`, [user.id, ...params]);
    return Number(r.n);
  }

  /** marks the given rows (or every row the reader can see) as read by this login */
  async markRead(user: Reader, ids?: string[]) {
    const { where, params } = this.scope(user);
    const only = ids?.length ? ` AND id = ANY($${params.length + 2}::uuid[])` : '';
    await this.db.query(
      `UPDATE notifications SET "readBy" = array_append("readBy", $1::uuid)
        WHERE ${where}${only} AND NOT ($1 = ANY("readBy"))`, [user.id, ...params, ...(ids?.length ? [ids] : [])]);
    return { unread: await this.unread(user) };
  }
}
