import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';

const COLLECTION = 'consultation/consultation-nakes/messages';
const APP_NAME = 'nakes-consultations';

/** Server-side access to the existing Firestore rooms used by the customer and partner apps. */
@Injectable()
export class CustomerConsultationsService {
  private db?: Firestore;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService) {}

  private collection() {
    if (!this.db) {
      const projectId = this.config.get<string>('FIREBASE_PROJECT_ID');
      if (!projectId) throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'FIRESTORE_NOT_CONFIGURED', 'Consultation service is not configured.');
      const app = getApps().find((item) => item.name === APP_NAME) ?? initializeApp({ credential: applicationDefault(), projectId }, APP_NAME);
      this.db = getFirestore(app);
    }
    return this.db.collection(COLLECTION);
  }

  private async customerIds(customerId: string): Promise<Array<string | number>> {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { legacyId: true } });
    if (!customer) throw AppError.unauthorized();
    return customer.legacyId == null ? [customerId] : [customerId, String(customer.legacyId), customer.legacyId];
  }

  private async ownedRoom(customerId: string, roomId: string) {
    const ids = await this.customerIds(customerId);
    const ref = this.collection().doc(roomId);
    const snapshot = await ref.get();
    if (!snapshot.exists || !ids.includes(snapshot.get('customerId'))) throw AppError.notFound();
    return { ref, snapshot };
  }

  async list(customerId: string) {
    const ids = await this.customerIds(customerId);
    const rooms = await Promise.all(ids.map((id) => this.collection().where('customerId', '==', id).orderBy('updatedDate', 'desc').limit(50).get()));
    const unique = new Map(rooms.flatMap((result) => result.docs).map((doc) => [doc.id, this.present(doc.id, doc.data())]));
    return [...unique.values()].sort((a, b) => b.updatedDate.localeCompare(a.updatedDate));
  }

  async get(customerId: string, roomId: string) {
    const { snapshot } = await this.ownedRoom(customerId, roomId);
    return this.present(roomId, snapshot.data()!);
  }

  async send(customerId: string, roomId: string, message: string) {
    const ids = await this.customerIds(customerId);
    const ref = this.collection().doc(roomId);
    await this.db!.runTransaction(async (tx) => {
      const room = await tx.get(ref);
      if (!room.exists || !ids.includes(room.get('customerId'))) throw AppError.notFound();
      tx.update(ref, {
        updatedDate: FieldValue.serverTimestamp(),
        chatting: FieldValue.arrayUnion({ isCustomer: true, createdDate: Timestamp.now(), message }),
      });
    });
    return this.get(customerId, roomId);
  }

  async finish(customerId: string, roomId: string) {
    const ids = await this.customerIds(customerId);
    const ref = this.collection().doc(roomId);
    await this.db!.runTransaction(async (tx) => {
      const room = await tx.get(ref);
      if (!room.exists || !ids.includes(room.get('customerId'))) throw AppError.notFound();
      tx.delete(ref);
    });
    return { finished: true };
  }

  private present(roomId: string, data: DocumentData) {
    const date = (value: unknown) => value instanceof Timestamp ? value.toDate().toISOString() : null;
    return {
      roomId,
      customerId: data.customerId,
      customerName: data.customerName ?? null,
      partnerId: data.partnerId ?? null,
      partnerName: data.partnerName ?? null,
      invoiceId: data.invoiceId ?? null,
      createdDate: date(data.createdDate),
      updatedDate: date(data.updatedDate) ?? '',
      chatting: Array.isArray(data.chatting) ? data.chatting.map((item: Record<string, unknown>) => ({
        isCustomer: item.isCustomer === true,
        createdDate: date(item.createdDate),
        message: typeof item.message === 'string' ? item.message : '',
      })) : [],
    };
  }
}
