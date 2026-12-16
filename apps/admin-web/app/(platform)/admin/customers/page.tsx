'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search, Users } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Pagination } from '@/components/data/pagination';
import { Alert, EmptyState, ErrorState } from '@/components/feedback/states';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/fields';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/auth-provider';
import { canPlatform } from '@/lib/auth/types';
import { formatDateTime } from '@/lib/format';

const LIMIT = 20;
type Customer = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  phoneVerifiedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  lastOtpRequestedAt: string | null;
  legacyId: number | null;
};

export default function CustomersPage() {
  const { me } = useAuth();
  const [search, setSearch] = useState('');
  const [verification, setVerification] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.trim());
  const allowed = canPlatform(me, 'platform-user:read');
  const customers = useQuery({
    queryKey: ['admin-customers', deferredSearch, verification, status, page],
    queryFn: () => api<{ items: Customer[]; total: number }>('/admin/customers', {
      query: { search: deferredSearch, verification, status, page, limit: LIMIT },
    }),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  if (!allowed) return <ErrorState message="Anda tidak memiliki akses ke data customer." />;

  return (
    <>
      <PageHeader title="Customer" breadcrumbs={[{ label: 'Dashboard', href: '/admin' }, { label: 'Customer' }]} description="Pantau customer baru, verifikasi nomor, dan aktivitas akun yang sudah terdaftar." />
      <Alert tone="warning" className="mb-5">Kanal OTP SMS belum aktif, sehingga kode belum bisa diterima. Akun tetap tercatat; customer yang belum verifikasi dapat melanjutkan pendaftaran dengan nomor dan password yang sama setelah kanal SMS tersedia.</Alert>
      <Card>
        <div className="grid gap-3 border-b border-line p-4 sm:grid-cols-3 sm:p-5">
          <Input icon={Search} aria-label="Cari customer" placeholder="Nama, nomor HP, atau email..." maxLength={100} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
          <Select aria-label="Verifikasi nomor" value={verification} onChange={(event) => { setVerification(event.target.value); setPage(1); }}>
            <option value="">Semua verifikasi</option>
            <option value="verified">Sudah verifikasi</option>
            <option value="unverified">Belum verifikasi</option>
          </Select>
          <Select aria-label="Status akun" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">Semua status akun</option>
            <option value="ACTIVE">Aktif</option>
            <option value="SUSPENDED">Ditangguhkan</option>
          </Select>
        </div>
        {customers.error ? <ErrorState message={customers.error.message} onRetry={() => void customers.refetch()} /> : customers.isLoading ? <div className="space-y-3 p-5">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-16" />)}</div> : !customers.data?.items.length ? <EmptyState icon={Users} title="Customer tidak ditemukan" description="Coba ubah pencarian atau filter." /> : <>
          <ul className="divide-y divide-line lg:hidden">{customers.data.items.map((customer) => <li key={customer.id} className="space-y-2 p-4 text-sm">
            <p className="font-semibold text-ink">{customer.name}</p>
            <p className="text-muted">{customer.phone}{customer.email ? ` · ${customer.email}` : ''}</p>
            <p>{customer.phoneVerifiedAt ? 'Nomor terverifikasi' : 'Menunggu verifikasi'} · {customer.status === 'ACTIVE' ? 'Aktif' : 'Ditangguhkan'}</p>
            <p className="text-xs text-muted">Daftar {formatDateTime(customer.createdAt)} · OTP terakhir {customer.lastOtpRequestedAt ? formatDateTime(customer.lastOtpRequestedAt) : 'belum diminta'}</p>
          </li>)}</ul>
          <div className="hidden overflow-x-auto lg:block"><table className="w-full text-left text-sm"><thead className="bg-app text-xs font-semibold uppercase text-muted"><tr><th className="px-5 py-3">Customer</th><th className="px-5 py-3">Nomor HP</th><th className="px-5 py-3">Verifikasi</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Terdaftar</th><th className="px-5 py-3">OTP terakhir</th><th className="px-5 py-3">Login terakhir</th></tr></thead><tbody className="divide-y divide-line">{customers.data.items.map((customer) => <tr key={customer.id}>
            <td className="px-5 py-4"><p className="font-semibold text-ink">{customer.name}</p><p className="text-xs text-muted">{customer.email ?? 'Tanpa email'}{customer.legacyId ? ' · Akun lama' : ''}</p></td>
            <td className="whitespace-nowrap px-5 py-4">{customer.phone}</td>
            <td className="px-5 py-4">{customer.phoneVerifiedAt ? 'Terverifikasi' : 'Menunggu OTP'}</td>
            <td className="px-5 py-4">{customer.status === 'ACTIVE' ? 'Aktif' : 'Ditangguhkan'}</td>
            <td className="whitespace-nowrap px-5 py-4 text-muted">{formatDateTime(customer.createdAt)}</td>
            <td className="whitespace-nowrap px-5 py-4 text-muted">{customer.lastOtpRequestedAt ? formatDateTime(customer.lastOtpRequestedAt) : '—'}</td>
            <td className="whitespace-nowrap px-5 py-4 text-muted">{customer.lastLoginAt ? formatDateTime(customer.lastLoginAt) : '—'}</td>
          </tr>)}</tbody></table></div>
        </>}
        <Pagination page={page} limit={LIMIT} total={customers.data?.total ?? 0} onPageChange={setPage} />
      </Card>
    </>
  );
}
