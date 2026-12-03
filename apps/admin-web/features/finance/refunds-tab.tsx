'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Pagination } from '@/components/data/pagination';
import { Alert, EmptyState, ErrorState } from '@/components/feedback/states';
import { StatusBadge } from '@/components/status/status-badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/fields';
import { FormField, Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { formatDateTime, formatIDR } from '@/lib/format';
import { QUEUE_FILTERS, REFUND_REASONS, type Page, type Refund } from './types';

const LIMIT = 20;

/** Customers owed money back for a paid order that never happened. The refund itself is made in the Midtrans dashboard. */
export function RefundsTab({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const [status, setStatus] = useState<string>('PENDING');
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<Refund | null>(null);

  const list = useQuery({
    queryKey: ['finance-refunds', status, page],
    queryFn: () => api<Page<Refund>>('/admin/refunds', { query: { status: status || undefined, page, limit: LIMIT } }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];

  return (
    <Card>
      <div className="space-y-3 border-b border-line p-4 sm:p-5">
        <Alert tone="info">Sistem tidak mengirim refund otomatis. Lakukan refund di dashboard Midtrans, lalu catat nomor referensinya di sini.</Alert>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm font-medium text-ink" htmlFor="refund-filter">Tampilkan</label>
          <Select id="refund-filter" className="w-auto" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            {QUEUE_FILTERS.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
            <option value="REFUNDED">Sudah direfund</option>
          </Select>
        </div>
      </div>

      {list.error ? (
        <ErrorState message={list.error.message} onRetry={() => void list.refetch()} />
      ) : list.isLoading ? (
        <div className="space-y-3 p-5">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
      ) : !items.length ? (
        <EmptyState icon={Undo2} title={status === 'PENDING' ? 'Tidak ada refund yang menunggu' : 'Belum ada refund'} description="Refund muncul saat order yang sudah dibayar ditolak, dibatalkan, atau kedaluwarsa." />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-4 px-4 py-4 sm:px-5">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">Order {item.order.code}</p>
                <p className="text-xs text-muted">{REFUND_REASONS[item.reason]} · transaksi {item.payment.gatewayOrderId}{item.payment.paymentType ? ` (${item.payment.paymentType})` : ''}</p>
                <p className="text-xs text-muted">Dibuat {formatDateTime(item.createdAt)}</p>
                {item.status === 'REFUNDED' && <p className="text-xs text-muted">Referensi: {item.reference}{item.processedAt ? ` · ${formatDateTime(item.processedAt)}` : ''}</p>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <p className="text-base font-semibold text-ink">{formatIDR(item.amount)}</p>
                <StatusBadge status={item.status} />
                {canManage && item.status === 'PENDING' && <Button size="sm" onClick={() => setTarget(item)}>Catat refund</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} limit={LIMIT} total={list.data?.total ?? 0} onPageChange={setPage} />

      {target && (
        <RecordDialog
          refund={target}
          onClose={() => setTarget(null)}
          onDone={async () => {
            setTarget(null);
            toast.success('Refund dicatat.');
            await client.invalidateQueries({ queryKey: ['finance-refunds'] });
          }}
        />
      )}
    </Card>
  );
}

function RecordDialog({ refund, onClose, onDone }: { refund: Refund; onClose: () => void; onDone: () => void }) {
  const [reference, setReference] = useState('');
  const record = useMutation({
    mutationFn: () => api(`/admin/refunds/${refund.id}/complete`, { method: 'POST', body: { reference: reference.trim() } }),
    onSuccess: onDone,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !record.isPending && onClose()} title="Catat refund" description={`Pastikan ${formatIDR(refund.amount)} untuk order ${refund.order.code} sudah di-refund di Midtrans. Tindakan ini tidak bisa dibatalkan.`}
      footer={<><Button variant="secondary" onClick={onClose} disabled={record.isPending}>Batal</Button><Button disabled={reference.trim().length < 3} loading={record.isPending} onClick={() => record.mutate()}>Simpan</Button></>}>
      <div className="space-y-3">
        {record.error && <Alert>{record.error.message}</Alert>}
        <FormField label="Referensi refund" required hint="ID atau nomor refund dari Midtrans. Minimal 3 karakter.">
          {(props) => <Input {...props} autoFocus maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />}
        </FormField>
      </div>
    </Dialog>
  );
}
