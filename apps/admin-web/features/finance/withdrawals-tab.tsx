'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Copy, Eye } from 'lucide-react';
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
import { ReasonDialog } from '@/components/ui/reason-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { formatDateTime, formatIDR } from '@/lib/format';
import { providerName, QUEUE_FILTERS, type Page, type Withdrawal } from './types';

const LIMIT = 20;

type Action = { kind: 'reveal' | 'pay' | 'reject'; withdrawal: Withdrawal };

/** Partner payouts: finance reveals the account, pays by bank transfer, then records the reference (or rejects). */
export function WithdrawalsTab({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const [status, setStatus] = useState<string>('PENDING');
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<Action | null>(null);

  const list = useQuery({
    queryKey: ['finance-withdrawals', status, page],
    queryFn: () => api<Page<Withdrawal>>('/admin/withdrawals', { query: { status: status || undefined, page, limit: LIMIT } }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const done = async (message: string) => {
    setAction(null);
    toast.success(message);
    await client.invalidateQueries({ queryKey: ['finance-withdrawals'] });
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 border-b border-line p-4 sm:p-5">
        <label className="text-sm font-medium text-ink" htmlFor="withdrawal-filter">Tampilkan</label>
        <Select id="withdrawal-filter" className="w-auto" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
          {QUEUE_FILTERS.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
          <option value="PAID">Sudah dibayar</option>
          <option value="REJECTED">Ditolak</option>
        </Select>
      </div>

      {list.error ? (
        <ErrorState message={list.error.message} onRetry={() => void list.refetch()} />
      ) : list.isLoading ? (
        <div className="space-y-3 p-5">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
      ) : !items.length ? (
        <EmptyState icon={Banknote} title={status === 'PENDING' ? 'Tidak ada penarikan yang menunggu' : 'Belum ada penarikan'} description="Permintaan penarikan dari mitra akan muncul di sini." />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-4 px-4 py-4 sm:px-5">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{providerName(item)}</p>
                <p className="text-xs text-muted">{item.bankName} · {item.accountNumberMasked} · a.n. {item.accountHolder}</p>
                <p className="text-xs text-muted">Diajukan {formatDateTime(item.createdAt)}</p>
                {item.status === 'PAID' && <p className="text-xs text-muted">Referensi transfer: {item.transferReference}{item.reviewedAt ? ` · ${formatDateTime(item.reviewedAt)}` : ''}</p>}
                {item.status === 'REJECTED' && <p className="text-xs text-muted">Alasan: {item.rejectionReason}</p>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <p className="text-base font-semibold text-ink">{formatIDR(item.amount)}</p>
                <StatusBadge status={item.status} />
                {canManage && item.status === 'PENDING' && (
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setAction({ kind: 'reveal', withdrawal: item })}><Eye />Lihat rekening</Button>
                    <Button size="sm" onClick={() => setAction({ kind: 'pay', withdrawal: item })}>Tandai dibayar</Button>
                    <Button size="sm" variant="destructive" onClick={() => setAction({ kind: 'reject', withdrawal: item })}>Tolak</Button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} limit={LIMIT} total={list.data?.total ?? 0} onPageChange={setPage} />

      {action?.kind === 'reveal' && <RevealDialog withdrawal={action.withdrawal} onClose={() => setAction(null)} />}
      {action?.kind === 'pay' && <PayDialog withdrawal={action.withdrawal} onClose={() => setAction(null)} onDone={() => done('Penarikan ditandai sudah dibayar.')} />}
      {action?.kind === 'reject' && <RejectDialog withdrawal={action.withdrawal} onClose={() => setAction(null)} onDone={() => done('Penarikan ditolak dan dana dikembalikan ke saldo mitra.')} />}
    </Card>
  );
}

/** The full account number is audited on the server each time it is fetched, so it is only fetched on demand. */
function RevealDialog({ withdrawal, onClose }: { withdrawal: Withdrawal; onClose: () => void }) {
  const reveal = useMutation({ mutationFn: () => api<{ accountNumber: string }>(`/admin/withdrawals/${withdrawal.id}/reveal`, { method: 'POST' }) });
  const number = reveal.data?.accountNumber;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Rekening tujuan" description="Setiap kali nomor lengkap ditampilkan, aksinya tercatat di audit log."
      footer={<Button variant="secondary" onClick={onClose}>Tutup</Button>}>
      <div className="space-y-3 text-sm">
        {reveal.error && <Alert>{reveal.error.message}</Alert>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt className="text-muted">Mitra</dt><dd className="font-medium text-ink">{providerName(withdrawal)}</dd>
          <dt className="text-muted">Bank</dt><dd className="font-medium text-ink">{withdrawal.bankName}</dd>
          <dt className="text-muted">Atas nama</dt><dd className="font-medium text-ink">{withdrawal.accountHolder}</dd>
          <dt className="text-muted">Nominal</dt><dd className="font-medium text-ink">{formatIDR(withdrawal.amount)}</dd>
          <dt className="text-muted">Nomor rekening</dt>
          <dd className="font-mono font-medium text-ink">{number ?? withdrawal.accountNumberMasked}</dd>
        </dl>
        {number ? (
          <Button variant="secondary" size="sm" onClick={() => { void navigator.clipboard?.writeText(number); toast.success('Nomor rekening disalin.'); }}><Copy />Salin nomor</Button>
        ) : (
          <Button size="sm" loading={reveal.isPending} onClick={() => reveal.mutate()}><Eye />Tampilkan nomor lengkap</Button>
        )}
      </div>
    </Dialog>
  );
}

function PayDialog({ withdrawal, onClose, onDone }: { withdrawal: Withdrawal; onClose: () => void; onDone: () => void }) {
  const [reference, setReference] = useState('');
  const pay = useMutation({
    mutationFn: () => api(`/admin/withdrawals/${withdrawal.id}/approve`, { method: 'POST', body: { transferReference: reference.trim() } }),
    onSuccess: onDone,
  });
  const tooShort = reference.trim().length < 3;
  return (
    <Dialog open onOpenChange={(open) => !open && !pay.isPending && onClose()} title="Tandai sudah dibayar" description={`Catat setelah transfer ${formatIDR(withdrawal.amount)} ke ${withdrawal.bankName} a.n. ${withdrawal.accountHolder} benar-benar dilakukan. Tindakan ini tidak bisa dibatalkan.`}
      footer={<><Button variant="secondary" onClick={onClose} disabled={pay.isPending}>Batal</Button><Button disabled={tooShort} loading={pay.isPending} onClick={() => pay.mutate()}>Simpan</Button></>}>
      <div className="space-y-3">
        {pay.error && <Alert>{pay.error.message}</Alert>}
        <FormField label="Referensi transfer" required hint="Nomor referensi dari bank. Minimal 3 karakter.">
          {(props) => <Input {...props} autoFocus maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />}
        </FormField>
      </div>
    </Dialog>
  );
}

function RejectDialog({ withdrawal, onClose, onDone }: { withdrawal: Withdrawal; onClose: () => void; onDone: () => void }) {
  const reject = useMutation({
    mutationFn: (reason: string) => api(`/admin/withdrawals/${withdrawal.id}/reject`, { method: 'POST', body: { reason } }),
    onSuccess: onDone,
  });
  return (
    <ReasonDialog open onOpenChange={(open) => !open && onClose()} title="Tolak penarikan" description={`${providerName(withdrawal)} · ${formatIDR(withdrawal.amount)}. Dana yang ditahan dikembalikan ke saldo mitra.`}
      label="Alasan penolakan" confirmLabel="Tolak penarikan" destructive loading={reject.isPending} error={reject.error?.message} maxLength={500}
      hint="Minimal 5 karakter. Tersimpan di riwayat penarikan." onConfirm={(reason) => reject.mutate(reason)} />
  );
}
