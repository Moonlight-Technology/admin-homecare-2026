export type Page<T> = { items: T[]; page: number; limit: number; total: number };

export type WithdrawalStatus = 'PENDING' | 'PAID' | 'REJECTED';

export type Withdrawal = {
  id: string;
  amount: string;
  currency: string;
  status: WithdrawalStatus;
  bankName: string;
  accountHolder: string;
  /** Always masked here; the full number is only fetched through the audited reveal action. */
  accountNumberMasked: string;
  transferReference: string | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  provider: {
    type: 'FACILITY' | 'INDEPENDENT_PRACTITIONER';
    facility: { id: string; displayName: string } | null;
    practitioner: { id: string; fullName: string } | null;
  };
};

export type Refund = {
  id: string;
  amount: string;
  currency: string;
  reason: 'REJECTED' | 'CANCELLED' | 'EXPIRED';
  status: 'PENDING' | 'REFUNDED';
  reference: string | null;
  processedAt: string | null;
  createdAt: string;
  order: { id: string; code: string };
  payment: { gatewayOrderId: string; paymentType: string | null; transactionId: string | null };
};

export type FinanceSettings = { commissionPercent: string; minimumWithdrawal: string };

export const providerName = (withdrawal: Withdrawal) => withdrawal.provider.facility?.displayName ?? withdrawal.provider.practitioner?.fullName ?? '—';

export const REFUND_REASONS: Record<Refund['reason'], string> = {
  REJECTED: 'Ditolak klinik',
  CANCELLED: 'Dibatalkan',
  EXPIRED: 'Kedaluwarsa',
};

/** What the finance team does with each status filter; PENDING is the work queue. */
export const QUEUE_FILTERS = [
  { value: 'PENDING', label: 'Perlu diproses' },
  { value: '', label: 'Semua' },
] as const;
