import type { Db } from '../../prisma/prisma.service';
import type { OutboxService } from './outbox.service';

/**
 * Tells the clinic owner a new order is waiting for approval. Sent when the booking is made, or, in `pay_first`
 * mode, when the payment settles, because that is when the order first reaches the clinic's inbox.
 */
export async function enqueueOrderSubmitted(
  tx: Db,
  outbox: OutboxService,
  order: { id: string; code: string; facilityId: string; facilityName: string; scheduledAt: Date; mode: string },
) {
  const owner = await tx.membership.findFirst({ where: { facilityId: order.facilityId, active: true, role: { code: 'CLINIC_OWNER_ADMIN' } }, select: { user: { select: { email: true } } } });
  await outbox.enqueue(
    { eventType: 'ORDER_SUBMITTED', entityType: 'Order', entityId: order.id, recipient: owner?.user.email, payload: { code: order.code, facilityName: order.facilityName, scheduledAt: order.scheduledAt.toISOString(), mode: order.mode } },
    tx,
  );
}
