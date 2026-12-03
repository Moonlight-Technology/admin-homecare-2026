'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Alert, ErrorState } from '@/components/feedback/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField, Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api/client';
import { formatIDR } from '@/lib/format';
import type { FinanceSettings } from './types';

/** Commission and minimum withdrawal. A new percent applies to orders settled afterwards; past entries keep theirs. */
export function SettingsTab({ canManage }: { canManage: boolean }) {
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ['finance-settings'], queryFn: () => api<FinanceSettings>('/admin/finance/settings') });
  const [commission, setCommission] = useState('');
  const [minimum, setMinimum] = useState('');
  useEffect(() => {
    if (settings.data) {
      setCommission(settings.data.commissionPercent);
      setMinimum(settings.data.minimumWithdrawal);
    }
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () => api<FinanceSettings>('/admin/finance/settings', { method: 'PUT', body: { commissionPercent: commission.trim(), minimumWithdrawal: minimum.trim() } }),
    onSuccess: async (saved) => {
      client.setQueryData(['finance-settings'], saved);
      toast.success('Pengaturan keuangan disimpan.');
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const dirty = Boolean(settings.data) && (commission.trim() !== settings.data!.commissionPercent || minimum.trim() !== settings.data!.minimumWithdrawal);
  const submit = (event: FormEvent) => { event.preventDefault(); if (canManage && dirty && !save.isPending) save.mutate(); };

  if (settings.error) return <Card><ErrorState message={settings.error.message} onRetry={() => void settings.refetch()} /></Card>;
  if (!settings.data) return <Card className="space-y-3 p-5"><Skeleton className="h-10 w-full max-w-sm" /><Skeleton className="h-10 w-full max-w-sm" /></Card>;

  return (
    <Card className="p-4 sm:p-5">
      <form onSubmit={submit} className="max-w-md space-y-4">
        {!canManage && <Alert tone="info">Anda memiliki akses baca saja. Hanya peran dengan izin kelola keuangan yang dapat mengubah pengaturan ini.</Alert>}
        {save.error && !Object.keys(errors).length && <Alert>{save.error.message}</Alert>}
        <FormField label="Komisi platform (%)" required error={errors.commissionPercent?.[0]} hint="Persentase dari total order yang dipotong saat order selesai dan lunas. Berlaku untuk order berikutnya.">
          {(props) => <Input {...props} inputMode="decimal" required disabled={!canManage || save.isPending} value={commission} onChange={(event) => setCommission(event.target.value)} />}
        </FormField>
        <FormField label="Minimal penarikan (Rp)" required error={errors.minimumWithdrawal?.[0]} hint={`Saat ini ${formatIDR(settings.data.minimumWithdrawal)}.`}>
          {(props) => <Input {...props} inputMode="numeric" required disabled={!canManage || save.isPending} value={minimum} onChange={(event) => setMinimum(event.target.value)} />}
        </FormField>
        {canManage && <Button type="submit" disabled={!dirty} loading={save.isPending}>Simpan pengaturan</Button>}
      </form>
    </Card>
  );
}
