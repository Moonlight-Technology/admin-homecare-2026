'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { MessageSquareText, RefreshCw, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Pagination } from '@/components/data/pagination';
import { EmptyState, ErrorState } from '@/components/feedback/states';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/fields';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';

type SmsStatus = 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'FAILED' | 'BLOCKED' | 'SKIPPED' | 'UNKNOWN';
type SmsLog = {
  id: string;
  status: SmsStatus;
  attempts: number;
  providerMessageId: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  acceptedAt: string | null;
  availableAt: string;
  outbox: { eventType: string; entityType: string; entityId: string };
};
type SmsLogPage = {
  items: SmsLog[];
  total: number;
  page: number;
  limit: number;
  queuedOutbox: Array<{ id: string; entityType: string; entityId: string; status: string; createdAt: string; materializedAt: string | null; skipReason: string | null }>;
  queuedTotal: number;
  workerLastSeenAt: string | null;
  smsPause: { reason: string | null; pausedUntil: string | null } | null;
};

const LIMIT = 20;
const STATUS: Record<SmsStatus, { label: string; tone: BadgeTone }> = {
  PENDING: { label: 'Menunggu', tone: 'neutral' },
  PROCESSING: { label: 'Diproses', tone: 'info' },
  ACCEPTED: { label: 'Diterima GoSMS', tone: 'success' },
  FAILED: { label: 'Gagal', tone: 'danger' },
  BLOCKED: { label: 'Diblokir', tone: 'warning' },
  SKIPPED: { label: 'Dilewati', tone: 'neutral' },
  UNKNOWN: { label: 'Belum pasti', tone: 'warning' },
};

export default function SmsLogsPage() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.trim());
  const logs = useQuery({
    queryKey: ['admin-sms-logs', status, deferredSearch, page],
    queryFn: () => api<SmsLogPage>('/admin/notifications/sms', { query: { status, search: deferredSearch, page, limit: LIMIT } }),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  const heartbeat = logs.data?.workerLastSeenAt;
  const workerAlive = heartbeat && Date.now() - new Date(heartbeat).getTime() < 180_000;

  return <>
    <PageHeader title="Log GoSMS" breadcrumbs={[{ label: 'Dashboard', href: '/admin' }, { label: 'Log GoSMS' }]} description="Pantau pengiriman SMS OTP dan alasan kegagalan. Status diterima berarti GoSMS menerima permintaan, belum memastikan SMS masuk ke HP." actions={<Button variant="secondary" onClick={() => void logs.refetch()} disabled={logs.isFetching}><RefreshCw />Muat ulang</Button>} />
    <Card className="mb-4 p-4 text-sm sm:p-5">
      <p className="font-medium text-ink">Worker notifikasi: {workerAlive ? 'aktif' : heartbeat ? 'tidak aktif atau terlambat' : 'belum ada heartbeat'}</p>
      <p className="mt-1 text-muted">{heartbeat ? `Terakhir aktif ${formatDateTime(heartbeat)}` : 'Cek proses worker jika belum ada SMS yang diproses.'}</p>
      {logs.data?.smsPause && <p className="mt-2 text-warning">Kanal SMS dijeda sampai {formatDateTime(logs.data.smsPause.pausedUntil!)} ({logs.data.smsPause.reason ?? 'alasan tidak tersedia'}).</p>}
    </Card>
    {logs.data && logs.data.queuedTotal > 0 && <Card className="mb-4">
      <div className="border-b border-line p-4 sm:p-5">
        <h2 className="font-semibold text-ink">OTP belum masuk proses kirim GoSMS ({logs.data.queuedTotal})</h2>
        <p className="mt-1 text-sm text-muted">Audit mencatat permintaan OTP saat masuk antrean. Entri di bawah belum punya catatan pengiriman; cek worker, mode live, SMS enabled, dan waktu mulai live.</p>
      </div>
      <ul className="divide-y divide-line">{logs.data.queuedOutbox.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm sm:px-5">
        <div><p className="font-medium text-ink">{item.entityType} · {item.entityId}</p><p className="text-xs text-muted">{formatDateTime(item.createdAt)}</p></div>
        <Badge tone={item.skipReason ? 'warning' : 'neutral'}>{item.skipReason ? `Dilewati: ${item.skipReason}` : item.materializedAt ? 'Belum ada hasil pengiriman' : 'Menunggu worker'}</Badge>
      </li>)}</ul>
      {logs.data.queuedTotal > logs.data.queuedOutbox.length && <p className="border-t border-line px-4 py-3 text-xs text-muted sm:px-5">Menampilkan {logs.data.queuedOutbox.length} antrean terbaru.</p>}
    </Card>}
    <Card>
      <div className="grid gap-3 border-b border-line p-4 sm:grid-cols-[minmax(0,1fr)_220px] sm:p-5">
        <Input icon={Search} aria-label="Cari log GoSMS" placeholder="Cari ID pesan, kode error, atau ID entitas" maxLength={100} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
        <Select aria-label="Filter status GoSMS" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
          <option value="">Semua status</option>
          {Object.entries(STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
        </Select>
      </div>
      {logs.error ? <ErrorState message={logs.error.message} onRetry={() => void logs.refetch()} /> : logs.isLoading ? <div className="space-y-3 p-5">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-14" />)}</div> : !logs.data?.items.length ? <EmptyState icon={MessageSquareText} title="Belum ada log SMS" description="Belum ada pengiriman SMS yang cocok dengan filter. Jika OTP baru diminta, cek worker notifikasi dan konfigurasi SMS." /> : <>
        <ul className="divide-y divide-line lg:hidden">{logs.data.items.map((log) => <li key={log.id} className="space-y-1 p-4 text-sm">
          <div className="flex items-center justify-between gap-2"><Badge tone={STATUS[log.status].tone}>{STATUS[log.status].label}</Badge><span className="text-xs text-muted">{formatDateTime(log.createdAt)}</span></div>
          <p className="font-medium text-ink">{log.outbox.eventType}</p>
          <p className="text-xs text-muted">{log.outbox.entityType} · {log.outbox.entityId} · {log.attempts} percobaan</p>
          {log.lastErrorCode && <p className="text-xs text-danger">Error: {log.lastErrorCode}</p>}
          {log.providerMessageId && <p className="break-all text-xs text-muted">ID GoSMS: {log.providerMessageId}</p>}
        </li>)}</ul>
        <div className="hidden overflow-x-auto lg:block"><table className="w-full text-left text-sm"><thead className="bg-app text-xs font-semibold uppercase text-muted"><tr><th className="px-5 py-3">Dibuat</th><th className="px-5 py-3">Event / entitas</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Percobaan</th><th className="px-5 py-3">Hasil / kode error</th><th className="px-5 py-3">Waktu hasil</th></tr></thead><tbody className="divide-y divide-line">{logs.data.items.map((log) => <tr key={log.id}>
          <td className="whitespace-nowrap px-5 py-3 text-muted">{formatDateTime(log.createdAt)}</td>
          <td className="px-5 py-3"><p className="font-medium text-ink">{log.outbox.eventType}</p><p className="text-xs text-muted">{log.outbox.entityType} · {log.outbox.entityId}</p></td>
          <td className="px-5 py-3"><Badge tone={STATUS[log.status].tone}>{STATUS[log.status].label}</Badge></td>
          <td className="px-5 py-3">{log.attempts}</td>
          <td className="px-5 py-3">{log.lastErrorCode ? <span className="text-danger">{log.lastErrorCode}</span> : log.providerMessageId ? <span className="break-all text-muted">ID GoSMS: {log.providerMessageId}</span> : '—'}</td>
          <td className="whitespace-nowrap px-5 py-3 text-muted">{log.acceptedAt ? formatDateTime(log.acceptedAt) : log.status === 'PENDING' ? `Coba lagi ${formatDateTime(log.availableAt)}` : formatDateTime(log.updatedAt)}</td>
        </tr>)}</tbody></table></div>
      </>}
      <Pagination page={page} limit={LIMIT} total={logs.data?.total ?? 0} onPageChange={setPage} />
    </Card>
  </>;
}
