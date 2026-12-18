import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ROLE_PAGES, WRITE_ROLES } from '../auth/access';
import { PORTAL_PERMITS, PortalPermit } from '../auth/roles.decorator';
import { APPROVAL_STEPS, ApprovalStep } from '../catalog/registration.service';
import { Role } from '../common/enums';
import { DistOrderMoneyService } from '../manufacturing/dist-order-money.service';
import { NoteTone } from '../notifications/notification.entity';
import { LINK, NotificationsService, Reader, plural } from '../notifications/notifications.service';
import { SettingsService } from '../setup/setup.service';

/** the signed-in person: the notification reader, plus what decides whether they may act */
export interface ActionUser extends Reader {
  seat?: string | null;
  portalRole?: string | null;
  /** a distributor on hold may look but not act */
  readOnly?: boolean;
}

/** something open, who has to act on it, and where in the app it is done */
export interface PendingItem {
  kind: string;
  refNo: string;
  title: string;
  party: string;
  /** who has to act: "You", "Zen Foods", or the partner's name */
  waitingOn: string;
  /** the reader is the one who has to act */
  mine: boolean;
  /** the next step as a button label ("Accept or reject", "Pay"); only used when it is the reader's */
  action: string;
  since: string;
  /** the day it has to be done by, when there is one */
  due: string | null;
  overdue: boolean;
  /** app path with ?tab= */
  link: string;
  /** the record to point at on that page: its id, or its reference */
  target: string;
  /**
   * id of the row action that opens the form for it. Left out when the page offers a choice (accept or reject): the
   * reader is then taken to the row with both buttons, so the app never picks an answer for them.
   */
  act: string | null;
  tone: NoteTone;
}

/**
 * The numbers on the menu and on the tabs: per page key (as in ROLE_PAGES), per tab id, how many things wait there.
 * `pages` is the sum of a page's tabs. A page or tab with nothing waiting is left out (no zero badges).
 */
export interface Badges {
  pages: Record<string, number>;
  tabs: Record<string, Record<string, number>>;
}

/** a partner portal page and the partner it is opened on */
type Look = { distributorId?: string; manufacturerId?: string };

type Row = Record<string, any>;
/** an item before the defaults are filled in; no link = the reader's role cannot open a page for it */
type Draft = Omit<PendingItem, 'due' | 'overdue' | 'act' | 'link' | 'target' | 'action'>
  & Partial<Pick<PendingItem, 'due' | 'act' | 'action'>> & { link: string | null; target: string | null };

const ZEN = 'Zen Foods';
const YOU = 'You';
/** a read-only partner login: its Owner or Manager acts */
const TEAM_MATE = 'Your team';
const FINANCE = `${ZEN} Finance`;
const today = () => new Date().toISOString().slice(0, 10);
const money = (n: number) => `PKR ${fmt(n)}`;

const factory = (tab: string) => `/admin/factory-portal?tab=${tab}`;
const accounting = (tab: string) => `/admin/accounting?tab=${tab}`;
const exportsTab = (tab: string) => `/admin/exports?tab=${tab}`;
const DISTRIBUTORS = '/admin/settings?tab=distributors';
/** app paths whose page key (ROLE_PAGES) differs from the path */
const PAGE_KEYS: Record<string, string> = { 'partner-portal': 'portal', 'factory-portal': 'factory' };
/** "/admin/partner-portal?tab=desk" -> ['portal', 'desk']; no tab -> '' */
const placeOf = (link: string): [page: string, tab: string] => {
  const [path, query] = link.split('?');
  const page = path.replace(/^\/admin\//, '').split('/')[0];
  return [PAGE_KEYS[page] ?? page, new URLSearchParams(query ?? '').get('tab') ?? ''];
};

/**
 * What is open across the whole business, for one login: the decisions waiting on the reader (with the button that
 * takes them there) and the open items that wait on someone else. Read by the pending-actions sidebar.
 * An item is `mine` only when the server would let this login do it, and is left out when its page is closed to them.
 */
@Injectable()
export class ActionsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly notes: NotificationsService,
    private readonly settings: SettingsService,
    private readonly orderMoney: DistOrderMoneyService,
  ) {}

  /**
   * The sidebar, the bell and the menu / tab badges in one call; staff looking at one partner's portal also get that
   * partner's own list and the badges of its portal tabs.
   */
  async pending(user: ActionUser, look: Look = {}) {
    const [unread, items, partner] = await Promise.all([this.notes.unread(user), this.waiting(user), this.partner(user, look)]);
    return { unread, items, partner, badges: await this.badgesOf(user, items) };
  }

  /** only the badges (the same numbers `pending` carries) */
  async badges(user: ActionUser, look: Look = {}) {
    const { badges, partner } = await this.pending(user, look);
    return { badges, partner: partner ? { name: partner.name, tabs: partner.tabs } : null };
  }

  /**
   * Counts the items the reader (or its colleagues, for a read-only partner login) has to act on, on the page and
   * tab each one links to; then adds the orders still waiting for the manufacturer's answer, which wait on no one
   * here but which the client wants counted wherever orders are shown.
   */
  private async badgesOf(user: ActionUser, items: PendingItem[]): Promise<Badges> {
    const tabs: Badges['tabs'] = {};
    const add = (page: string, tab: string, n = 1) => {
      if (n <= 0) return;
      tabs[page] ??= {};
      tabs[page][tab] = (tabs[page][tab] ?? 0) + n;
    };
    const role = user.role as Role;
    const pages = ROLE_PAGES[role] ?? [];
    for (const i of items) {
      if (!i.mine && i.waitingOn !== TEAM_MATE) continue;
      const [page, tab] = placeOf(i.link);
      add(page, tab);
      // Finance pays manufacturer invoices on its own page; the Manufacturing page shows them under payments too
      if (i.kind === 'Payment request' && page === 'finance' && pages.includes('manufacturing')) add('manufacturing', 'payments');
    }
    const held = await this.onHold(user);
    if (role === 'Distributor') add('portal', 'orders', held.requests + held.orders);
    else if (role !== 'Manufacturer') {
      // the manufacturer's own login has them as "to accept" already
      if (pages.includes('manufacturing')) add('manufacturing', 'orders', held.orders);
      if (pages.includes('factory')) add('factory', 'orders', held.orders);
      if (pages.includes('distribution')) {
        add('distribution', 'dist-orders', held.requests + held.forDistributors);
        // loads on the way to distributors (the distributor confirms them; staff watch them on Deliveries & stock)
        add('distribution', 'stock', held.toDistributors);
      }
      if (pages.includes('portal')) add('portal', 'orders', held.forDistributors);
    }
    const sums = Object.fromEntries(Object.entries(tabs).map(([p, t]) => [p, Object.values(t).reduce((n, x) => n + x, 0)]));
    return { pages: sums, tabs };
  }

  /**
   * Orders not answered yet, counted the way the order lists show them (a combined order once per manufacturer):
   * production orders sent and not accepted or rejected (all, or those made for distributors), and distributor
   * requests the Zen Foods desk has not accepted (only when Settings asks for that approval); for staff also the
   * loads on the way to distributors (a combined dispatch once).
   */
  private async onHold(user: ActionUser) {
    const scope = user.role === 'Distributor' ? { col: 'distributorId', id: user.distributorId }
      : user.role === 'Manufacturer' ? { col: 'manufacturerId', id: user.manufacturerId } : null;
    if (scope && !scope.id) return { orders: 0, forDistributors: 0, requests: 0, toDistributors: 0 };
    const and = scope ? ` AND "${scope.col}" = $1` : '';
    const params = scope ? [scope.id] : [];
    const [[o], [r], [t]] = await Promise.all([
      this.db.query(`SELECT COUNT(DISTINCT COALESCE("groupRef", "refNo") || ':' || "manufacturerId")::int AS n,
                            COUNT(DISTINCT COALESCE("groupRef", "refNo") || ':' || "manufacturerId") FILTER (WHERE "distributorId" IS NOT NULL)::int AS d
                       FROM production_orders WHERE status = 'Sent'${and}`, params),
      scope?.col === 'manufacturerId' ? [{ n: 0 }]
        : this.db.query(`SELECT COUNT(DISTINCT COALESCE("groupRef", "refNo"))::int AS n FROM portal_requests WHERE status = 'Requested'${and}`, params),
      scope ? [{ n: 0 }]
        : this.db.query(`SELECT COUNT(DISTINCT COALESCE("dispatchRef", "refNo"))::int AS n FROM production_shipments WHERE status = 'In transit' AND "distributorId" IS NOT NULL`),
    ]);
    return { orders: Number(o.n), forDistributors: Number(o.d), requests: Number(r.n), toDistributors: Number(t.n) };
  }

  /** what a partner has to do, as its Owner login sees it (only for staff who may open that portal) */
  private async partner(user: ActionUser, look: Look) {
    const pages = ROLE_PAGES[user.role as Role] ?? [];
    if (user.role === 'Distributor' || user.role === 'Manufacturer') return null;
    const as = look.distributorId && pages.includes('portal') ? { role: 'Distributor', table: 'distributors', id: look.distributorId }
      : look.manufacturerId && pages.includes('factory') ? { role: 'Manufacturer', table: 'manufacturers', id: look.manufacturerId } : null;
    if (!as) return null;
    const [row] = await this.db.query(`SELECT name FROM ${as.table} WHERE id = $1`, [as.id]);
    if (!row) return null;
    const them: ActionUser = {
      ...user, role: as.role, portalRole: 'Owner', readOnly: false,
      distributorId: as.role === 'Distributor' ? as.id : null, manufacturerId: as.role === 'Manufacturer' ? as.id : null,
    };
    const items = await this.waiting(them);
    // the partner's own tab badges on its portal page (the staff desk tab keeps the reader's own number)
    const tabs = (await this.badgesOf(them, items)).tabs[as.role === 'Distributor' ? 'portal' : 'factory'] ?? {};
    return { name: row.name as string, items: items.map((i) => (i.mine ? { ...i, waitingOn: row.name as string } : i)), tabs };
  }

  async counts(user: ActionUser) {
    const { unread, items } = await this.pending(user);
    return { unread, waiting: items.filter((w) => w.mine).length };
  }

  async waiting(user: ActionUser): Promise<PendingItem[]> {
    const drafts = user.role === 'Distributor' ? (user.distributorId ? await this.forDistributor(user, user.distributorId) : [])
      : user.role === 'Manufacturer' ? (user.manufacturerId ? await this.forManufacturer(user, user.manufacturerId) : [])
        : await this.forStaff(user);
    const now = today();
    return drafts
      .filter((d) => !!d.link)
      .map((d): PendingItem => {
        const overdue = !!d.due && d.due < now;
        return {
          ...d, link: d.link!, target: d.target ?? d.refNo, action: d.action ?? 'Open', act: d.mine ? d.act ?? null : null,
          due: d.due ?? null, overdue, tone: overdue ? 'danger' : d.tone,
        };
      })
      // a decision (warning, danger) before a routine step (info), then the oldest
      .sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.overdue) - Number(a.overdue) || Number(a.tone === 'info') - Number(b.tone === 'info')
        || a.since.localeCompare(b.since) || a.refNo.localeCompare(b.refNo));
  }

  // ───────────── staff ─────────────

  private async forStaff(user: ActionUser): Promise<Draft[]> {
    const role = user.role as Role;
    const pages = ROLE_PAGES[role] ?? [];
    const can = (roles: readonly Role[]) => roles.includes(role);
    /** the first of these pages the role can open */
    const link = (...options: [page: string, path: string][]) => options.find(([p]) => pages.includes(p))?.[1] ?? null;
    const q = (sql: string, params: unknown[] = []) => this.db.query(sql, params) as Promise<Row[]>;

    const desk = can(['Admin', 'Distribution', 'Finance']);
    const fin = can(WRITE_ROLES.finance);
    const mfg = can(WRITE_ROLES.manufacturing);
    const admin = role === 'Admin';
    const seats = user.seat === 'Both' ? ['A', 'B'] : user.seat === 'A' || user.seat === 'B' ? [user.seat] : [];
    const s = await this.settings.get();
    const threshold = Number(s.approvalThreshold);
    const now = today();

    const [reqs, advices, claims, dclaims, invoices, drafts, sent, payReqs, transit, xclaims, radvices,
      entries, cheques, bills, batches, salesOrders, regs, prices, markets] = await Promise.all([
      q(`SELECT COALESCE(r."groupRef", r."refNo") AS ref, (array_agg(r.id ORDER BY r."refNo"))[1] AS id, MIN(r.date)::text AS since,
                SUM(r.cartons)::int AS cartons, COUNT(*)::int AS n, MIN(p.sku) AS sku, d.name AS party
           FROM portal_requests r JOIN distributors d ON d.id = r."distributorId" JOIN products p ON p.id = r."productId"
          WHERE r.status = 'Requested' GROUP BY COALESCE(r."groupRef", r."refNo"), d.id`),
      q(`SELECT a.id, a."refNo", a.date::text AS since, a.amount::float8 AS amount, d.name AS party FROM payment_advices a
           JOIN distributors d ON d.id = a."distributorId" WHERE a.status = 'Submitted'`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, d.name AS party, c."damagedCartons" + c."missingCartons" AS n FROM cargo_receipts c
           JOIN sales_orders o ON o.id = c."orderId" JOIN distributors d ON d.id = o."distributorId" WHERE c.status = 'Disputed'`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, c.status, d.name AS party, m.name AS mfr, c.bundles, s."refNo" AS lot FROM delivery_claims c
           JOIN distributors d ON d.id = c."distributorId" JOIN manufacturers m ON m.id = c."manufacturerId"
           JOIN production_shipments s ON s.id = c."shipmentId" WHERE c.status IN ('Pending', 'Hold')`),
      q(`SELECT i.id, i."refNo", i.date::text AS since, i.amount::float8 AS amount, d.name AS party FROM distributor_invoices i
           JOIN distributors d ON d.id = i."distributorId" WHERE i.status = 'Submitted'`),
      q(`SELECT o.id, o."refNo", o."updatedAt"::date::text AS since, m.name AS party, o.containers FROM production_orders o
           JOIN manufacturers m ON m.id = o."manufacturerId" WHERE o.status = 'Draft'`),
      q(`SELECT COALESCE(o."groupRef", o."refNo") AS ref, (array_agg(o.id ORDER BY o."refNo"))[1] AS id, MIN(o."updatedAt")::date::text AS since,
                m.name AS party, SUM(o.containers)::int AS containers FROM production_orders o
           JOIN manufacturers m ON m.id = o."manufacturerId" WHERE o.status = 'Sent' GROUP BY COALESCE(o."groupRef", o."refNo"), m.id`),
      q(`SELECT r.id, r."refNo", r.date::text AS since, r."dueDate"::text AS due, r.kind, r.amount::float8 AS amount, m.name AS party,
                ${SIGNED('MFR_REQUEST', 'r')} AS signed,
                COALESCE((SELECT SUM(p.amount) FROM mfr_request_payments p WHERE p."requestId" = r.id), 0)::float8 AS paid
           FROM mfr_payment_requests r JOIN manufacturers m ON m.id = r."manufacturerId" WHERE r.status = 'Submitted'`),
      q(`SELECT COALESCE(s."dispatchRef", s."refNo") AS ref, (array_agg(s.id ORDER BY s."refNo"))[1] AS id, MIN(s."shipDate")::text AS since,
                SUM(s.containers)::int AS containers, s.destination, d.name AS party, m.name AS mfr FROM production_shipments s
           JOIN manufacturers m ON m.id = s."manufacturerId" LEFT JOIN distributors d ON d.id = s."distributorId"
          WHERE s.status = 'In transit' GROUP BY COALESCE(s."dispatchRef", s."refNo"), s.destination, d.id, m.id`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, c.kind, d.name AS party FROM export_claims c
           JOIN distributors d ON d.id = c."distributorId" WHERE c.status = 'Submitted'`),
      q(`SELECT a."refNo", a."distributorId", a.date::text AS since, a.currency, a.amount::float8 AS amount, d.name AS party FROM remittance_advices a
           JOIN distributors d ON d.id = a."distributorId" WHERE a.status = 'Submitted'`),
      q(`SELECT f.id, f."refNo", f.date::text AS since, f.type, f.amount::float8 AS amount, f.party, f.category, ${SIGNED('FINANCE', 'f')} AS signed
           FROM finance_entries f WHERE f.type IN ('Operating Expense', 'Asset Purchase')`),
      q(`SELECT f.id, f."refNo", f.date::text AS since, f."clearanceDate"::text AS clears, f."chequeNo", f.amount::float8 AS amount, f.party
           FROM finance_entries f WHERE f."chequeStatus" = 'Pending' AND (f."clearanceDate" IS NULL OR f."clearanceDate" <= $1)`, [now]),
      q(`SELECT a.id, a."refNo", a.date::text AS since, a."dueDate"::text AS due, a.amount::float8 AS amount, a.party, ${SIGNED('ACCOUNTING', 'a')} AS signed,
                COALESCE((SELECT SUM(x.amount) FROM accounting_settlements x WHERE x."documentId" = a.id), 0)::float8 AS paid
           FROM accounting_documents a WHERE a.kind = 'Expense' AND a.status = 'Issued'`),
      q(`SELECT b.id, b."refNo", b.date::text AS since, b.qc, b."producedCartons" AS n, p.sku, m.name AS party FROM production_batches b
           JOIN products p ON p.id = b."productId" JOIN manufacturers m ON m.id = b."manufacturerId"
          WHERE b.status = 'Planned' AND b.qc IN ('Pending', 'Passed') AND b."producedCartons" > 0`),
      s.salesOrdersEnabled ? q(`SELECT o.id, o."refNo", o.date::text AS since, o.cartons, p.sku, d.name AS party FROM sales_orders o
           JOIN products p ON p.id = o."productId" JOIN distributors d ON d.id = o."distributorId" WHERE o.status = 'Draft'`) : [],
      q(`SELECT d.id, COALESCE(d.code, d.name) AS ref, d.name AS party, d."registrationStatus" AS status, d."updatedAt"::date::text AS since,
                ARRAY(SELECT e.step FROM distributor_registration_events e WHERE e."distributorId" = d.id AND e.action = 'Approved' AND e.step IS NOT NULL
                       AND e."createdAt" >= (SELECT MAX(x."createdAt") FROM distributor_registration_events x WHERE x."distributorId" = d.id AND x.action = 'Submitted')) AS steps
           FROM distributors d WHERE d.market <> 'Local' AND d."registrationStatus" IN ('Documents submitted', 'Under review', 'Approved')`),
      q(`SELECT x."distributorId" AS id, p.sku, d.name AS party, COALESCE(d.code, d.name) AS ref, MIN(x."createdAt")::date::text AS since, COUNT(*)::int AS n
           FROM distributor_prices x JOIN products p ON p.id = x."productId" JOIN distributors d ON d.id = x."distributorId"
          WHERE x.status = 'Pending approval' GROUP BY x."distributorId", p.sku, d.id`),
      q(`SELECT a.id, a.country, a."createdAt"::date::text AS since, a."createdBy" AS party, p.sku FROM product_market_approvals a
           JOIN products p ON p.id = a."productId" WHERE a.status = 'Pending'`),
    ]);

    /** a document that needs one signature, or two at or above the threshold */
    const signing = (r: Row) => {
      const signed = r.signed as string[];
      const required = r.amount >= threshold ? 2 : 1;
      return {
        approved: signed.length >= required, progress: `${signed.length} of ${required} signatures`,
        mine: fin && seats.some((x) => !signed.includes(x)),
      };
    };
    const portalDesk = link(['portal', LINK.desk]);
    const orders = link(['manufacturing', LINK.manufacturing('orders')]);
    // distributor orders whose goods arrived and that Zen Foods has not invoiced yet (first the ones the distributor asked for)
    const toInvoice = await q(`SELECT COALESCE(o."groupRef", o."refNo") AS ref, d.name AS party, MIN(s."receivedDate")::text AS since,
            bool_or(i.status = 'Asked') AS asked, MIN(i."askedOn")::text AS "askedOn"
       FROM production_orders o
       JOIN production_shipments s ON s."orderId" = o.id AND s.status = 'Received' AND s."receivedContainers" > 0
       JOIN distributors d ON d.id = o."distributorId"
       LEFT JOIN dist_order_invoices i ON i."distributorId" = o."distributorId" AND i."orderRef" = COALESCE(o."groupRef", o."refNo")
      WHERE o."distributorId" IS NOT NULL AND o.status NOT IN ('Draft', 'Rejected', 'Cancelled') AND (i.id IS NULL OR i.status = 'Asked')
      GROUP BY COALESCE(o."groupRef", o."refNo"), d.id`);
    const payments = link(['finance', LINK.finance], ['manufacturing', LINK.manufacturing('payments')]);

    return [
      ...toInvoice.map((r): Draft => ({
        kind: 'Invoice', refNo: r.ref, title: r.asked ? 'Invoice asked for by the distributor' : 'Goods arrived: issue the invoice', party: r.party,
        waitingOn: ZEN, mine: desk, action: 'Issue invoice', since: r.asked ? r.askedOn : r.since,
        link: link(['distribution', LINK.distribution('bills')]), target: null, tone: r.asked ? 'warning' : 'info',
      })),
      ...reqs.map((r): Draft => ({
        kind: 'Stock request', refNo: r.ref, title: r.n > 1 ? `${r.n} products, ${plural(r.cartons, 'bundle')}` : `${plural(r.cartons, 'bundle')} of ${r.sku}`,
        party: r.party, waitingOn: ZEN, mine: desk, action: 'Accept or reject', since: r.since, link: portalDesk, target: r.id, tone: 'warning',
      })),
      ...advices.map((r): Draft => ({
        kind: 'Payment advice', refNo: r.refNo, title: `${money(r.amount)} reported paid`, party: r.party, waitingOn: FINANCE, mine: fin,
        action: 'Confirm payment', since: r.since, link: portalDesk, target: r.id, tone: 'warning',
      })),
      ...claims.map((r): Draft => ({
        kind: 'Damage claim', refNo: r.refNo, title: `${plural(r.n, 'bundle')} damaged or missing`, party: r.party, waitingOn: ZEN, mine: desk,
        action: 'Decide claim', since: r.since, link: portalDesk, target: r.id, tone: 'danger',
      })),
      ...dclaims.map((r): Draft => ({
        kind: 'Delivery claim', refNo: r.refNo, title: `${plural(r.bundles, 'faulty bundle')} on ${r.lot}${r.status === 'Hold' ? ' (on hold)' : ''}`,
        party: r.party, waitingOn: r.mfr, mine: false, since: r.since,
        link: link(['manufacturing', LINK.manufacturing('orders')], ['distribution', LINK.distribution('stock')]), target: r.id, tone: 'danger',
      })),
      ...invoices.map((r): Draft => ({
        kind: 'Sales invoice', refNo: r.refNo, title: `${money(r.amount)} to verify`, party: r.party, waitingOn: ZEN, mine: desk,
        action: 'Verify or reject', since: r.since, link: link(['distribution', LINK.distribution('sales')]), target: r.id, tone: 'warning',
      })),
      ...drafts.map((r): Draft => ({
        kind: 'Draft order', refNo: r.refNo, title: `${plural(r.containers, 'container')} not sent yet`, party: r.party, waitingOn: `${ZEN} Manufacturing`, mine: mfg,
        action: 'Send order', since: r.since, link: orders, target: r.id, tone: 'info',
      })),
      ...sent.map((r): Draft => ({
        kind: 'Production order', refNo: r.ref, title: `${plural(r.containers, 'container')} to accept or reject`, party: r.party, waitingOn: r.party, mine: false,
        since: r.since, link: orders, target: r.id, tone: 'info',
      })),
      ...payReqs.filter((r) => r.amount - r.paid > 0.004).map((r): Draft => {
        const st = signing(r);
        const base = { refNo: r.refNo, party: r.party, since: r.since, due: r.due, link: payments, target: r.id, tone: 'warning' as const, waitingOn: FINANCE };
        return st.approved
          ? { ...base, kind: 'Payment request', title: `${r.kind}: ${money(r.amount - r.paid)} to pay`, mine: fin, action: 'Pay', act: 'pay' }
          : { ...base, kind: 'Payment request', title: `${r.kind}: ${money(r.amount)}, ${st.progress}`, mine: st.mine, action: 'Sign or reject' };
      }),
      ...transit.map((r): Draft => {
        const warehouse = r.destination === 'Warehouse';
        return {
          kind: 'Delivery in transit', refNo: r.ref, title: `${plural(r.containers, 'container')} from ${r.mfr}`, party: warehouse ? 'Warehouse' : r.party,
          waitingOn: warehouse ? ZEN : r.party, mine: warehouse && mfg, action: 'Confirm receipt', act: 'receive', since: r.since,
          link: warehouse ? link(['manufacturing', LINK.manufacturing('orders')], ['distribution', LINK.distribution('stock')])
            : link(['distribution', LINK.distribution('stock')], ['manufacturing', LINK.manufacturing('orders')]),
          target: r.id, tone: 'info',
        };
      }),
      ...xclaims.map((r): Draft => ({
        kind: 'Export claim', refNo: r.refNo, title: `${r.kind} claim`, party: r.party, waitingOn: FINANCE, mine: fin, action: 'Decide claim', act: 'decide',
        since: r.since, link: link(['exports', exportsTab('claims')]), target: r.id, tone: 'danger',
      })),
      ...radvices.map((r): Draft => ({
        kind: 'Remittance advice', refNo: r.refNo, title: `${r.currency} ${fmt(r.amount)} reported paid`, party: r.party, waitingOn: FINANCE, mine: fin,
        action: 'Record or reject', act: 'account', since: r.since, link: link(['settings', DISTRIBUTORS]), target: r.distributorId, tone: 'warning',
      })),
      ...entries.map((r) => ({ r, st: signing(r) })).filter((x) => !x.st.approved).map(({ r, st }): Draft => ({
        kind: r.type, refNo: r.refNo, title: `${money(r.amount)}, ${st.progress}`, party: r.party || r.category, waitingOn: 'A signatory', mine: st.mine,
        action: 'Review and sign', since: r.since, link: link(['finance', LINK.finance]), target: r.id, tone: 'warning',
      })),
      ...cheques.map((r): Draft => ({
        kind: 'Cheque', refNo: r.refNo, title: `${money(r.amount)}${r.chequeNo ? `, cheque ${r.chequeNo}` : ''}`, party: r.party, waitingOn: FINANCE, mine: fin,
        action: 'Cleared or bounced', since: r.clears ?? r.since, link: link(['finance', LINK.finance]), target: r.id, tone: 'warning',
      })),
      ...bills.map((r) => ({ r, st: signing(r) })).flatMap(({ r, st }): Draft[] => {
        const base = { kind: 'Bill', refNo: r.refNo, party: r.party, since: r.since, due: r.due, link: link(['accounting', accounting('overview')]), tone: 'warning' as const };
        if (!st.approved) return [{ ...base, title: `${money(r.amount)}, ${st.progress}`, waitingOn: 'A signatory', mine: st.mine, action: 'Sign or reject', target: r.id }];
        // an approved bill comes up on the day it is due
        if (r.amount - r.paid < 0.01 || !r.due || r.due > now) return [];
        return [{ ...base, title: `${money(r.amount - r.paid)} due`, waitingOn: FINANCE, mine: fin, action: 'Pay bill', act: 'settle', target: r.refNo }];
      }),
      ...batches.map((r): Draft => ({
        kind: 'Batch', refNo: r.refNo, title: `${plural(r.n, 'bundle')} of ${r.sku}${r.qc === 'Passed' ? ', quality passed' : ''}`, party: r.party,
        waitingOn: `${ZEN} Manufacturing`, mine: mfg, action: r.qc === 'Passed' ? 'Release to stock' : 'Record quality check', act: r.qc === 'Passed' ? 'release' : 'edit',
        since: r.since, link: link(['manufacturing', LINK.manufacturing('warehouse')]), target: r.id, tone: 'info',
      })),
      ...salesOrders.map((r): Draft => ({
        kind: 'Sales order', refNo: r.refNo, title: `${plural(r.cartons, 'bundle')} of ${r.sku} to dispatch`, party: r.party, waitingOn: `${ZEN} Distribution`,
        mine: can(WRITE_ROLES.distribution), action: 'Dispatch', since: r.since, link: link(['distribution', LINK.distribution('orders')]), target: r.id, tone: 'info',
      })),
      ...regs.map((r): Draft => {
        const missing = (Object.keys(APPROVAL_STEPS) as ApprovalStep[]).filter((x) => !(r.steps as string[]).includes(x));
        const base = { kind: 'Registration', refNo: r.ref, party: r.party, since: r.since, link: link(['settings', DISTRIBUTORS]), target: r.id, act: 'registration', tone: 'info' as const };
        if (r.status === 'Documents submitted') return { ...base, title: 'Documents submitted', waitingOn: FINANCE, mine: fin, action: 'Start review' };
        if (r.status === 'Approved') return { ...base, title: 'All sign-offs given', waitingOn: 'An Admin', mine: admin, action: 'Activate' };
        return {
          ...base, title: `Sign-off missing: ${missing.join(', ')}`, waitingOn: missing.join(', '), action: 'Give sign-off',
          mine: missing.some((x) => (APPROVAL_STEPS[x] as readonly Role[]).includes(role)),
        };
      }),
      ...prices.map((r): Draft => ({
        kind: 'Price', refNo: r.ref, title: `${r.sku} is below the margin floor`, party: r.party, waitingOn: FINANCE, mine: fin, action: 'Approve or reject',
        act: 'commercial', since: r.since, link: link(['settings', DISTRIBUTORS]), target: r.id, tone: 'warning',
      })),
      ...markets.map((r): Draft => ({
        kind: 'Market approval', refNo: r.sku, title: `${r.sku} for ${r.country}`, party: `entered by ${r.party}`, waitingOn: 'An Admin', mine: admin,
        action: 'Approve or reject', since: r.since, link: link(['exports', exportsTab('approvals')]), target: r.id, tone: 'info',
      })),
    ];
  }

  // ───────────── a distributor's own login ─────────────

  /** names of manufacturers never go to a distributor: the goods come from Zen Foods */
  private async forDistributor(user: ActionUser, id: string): Promise<Draft[]> {
    const q = (sql: string, params: unknown[] = [id]) => this.db.query(sql, params) as Promise<Row[]>;
    const may = (p: PortalPermit) => !user.readOnly && (PORTAL_PERMITS[p] as readonly string[]).includes(user.portalRole ?? 'Owner');
    /** on this login when its portal role may do it, else on a colleague */
    const on = (p: PortalPermit) => (may(p) ? { waitingOn: YOU, mine: true } : { waitingOn: TEAM_MATE, mine: false });
    const [reqs, advices, claims, dclaims, invoices, transit, xclaims, radvices, dispatches, cargo, unsold, money_] = await Promise.all([
      q(`SELECT COALESCE(r."groupRef", r."refNo") AS ref, (array_agg(r.id ORDER BY r."refNo"))[1] AS id, MIN(r.date)::text AS since, SUM(r.cartons)::int AS cartons,
                COUNT(*)::int AS n, MIN(p.sku) AS sku FROM portal_requests r JOIN products p ON p.id = r."productId"
          WHERE r.status = 'Requested' AND r."distributorId" = $1 GROUP BY COALESCE(r."groupRef", r."refNo")`),
      q(`SELECT id, "refNo", date::text AS since, amount::float8 AS amount FROM payment_advices WHERE status = 'Submitted' AND "distributorId" = $1`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, c."damagedCartons" + c."missingCartons" AS n FROM cargo_receipts c
           JOIN sales_orders o ON o.id = c."orderId" WHERE c.status = 'Disputed' AND o."distributorId" = $1`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, c.status, c.bundles, s."refNo" AS lot FROM delivery_claims c
           JOIN production_shipments s ON s.id = c."shipmentId" WHERE c.status IN ('Pending', 'Hold') AND c."distributorId" = $1`),
      q(`SELECT id, "refNo", date::text AS since, amount::float8 AS amount FROM distributor_invoices WHERE status = 'Submitted' AND "distributorId" = $1`),
      q(`SELECT COALESCE(s."dispatchRef", s."refNo") AS ref, (array_agg(s.id ORDER BY s."refNo"))[1] AS id, MIN(s."shipDate")::text AS since,
                SUM(s.containers)::int AS containers, bool_or(s."dispatchRef" IS NOT NULL) AS grouped FROM production_shipments s
          WHERE s.status = 'In transit' AND s."distributorId" = $1 GROUP BY COALESCE(s."dispatchRef", s."refNo")`),
      q(`SELECT "refNo", date::text AS since, kind FROM export_claims WHERE status = 'Submitted' AND "distributorId" = $1`),
      q(`SELECT "refNo", date::text AS since, currency, amount::float8 AS amount FROM remittance_advices WHERE status = 'Submitted' AND "distributorId" = $1`),
      q(`SELECT x.id, x."refNo", x.date::text AS since, x.bundles, x.customer, p.sku FROM distributor_dispatches x JOIN products p ON p.id = x."productId"
          WHERE x.status = 'Dispatched' AND x."distributorId" = $1`),
      q(`SELECT o.id, o."refNo", COALESCE(o."dispatchDate", o.date)::text AS since, o.cartons, p.sku FROM sales_orders o JOIN products p ON p.id = o."productId"
          WHERE o.status = 'Dispatched' AND o."distributorId" = $1 AND NOT EXISTS (SELECT 1 FROM cargo_receipts c WHERE c."orderId" = o.id)`),
      q(`SELECT * FROM (
           SELECT s.id, s."refNo", s."receivedDate"::text AS since, s."sellBy"::text AS due, p.sku,
                  s."receivedContainers" - COALESCE((SELECT SUM(l.containers) FROM distributor_invoice_lines l JOIN distributor_invoices i ON i.id = l."invoiceId"
                                                      WHERE i.status <> 'Rejected' AND l."shipmentId" = s.id), 0)::int AS left
             FROM production_shipments s JOIN products p ON p.id = s."productId"
            WHERE s.status = 'Received' AND s."distributorId" = $1 AND s."sellBy" < $2) x WHERE x.left > 0`, [id, today()]),
      this.orderMoney.ordersOf(this.db.manager, id),
    ]);
    return [
      ...transit.map((r): Draft => ({
        kind: 'Delivery', refNo: r.ref, title: `${plural(r.containers, 'container')} on the way to you`, party: ZEN, ...on('receipts'), action: 'Confirm receipt',
        act: r.grouped ? 'receive-dispatch' : 'receive', since: r.since, link: LINK.portal('stock'), target: r.id, tone: 'warning',
      })),
      ...cargo.map((r): Draft => ({
        kind: 'Cargo', refNo: r.refNo, title: `${plural(r.cartons, 'bundle')} of ${r.sku} dispatched to you`, party: ZEN, ...on('receipts'), action: 'Confirm cargo',
        act: 'receive', since: r.since, link: LINK.portal('cargo'), target: r.id, tone: 'warning',
      })),
      ...money_.filter((o) => o.invoiceAsked).map((o): Draft => ({
        kind: 'Invoice', refNo: o.orderRef, title: 'You asked for the invoice', party: ZEN, waitingOn: ZEN, mine: false,
        since: o.receivedDate ?? o.date, link: LINK.portal('dashboard'), target: o.orderRef, tone: 'info',
      })),
      ...money_.filter((o) => o.receivedContainers > 0 && o.balance > 0.01).map((o): Draft => ({
        kind: 'Payment', refNo: o.orderRef, title: `${money(o.balance)} to pay`, party: ZEN, ...on('payments'), action: 'Pay', act: 'pay', since: o.receivedDate ?? o.date,
        due: o.dueDate, link: LINK.portal('dashboard'), target: o.orderRef, tone: 'warning',
      })),
      ...dispatches.map((r): Draft => ({
        kind: 'Dispatch', refNo: r.refNo, title: `${plural(r.bundles, 'bundle')} of ${r.sku} to ${r.customer}`, party: r.customer, ...on('receipts'),
        action: 'Delivered or returned', since: r.since, link: LINK.portal('stock'), target: r.id, tone: 'info',
      })),
      ...unsold.map((r): Draft => ({
        kind: 'Unsold stock', refNo: r.refNo, title: `${plural(r.left, 'container')} of ${r.sku} past the sell-by date`, party: ZEN, ...on('orders'),
        action: 'Report sales', since: r.since, due: r.due, link: LINK.portal('stock'), target: r.id, tone: 'danger',
      })),
      ...reqs.map((r): Draft => ({
        kind: 'Stock request', refNo: r.ref, title: r.n > 1 ? `${r.n} products, ${plural(r.cartons, 'bundle')}` : `${plural(r.cartons, 'bundle')} of ${r.sku}`, party: ZEN,
        waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('orders'), target: r.id, tone: 'info',
      })),
      ...advices.map((r): Draft => ({ kind: 'Payment advice', refNo: r.refNo, title: `${money(r.amount)} reported paid`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('payments'), target: r.id, tone: 'info' })),
      ...claims.map((r): Draft => ({ kind: 'Damage claim', refNo: r.refNo, title: `${plural(r.n, 'bundle')} damaged or missing`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('cargo'), target: r.id, tone: 'info' })),
      ...dclaims.map((r): Draft => ({
        kind: 'Faulty goods claim', refNo: r.refNo, title: `${plural(r.bundles, 'faulty bundle')} on ${r.lot}${r.status === 'Hold' ? ' (on hold)' : ''}`, party: ZEN, waitingOn: ZEN, mine: false,
        since: r.since, link: LINK.portal('cargo'), target: r.id, tone: 'info',
      })),
      ...invoices.map((r): Draft => ({ kind: 'Sales invoice', refNo: r.refNo, title: `${money(r.amount)} to be verified`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('stock'), target: r.id, tone: 'info' })),
      ...xclaims.map((r): Draft => ({ kind: 'Export claim', refNo: r.refNo, title: `${r.kind} claim`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('intl'), target: null, tone: 'info' })),
      ...radvices.map((r): Draft => ({ kind: 'Remittance advice', refNo: r.refNo, title: `${r.currency} ${fmt(r.amount)} reported paid`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since, link: LINK.portal('intl'), target: null, tone: 'info' })),
    ];
  }

  // ───────────── a manufacturer's own login ─────────────

  private async forManufacturer(user: ActionUser, id: string): Promise<Draft[]> {
    const q = (sql: string) => this.db.query(sql, [id]) as Promise<Row[]>;
    /** a Read-only login watches; its Owner or Manager acts */
    const me = user.portalRole === 'Read-only' ? { waitingOn: TEAM_MATE, mine: false } : { waitingOn: YOU, mine: true };
    const key = `COALESCE(o."groupRef", o."refNo")`;
    const [orders, making, toInvoice, dclaims, payReqs, transit, stages] = await Promise.all([
      q(`SELECT ${key} AS ref, (array_agg(o.id ORDER BY o."refNo"))[1] AS id, MIN(o."updatedAt")::date::text AS since, SUM(o.containers)::int AS containers, MIN(o."dueDate")::text AS due
           FROM production_orders o WHERE o.status = 'Sent' AND o."manufacturerId" = $1 GROUP BY ${key}`),
      // accepted and still at the factory: the next production step, then the dispatch
      q(`SELECT ${key} AS ref, (array_agg(o.id ORDER BY o."refNo"))[1] AS id, MIN(o."updatedAt")::date::text AS since, SUM(o.containers)::int AS containers,
                MIN(o."dueDate")::text AS due, (array_agg(o.stage ORDER BY o."refNo"))[1] AS stage
           FROM production_orders o WHERE o.status = 'Accepted' AND o."manufacturerId" = $1 AND o."readyContainers" IS NULL
            AND o.containers > COALESCE((SELECT SUM(s.containers) FROM production_shipments s WHERE s."orderId" = o.id), 0) GROUP BY ${key}`),
      // left the factory and not fully asked for (credited and disputed goods are not owed)
      q(`SELECT x.ref, (array_agg(x.id ORDER BY x."refNo"))[1] AS id, MIN(x.since) AS since, SUM(x.open)::float8 AS open FROM (
           SELECT ${key} AS ref, o.id, o."refNo", o."updatedAt"::date::text AS since,
                  COALESCE(o."readyContainers", o.containers) * o."bundlesPerContainer" * o."packetsPerBundle" * o.rate
                    - COALESCE((SELECT SUM(r.amount) FROM mfr_payment_requests r WHERE r."orderId" = o.id AND r.status = 'Submitted'), 0)
                    - COALESCE((SELECT SUM(c.value) FROM delivery_claims c WHERE c."orderId" = o.id
                                 AND (c.status IN ('Pending', 'Hold') OR (c.status = 'Accepted' AND c.resolution = 'Credit'))), 0) AS open
             FROM production_orders o WHERE o.status = 'Accepted' AND o."manufacturerId" = $1
              AND (o."readyContainers" IS NOT NULL OR EXISTS (SELECT 1 FROM production_shipments s WHERE s."orderId" = o.id))) x
          WHERE x.open > 0.01 GROUP BY x.ref`),
      q(`SELECT c.id, c."refNo", c.date::text AS since, c.status, c.bundles, d.name AS party, s."refNo" AS lot FROM delivery_claims c JOIN distributors d ON d.id = c."distributorId"
           JOIN production_shipments s ON s.id = c."shipmentId" WHERE c.status IN ('Pending', 'Hold') AND c."manufacturerId" = $1`),
      q(`SELECT r.id, r."refNo", r.date::text AS since, r.kind, r.amount::float8 AS amount,
                COALESCE((SELECT SUM(p.amount) FROM mfr_request_payments p WHERE p."requestId" = r.id), 0)::float8 AS paid
           FROM mfr_payment_requests r WHERE r.status = 'Submitted' AND r."manufacturerId" = $1`),
      q(`SELECT COALESCE(s."dispatchRef", s."refNo") AS ref, (array_agg(s.id ORDER BY s."refNo"))[1] AS id, MIN(s."shipDate")::text AS since, SUM(s.containers)::int AS containers,
                s.destination, d.name AS party FROM production_shipments s LEFT JOIN distributors d ON d.id = s."distributorId"
          WHERE s.status = 'In transit' AND s."manufacturerId" = $1 GROUP BY COALESCE(s."dispatchRef", s."refNo"), s.destination, d.id`),
      this.db.query(`SELECT code FROM lookups WHERE list = 'ORDER_STAGE' AND active ORDER BY "sortOrder"`) as Promise<{ code: string }[]>,
    ]);
    /** the last step is the dispatch itself: from the step before it, what is left is loading the truck */
    const toDispatch = (stage: string | null) => stages.findIndex((x) => x.code === stage) >= stages.length - 2;
    return [
      ...orders.map((r): Draft => ({
        kind: 'New order', refNo: r.ref, title: `${plural(r.containers, 'container')} to accept or reject`, party: ZEN, ...me, action: 'Accept or reject',
        since: r.since, due: r.due, link: factory('orders'), target: r.id, tone: 'warning',
      })),
      ...dclaims.map((r): Draft => ({
        kind: 'Faulty goods claim', refNo: r.refNo, title: `${plural(r.bundles, 'faulty bundle')} on ${r.lot}${r.status === 'Hold' ? ' (on hold)' : ''}`, party: r.party, ...me,
        action: 'Review and decide', act: `thread:${r.id}`, since: r.since, link: factory('claims'), target: r.id, tone: 'danger',
      })),
      ...making.map((r): Draft => {
        return {
          kind: 'In production', refNo: r.ref, title: `${plural(r.containers, 'container')}, ${r.stage ? `at "${r.stage}"` : 'no step reported yet'}`, party: ZEN, ...me,
          action: toDispatch(r.stage) ? 'Dispatch order' : 'Report progress', act: 'stage', since: r.since, due: r.due, link: factory('orders'), target: r.id, tone: 'info',
        };
      }),
      ...toInvoice.map((r): Draft => ({
        kind: 'Not invoiced', refNo: r.ref, title: `${money(r.open)} not asked for yet`, party: ZEN, ...me, action: 'Request payment', act: 'invoice', since: r.since,
        link: factory('orders'), target: r.id, tone: 'info',
      })),
      ...payReqs.filter((r) => r.amount - r.paid > 0.004).map((r): Draft => ({
        kind: 'Payment request', refNo: r.refNo, title: `${r.kind}: ${money(r.amount - r.paid)}`, party: ZEN, waitingOn: ZEN, mine: false, since: r.since,
        link: factory('payments'), target: r.id, tone: 'info',
      })),
      ...transit.map((r): Draft => {
        const to = r.destination === 'Warehouse' ? ZEN : r.party;
        return {
          kind: 'Delivery in transit', refNo: r.ref, title: `${plural(r.containers, 'container')} to ${to}`, party: to, waitingOn: to, mine: false, since: r.since,
          link: factory('deliveries'), target: r.id, tone: 'info',
        };
      }),
    ];
  }
}

/** the seats that signed a document, as a text array */
const SIGNED = (docType: 'FINANCE' | 'ACCOUNTING' | 'MFR_REQUEST', alias: string) =>
  `ARRAY(SELECT v.seat::text FROM approvals v WHERE v."docType" = '${docType}' AND v."docId" = ${alias}.id)`;

const fmt = (n: number) => Math.round(n * 100) / 100 === Math.round(n) ? Math.round(n).toLocaleString('en-US')
  : (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
