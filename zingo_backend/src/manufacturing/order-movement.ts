import { EntityManager } from 'typeorm';

/** containers shipped and received per production order (for "on the way" / "delivered" in order lists) */
export async function movementOf(em: EntityManager, orderIds: string[]): Promise<Record<string, { shipped: number; received: number }>> {
  const ids = orderIds.filter(Boolean);
  if (!ids.length) return {};
  const rows: { orderId: string; shipped: number; received: number }[] = await em.query(
    `SELECT "orderId", SUM(containers)::int AS shipped,
            SUM(CASE WHEN status = 'Received' THEN COALESCE("receivedContainers", 0) ELSE 0 END)::int AS received
       FROM production_shipments WHERE "orderId" = ANY($1) GROUP BY "orderId"`, [ids]);
  return Object.fromEntries(rows.map((r) => [r.orderId, { shipped: Number(r.shipped), received: Number(r.received) }]));
}

/** the date the goods should reach the distributor: ready date plus the transit days of Settings */
export const expectedDate = (readyDate: string | null | undefined, transitDays: number | null | undefined) => {
  if (!readyDate) return null;
  const d = new Date(`${String(readyDate).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (transitDays ?? 2));
  return d.toISOString().slice(0, 10);
};

/** what the distributor pays per packet on each order (by order id): the price fixed when it was sent; a draft follows today's price */
export async function saleRatesOf(em: EntityManager, orderIds?: string[]): Promise<Record<string, number>> {
  const rows: { id: string; rate: number }[] = await em.query(
    `SELECT o.id, COALESCE(o."distRate", r.rate, p.rate)::float8 AS rate
       FROM production_orders o JOIN products p ON p.id = o."productId"
       LEFT JOIN distributor_rates r ON r."distributorId" = o."distributorId" AND r."productId" = o."productId"
      WHERE o."distributorId" IS NOT NULL ${orderIds ? 'AND o.id = ANY($1)' : ''}`, orderIds ? [orderIds] : []);
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.rate)]));
}

/** fixes the distributor's price on orders that were sent and have none yet: its agreed rate, else the product's */
export async function lockSaleRates(em: EntityManager, orderId?: string): Promise<void> {
  await em.query(
    `UPDATE production_orders o SET "distRate" = COALESCE(
        (SELECT r.rate FROM distributor_rates r WHERE r."distributorId" = o."distributorId" AND r."productId" = o."productId"), p.rate)
       FROM products p WHERE p.id = o."productId" AND o."distributorId" IS NOT NULL AND o."distRate" IS NULL AND o.status <> 'Draft'
        ${orderId ? 'AND o.id = $1' : ''}`, orderId ? [orderId] : []);
}
