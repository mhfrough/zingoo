import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';
import { Manufacturer } from '../catalog/catalog.entities';
import { round2 } from '../common/numeric.transformer';
import { claimRef, nextRef } from '../common/ref';
import { Approval } from '../finance/finance.entities';
import { Signer, canSign } from '../finance/finance.service';
import { PostingService } from '../ledger/posting.service';
import { LookupsService } from '../setup/lookups.service';
import { SettingsService } from '../setup/setup.service';
import { Actor, LINK, NotificationsService, TEAM } from '../notifications/notifications.service';
import { CreatePaymentRequestDto, PayRequestDto } from './payment-requests.dto';
import { MfrPaymentRequest, MfrRequestPayment } from './payment-requests.entities';
import { ProductionOrder } from './production-orders.entities';
import { OrderUser } from './production-orders.service';
import { bindProof, proofOf } from '../attachments/payment-proof';

const today = () => new Date().toISOString().slice(0, 10);

/** a request with its approval and payment worked out */
export type ShapedRequest = Awaited<ReturnType<PaymentRequestsService['shapeAll']>>[number];

/**
 * Manufacturer payment requests (payment invoices): the advance of an accepted order (its advance %), or the balance.
 * The manufacturer raises them from its portal (staff may raise one for it), the company approves them with one
 * signature, or two at or above the approval threshold, then pays them, fully or in parts, from a company account.
 * A payment posts Advance to Manufacturer / Cash & Bank: until the goods are delivered, money paid to the
 * manufacturer is a prepayment, not a cost.
 */
/** yyyy-mm-dd plus n days */
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

@Injectable()
export class PaymentRequestsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly posting: PostingService,
    private readonly settings: SettingsService,
    private readonly lookups: LookupsService,
    private readonly notes: NotificationsService,
  ) {}

  // ───────────── reads ─────────────

  /** staff see every request (or one manufacturer's); a manufacturer sees its own */
  async list(user: OrderUser, manufacturerId?: string) {
    const scope = user.role === 'Manufacturer' ? this.ownId(user) : manufacturerId;
    const rows = await this.db.manager.find(MfrPaymentRequest, {
      where: scope ? { manufacturerId: scope } : {}, relations: ['order', 'order.product', 'manufacturer'], order: { date: 'DESC', refNo: 'DESC' },
    });
    return this.shapeAll(this.db.manager, rows);
  }

  /**
   * What the company owes each manufacturer, order by order: order value and advance, how much was asked for,
   * approved and paid, and what is left to pay.
   */
  async position(user: OrderUser, manufacturerId?: string) {
    const em = this.db.manager;
    const scope = user.role === 'Manufacturer' ? this.ownId(user) : manufacturerId;
    const orders = await em.find(ProductionOrder, {
      where: { status: In(['Accepted', 'Cancelled']), ...(scope ? { manufacturerId: scope } : {}) },
      relations: ['product', 'manufacturer'], order: { date: 'DESC', refNo: 'DESC' },
    });
    const requests = await this.list(user, scope);
    const credited = await this.creditsByOrder(em, orders.map((o) => o.id));
    const held = await this.heldByOrder(em, orders.map((o) => o.id));
    const rows = orders.map((o) => {
      // dispatched: the ready containers are what is owed (more or fewer than ordered)
      const value = round2((o.readyContainers ?? o.containers) * o.bundlesPerContainer * o.packetsPerBundle * Number(o.rate));
      const advance = round2((value * Number(o.advancePct)) / 100);
      const mine = requests.filter((r) => r.orderId === o.id && r.status === 'Submitted');
      const sum = (list: ShapedRequest[], f: (r: ShapedRequest) => number) => round2(list.reduce((n, r) => n + f(r), 0));
      const paid = sum(mine, (r) => r.paid);
      const requested = sum(mine, (r) => r.amount);
      return {
        orderId: o.id, refNo: o.refNo, status: o.status, sku: o.product.sku, manufacturer: o.manufacturer.name,
        value, advancePct: Number(o.advancePct), advance,
        requested,
        /** what the manufacturer can still invoice: credited goods are not owed, goods on an open claim are held back */
        toInvoice: round2(Math.max(0, value - (credited[o.id] ?? 0) - (held[o.id] ?? 0) - requested)),
        advanceRequested: sum(mine.filter((r) => r.kind === 'Advance'), (r) => r.amount),
        approved: sum(mine.filter((r) => r.approved), (r) => r.amount),
        paid,
        advancePaid: sum(mine.filter((r) => r.kind === 'Advance'), (r) => r.paid),
        /** accepted delivery claims settled by a credit: no longer owed */
        credited: credited[o.id] ?? 0,
        toPay: round2(Math.max(0, value - (credited[o.id] ?? 0) - paid)),
      };
    }).filter((r) => r.status === 'Accepted' || r.paid > 0); // a cancelled order stays only while money went out on it
    const total = (k: 'value' | 'advance' | 'requested' | 'approved' | 'paid' | 'credited' | 'toPay') => round2(rows.reduce((n, r) => n + r[k], 0));
    return {
      rows,
      totals: { value: total('value'), advance: total('advance'), requested: total('requested'), approved: total('approved'), paid: total('paid'), credited: total('credited'), toPay: total('toPay') },
    };
  }

  /**
   * The manufacturer's account with Zen Foods, in date order: goods received (owed to it) and payments made,
   * with a running balance. A positive balance is what Zen Foods still owes; a negative one is advance not yet
   * covered by goods.
   */
  async statement(user: OrderUser, manufacturerId?: string) {
    const em = this.db.manager;
    const scope = user.role === 'Manufacturer' ? this.ownId(user) : manufacturerId
      ?? (await em.find(Manufacturer, { order: { name: 'ASC' }, take: 1 }))[0]?.id;
    if (!scope) throw new NotFoundException('Create a manufacturer first.');
    type Entry = { date: string; kind: string; ref: string; description: string; owed: number; paid: number };
    const goods: Entry[] = (await em.query(
      `SELECT s."receivedDate"::text AS date, s."refNo" AS ref, o."refNo" AS "orderRef", p.sku, s."receivedContainers" AS n,
              (s."receivedContainers" * s."bundlesPerContainer" * s."packetsPerBundle" * s.rate)::float8 AS value
         FROM production_shipments s JOIN production_orders o ON o.id = s."orderId" JOIN products p ON p.id = s."productId"
        WHERE s."manufacturerId" = $1 AND s.status = 'Received' AND s."receivedContainers" > 0`, [scope]))
      .map((r: any): Entry => ({ date: r.date, kind: 'Goods received', ref: r.ref, description: `${r.n} × ${r.sku} · ${r.orderRef}`, owed: round2(r.value), paid: 0 }));
    const pays: Entry[] = (await em.query(
      `SELECT p.date::text AS date, p."refNo" AS ref, r."refNo" AS "reqRef", r.kind, o."refNo" AS "orderRef", p.amount::float8 AS amount
         FROM mfr_request_payments p JOIN mfr_payment_requests r ON r.id = p."requestId" JOIN production_orders o ON o.id = r."orderId"
        WHERE r."manufacturerId" = $1`, [scope]))
      .map((r: any): Entry => ({ date: r.date, kind: `${r.kind} paid`, ref: r.ref, description: `${r.reqRef} · ${r.orderRef}`, owed: 0, paid: round2(r.amount) }));
    const credits: Entry[] = (await em.query(
      `SELECT c."decidedDate"::text AS date, c."refNo" AS ref, s."refNo" AS lot, c.bundles, c.kind, c.value::float8 AS value
         FROM delivery_claims c JOIN production_shipments s ON s.id = c."shipmentId"
        WHERE c."manufacturerId" = $1 AND c.status = 'Accepted' AND c.resolution = 'Credit'`, [scope]))
      .map((r: any): Entry => ({ date: r.date, kind: 'Claim credit', ref: r.ref, description: `${r.bundles} ${String(r.kind).toLowerCase()} bundles · ${r.lot}`, owed: -round2(r.value), paid: 0 }));
    const entries = [...goods, ...credits, ...pays].sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
    let balance = 0;
    const rows = entries.map((e) => ({ ...e, balance: (balance = round2(balance + e.owed - e.paid)) }));
    return {
      manufacturerId: scope,
      entries: rows,
      totals: { owed: round2([...goods, ...credits].reduce((n, e) => n + e.owed, 0)), paid: round2(pays.reduce((n, e) => n + e.paid, 0)), balance },
    };
  }

  // ───────────── manufacturer side (staff may act for it) ─────────────

  async create(user: OrderUser, dto: CreatePaymentRequestDto) {
    return this.db.transaction(async (em) => {
      const order = await em.findOne(ProductionOrder, { where: { id: dto.orderId }, relations: ['product'] });
      if (!order) throw new NotFoundException('Production order not found');
      if (user.role === 'Manufacturer' && order.manufacturerId !== this.ownId(user)) throw new ForbiddenException('This order belongs to another manufacturer.');
      if (order.status !== 'Accepted') throw new BadRequestException(`${order.refNo} is ${order.status.toLowerCase()}: payment can only be asked for on an accepted order.`);
      const date = dto.date ?? today();
      if (date > today()) throw new BadRequestException('A request cannot be dated in the future.');

      // once dispatched, the containers the factory made ready are what is paid for (more or fewer than ordered)
      const gross = round2((order.readyContainers ?? order.containers) * order.bundlesPerContainer * order.packetsPerBundle * Number(order.rate));
      const advance = round2((gross * Number(order.advancePct)) / 100);
      const open = await em.find(MfrPaymentRequest, { where: { orderId: order.id, status: 'Submitted' } });
      // goods taken back by an accepted credit claim are not owed, and a claim still open (pending or on hold) is held back
      const [{ held }] = await em.query(
        `SELECT COALESCE(SUM(value), 0)::float8 AS held FROM delivery_claims WHERE status IN ('Pending', 'Hold') AND "orderId" = $1`, [order.id]);
      const value = round2(gross - ((await this.creditsByOrder(em, [order.id]))[order.id] ?? 0) - Number(held));
      const asked = (kind?: string) => round2(open.filter((r) => !kind || r.kind === kind).reduce((n, r) => n + Number(r.amount), 0));
      const cap = dto.kind === 'Advance'
        ? round2(Math.min(advance - asked('Advance'), value - asked()))
        : round2(value - asked());
      if (cap <= 0) {
        throw new BadRequestException(dto.kind === 'Advance'
          ? (advance <= 0 ? `${order.refNo} has no advance (0%).` : `The whole advance of ${order.refNo} was already asked for.`)
          : Number(held) > 0 ? `PKR ${Number(held).toLocaleString('en-US')} of ${order.refNo} is held by open damage claims; the rest was already asked for.`
          : `The whole value of ${order.refNo} was already asked for.`);
      }
      const amount = round2(dto.amount ?? cap);
      if (amount > cap + 0.001) throw new BadRequestException(`At most PKR ${cap} can still be asked for as ${dto.kind.toLowerCase()} on ${order.refNo}.`);

      const m = await em.findOne(Manufacturer, { where: { id: order.manufacturerId } });
      const banks = m?.bankAccounts ?? [];
      if (!banks.length) throw new BadRequestException('No bank account on file. Ask Zen Foods to add one to the manufacturer.');
      const norm = (a: string) => a.replace(/\s+/g, '').toUpperCase();
      const wanted = dto.bankAccounts?.length ? dto.bankAccounts : dto.bankAccount ? [dto.bankAccount] : [];
      const picked = wanted.length ? wanted.map((a) => banks.find((b) => b.account === norm(a))) : [banks.find((b) => b.isDefault) ?? banks[0]];
      if (picked.some((b) => !b)) throw new BadRequestException('Choose bank accounts that are on file.');
      const chosen = picked[0]!;
      const slim = (b: NonNullable<typeof chosen>) => ({ bank: b.bank, title: b.title, account: b.account, ...(b.branch ? { branch: b.branch } : {}) });
      // due: an advance at once; a balance after the manufacturer's credit days (0 = at once)
      const dueDate = dto.dueDate ?? (dto.kind === 'Balance' && m?.paymentDays ? addDays(date, m.paymentDays) : date);
      if (dueDate < date) throw new BadRequestException('The due date cannot be before the invoice date.');
      if (dto.invoiceFileId) {
        const f: { ownerType: string | null; ownerId: string | null }[] = await em.query(`SELECT "ownerType", "ownerId" FROM attachments WHERE id = $1`, [dto.invoiceFileId]);
        if (!f.length || f[0].ownerId !== order.id || f[0].ownerType !== 'ORDER_INVOICE') throw new BadRequestException('Attach the invoice copy to this order first.');
      }

      const s = await this.settings.get(em);
      const autoPr = () => nextRef(em, MfrPaymentRequest, s.docPrefixes['mfrRequest'] ?? 'PR', 3);
      const refNo = dto.refNo?.trim() ? await claimRef(em, 'mfrInvoice', dto.refNo, null, { prefixes: s.docPrefixes, make: autoPr }) : await autoPr();
      const r = await em.save(em.create(MfrPaymentRequest, {
        refNo, date, orderId: order.id, manufacturerId: order.manufacturerId, kind: dto.kind, amount,
        invoiceNo: dto.invoiceNo?.trim() || null, note: dto.note?.trim() || null, status: 'Submitted',
        bank: slim(chosen), banks: picked.map((b) => slim(b!)), dueDate, invoiceFileId: dto.invoiceFileId ?? null,
        raisedBy: user.name,
      }));
      const what = `${dto.kind} of PKR ${amount.toLocaleString('en-US')} on ${order.refNo}`;
      await this.notes.send(em, user,
        { to: { staff: TEAM.finance }, kind: 'payment-request.filed', tone: 'warning', refNo, link: LINK.finance,
          title: `${m!.name} asks for ${what}`, body: `Request ${refNo}${dto.invoiceNo ? ` · invoice ${dto.invoiceNo}` : ''}. Sign and pay, or reject it.` },
        { to: { staff: TEAM.manufacturing }, kind: 'payment-request.filed', refNo, link: LINK.manufacturing('payments'),
          title: `${m!.name} asks for ${what}`, body: `Request ${refNo}, waiting for Finance.` },
        { to: { manufacturerId: order.manufacturerId }, kind: 'payment-request.filed', refNo, link: LINK.factory,
          title: `Payment request ${refNo} sent to Zen Foods`, body: what },
      );
      return this.one(em, r.id);
    });
  }

  /** the manufacturer takes a request back before anyone signed it */
  async withdraw(user: OrderUser, id: string) {
    return this.db.transaction(async (em) => {
      const r = await this.load(em, id);
      if (user.role === 'Manufacturer' && r.manufacturerId !== this.ownId(user)) throw new ForbiddenException('This request belongs to another manufacturer.');
      if (r.status !== 'Submitted') throw new BadRequestException(`${r.refNo} is already ${r.status.toLowerCase()}.`);
      if ((await this.posting.signatures(em, 'MFR_REQUEST', id)).length) throw new BadRequestException(`${r.refNo} is already signed; ask Zen Foods to reject it instead.`);
      r.status = 'Withdrawn';
      await em.save(r);
      await this.notes.send(em, user,
        { to: { staff: [...TEAM.finance, ...TEAM.manufacturing] }, kind: 'payment-request.withdrawn', refNo: r.refNo, link: LINK.finance,
          title: `Payment request ${r.refNo} was withdrawn`, body: `PKR ${Number(r.amount).toLocaleString('en-US')} · by ${user.name}` },
        { to: { manufacturerId: r.manufacturerId }, kind: 'payment-request.withdrawn', refNo: r.refNo, link: LINK.factory,
          title: `Payment request ${r.refNo} withdrawn` },
      );
      return this.one(em, id);
    });
  }

  // ───────────── company side ─────────────

  sign(id: string, seat: 'A' | 'B', user: Signer) {
    return this.db.transaction(async (em) => {
      const r = await this.load(em, id);
      if (r.status !== 'Submitted') throw new BadRequestException(`${r.refNo} is ${r.status.toLowerCase()}.`);
      const [shaped] = await this.shapeAll(em, [r]);
      if (shaped.approved) throw new BadRequestException('Nothing is waiting for a signature.');
      if (!canSign(user, seat)) throw new ForbiddenException(`Your account cannot sign as seat ${seat}.`);
      if (shaped.signatures.includes(seat)) throw new BadRequestException(`Seat ${seat} has already signed.`);
      await em.save(em.create(Approval, { docType: 'MFR_REQUEST', docId: id, seat, userId: user.id ?? null }));
      const [after] = await this.shapeAll(em, [r]);
      if (after.approved) {
        await this.notes.send(em, user as Actor,
          { to: { manufacturerId: r.manufacturerId }, kind: 'payment-request.approved', tone: 'success', refNo: r.refNo, link: LINK.factory,
            title: `Payment request ${r.refNo} approved`, body: `PKR ${Number(r.amount).toLocaleString('en-US')}; payment follows.` },
          { to: { staff: [...TEAM.finance, ...TEAM.manufacturing] }, kind: 'payment-request.approved', tone: 'success', refNo: r.refNo, link: LINK.finance,
            title: `Payment request ${r.refNo} approved, ready to pay`, body: `PKR ${Number(r.amount).toLocaleString('en-US')}` },
        );
      }
      return this.one(em, id);
    });
  }

  async reject(id: string, reason: string, user?: Actor) {
    return this.db.transaction(async (em) => {
      const r = await this.load(em, id);
      if (r.status !== 'Submitted') throw new BadRequestException(`${r.refNo} is already ${r.status.toLowerCase()}.`);
      const [shaped] = await this.shapeAll(em, [r]);
      if (shaped.approved) throw new BadRequestException(`${r.refNo} is already approved and can no longer be rejected.`);
      r.status = 'Rejected';
      r.reason = reason.trim();
      await em.save(r);
      await this.notes.send(em, user ?? null,
        { to: { manufacturerId: r.manufacturerId }, kind: 'payment-request.rejected', tone: 'danger', refNo: r.refNo, link: LINK.factory,
          title: `Payment request ${r.refNo} rejected`, body: `PKR ${Number(r.amount).toLocaleString('en-US')} · Reason: ${r.reason}` },
        { to: { staff: [...TEAM.finance, ...TEAM.manufacturing] }, kind: 'payment-request.rejected', tone: 'danger', refNo: r.refNo, link: LINK.finance,
          title: `Payment request ${r.refNo} rejected`, body: r.reason },
      );
      return this.one(em, id);
    });
  }

  async pay(id: string, dto: PayRequestDto, user?: Actor) {
    return this.db.transaction(async (em) => {
      const r = await this.load(em, id);
      if (r.status !== 'Submitted') throw new BadRequestException(`${r.refNo} is ${r.status.toLowerCase()}.`);
      const [shaped] = await this.shapeAll(em, [r]);
      if (!shaped.approved) throw new BadRequestException(`Approve ${r.refNo} before paying it (${shaped.signatures.length}/${shaped.requiredSignatures} signatures).`);
      if (shaped.due <= 0) throw new BadRequestException(`${r.refNo} is already paid.`);
      if (dto.amount > shaped.due + 0.001) throw new BadRequestException(`Enter at most PKR ${shaped.due}, what is still due on ${r.refNo}.`);
      if (dto.date > today()) throw new BadRequestException('A payment cannot be dated in the future.');
      if (dto.date < r.date) throw new BadRequestException('A payment cannot be dated before its request.');
      await this.lookups.assertActive('PAY_METHOD', dto.method, em);
      if (dto.fromAccount) await this.lookups.assertActive('BANK_ACCOUNT', dto.fromAccount, em);
      const s = await this.settings.get(em);
      const refNo = await nextRef(em, MfrRequestPayment, s.docPrefixes['mfrPayment'] ?? 'MPY', 3);
      const proof = await proofOf(em, dto.proofId);
      const p = await em.save(em.create(MfrRequestPayment, {
        refNo, date: dto.date, requestId: id, amount: round2(dto.amount), method: dto.method,
        fromAccount: dto.fromAccount ?? null, reference: dto.reference?.trim() || null, note: dto.note?.trim() || null, ...proof,
      }));
      await bindProof(em, proof, 'MFR_PAYMENT', p.id);
      await this.posting.syncMfrRequestPayment(em, p.id);
      await this.posting.syncOrderAdvance(em, r.orderId);
      const left = round2(shaped.due - dto.amount);
      const body = `${refNo} · ${dto.method}${dto.reference ? ` · ref ${dto.reference.trim()}` : ''}${left > 0 ? ` · PKR ${left.toLocaleString('en-US')} still due` : ''}`;
      await this.notes.send(em, user ?? null,
        { to: { manufacturerId: r.manufacturerId }, kind: 'payment-request.paid', tone: 'success', refNo: r.refNo, link: LINK.factory,
          title: `Zen Foods paid PKR ${round2(dto.amount).toLocaleString('en-US')} on ${r.refNo}`, body },
        { to: { staff: [...TEAM.finance, ...TEAM.manufacturing] }, kind: 'payment-request.paid', tone: 'success', refNo: r.refNo, link: LINK.finance,
          title: `PKR ${round2(dto.amount).toLocaleString('en-US')} paid on ${r.refNo}`, body },
      );
      return this.one(em, id);
    });
  }

  /** the proof file of one payment; a manufacturer only for payments on its own invoices */
  async proof(user: OrderUser, paymentId: string) {
    const p = await this.db.getRepository(MfrRequestPayment).findOne({ where: { id: paymentId }, relations: ['request'] });
    if (!p || !p.proofId) throw new NotFoundException('This payment has no proof attached.');
    if (user.role === 'Manufacturer' && p.request.manufacturerId !== this.ownId(user)) throw new NotFoundException('This payment has no proof attached.');
    const [a]: { name: string; mime: string; size: number; data: Buffer }[] = await this.db.query(
      `SELECT name, mime, size, data FROM attachments WHERE id = $1`, [p.proofId]);
    if (!a) throw new NotFoundException('The proof file is missing.');
    return a;
  }

  // ───────────── helpers ─────────────

  private ownId(user: OrderUser): string {
    if (!user.manufacturerId) throw new ForbiddenException('This login is not linked to a manufacturer.');
    return user.manufacturerId;
  }

  private async load(em: EntityManager, id: string) {
    const r = await em.findOne(MfrPaymentRequest, { where: { id } });
    if (!r) throw new NotFoundException('Payment request not found');
    return r;
  }

  private async one(em: EntityManager, id: string) {
    const r = await em.findOne(MfrPaymentRequest, { where: { id }, relations: ['order', 'order.product', 'manufacturer'] });
    return (await this.shapeAll(em, [r!]))[0];
  }

  /** each request with its signatures, approval, payments, what is still due and a status in words */
  /** accepted credit claims per production order, PKR */
  private async creditsByOrder(em: EntityManager, orderIds: string[]): Promise<Record<string, number>> {
    if (!orderIds.length) return {};
    const rows: { orderId: string; v: number }[] = await em.query(
      `SELECT "orderId", SUM(value)::float8 AS v FROM delivery_claims WHERE status = 'Accepted' AND resolution = 'Credit' AND "orderId" = ANY($1) GROUP BY "orderId"`, [orderIds]);
    return Object.fromEntries(rows.map((r) => [r.orderId, round2(Number(r.v))]));
  }

  /** value held back by claims still open (pending or on hold) per production order, PKR */
  private async heldByOrder(em: EntityManager, orderIds: string[]): Promise<Record<string, number>> {
    if (!orderIds.length) return {};
    const rows: { orderId: string; v: number }[] = await em.query(
      `SELECT "orderId", SUM(value)::float8 AS v FROM delivery_claims WHERE status IN ('Pending', 'Hold') AND "orderId" = ANY($1) GROUP BY "orderId"`, [orderIds]);
    return Object.fromEntries(rows.map((r) => [r.orderId, round2(Number(r.v))]));
  }

  async shapeAll(em: EntityManager, rows: MfrPaymentRequest[]) {
    const s = await this.settings.get(em);
    const ids = rows.map((r) => r.id);
    const [signs, pays] = ids.length
      ? await Promise.all([
        em.find(Approval, { where: { docType: 'MFR_REQUEST', docId: In(ids) }, order: { seat: 'ASC' } }),
        em.find(MfrRequestPayment, { where: { requestId: In(ids) }, order: { date: 'ASC', refNo: 'ASC' } }),
      ])
      : [[], []];
    return rows.map((r) => {
      const signatures = signs.filter((a) => a.docId === r.id).map((a) => a.seat);
      const requiredSignatures = this.posting.required(r.amount, s);
      const approved = r.status === 'Submitted' && signatures.length >= requiredSignatures;
      const payments = pays.filter((p) => p.requestId === r.id);
      const paid = round2(payments.reduce((n, p) => n + Number(p.amount), 0));
      const due = approved ? round2(Number(r.amount) - paid) : 0;
      const state = r.status !== 'Submitted' ? r.status
        : !approved ? `Waiting approval (${signatures.length}/${requiredSignatures})`
          : paid <= 0 ? 'Approved' : paid < Number(r.amount) - 0.001 ? 'Part paid' : 'Paid';
      return { ...r, signatures, requiredSignatures, approved, payments, paid, due, state };
    });
  }
}
