import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

/**
 * The proof of a payment (bank slip, transfer screenshot) uploaded before the payment is saved.
 *
 *   const proof = await proofOf(em, dto.proofId);              // checks the upload; {} when there is none
 *   const p = await em.save(em.create(Payment, { ...fields, ...proof }));
 *   await bindProof(em, proof, 'MFR_PAYMENT', p.id);           // the file now belongs to the payment
 */
export async function proofOf(em: EntityManager, proofId: string | null | undefined): Promise<{ proofId?: string; proofName?: string }> {
  if (!proofId) return {};
  const [f]: { name: string; ownerId: string | null }[] = await em.query(`SELECT name, "ownerId" FROM attachments WHERE id = $1`, [proofId]);
  if (!f) throw new BadRequestException('Upload the proof of payment again.');
  if (f.ownerId) throw new BadRequestException('That proof is already on another record. Upload it again.');
  return { proofId, proofName: f.name };
}

export async function bindProof(em: EntityManager, proof: { proofId?: string }, ownerType: string, ownerId: string) {
  if (!proof.proofId) return;
  await em.query(`UPDATE attachments SET "ownerType" = $2, "ownerId" = $3 WHERE id = $1`, [proof.proofId, ownerType, ownerId]);
}
