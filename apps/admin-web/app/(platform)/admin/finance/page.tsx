'use client';

import { PageHeader } from '@/components/layout/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RefundsTab } from '@/features/finance/refunds-tab';
import { SettingsTab } from '@/features/finance/settings-tab';
import { WithdrawalsTab } from '@/features/finance/withdrawals-tab';
import { useAuth } from '@/lib/auth/auth-provider';
import { canPlatform } from '@/lib/auth/types';

/** `/admin/finance`: partner withdrawals, customer refunds, and the commission setting. The API enforces permissions again. */
export default function FinancePage() {
  const { me } = useAuth();
  const canManage = canPlatform(me, 'finance:manage');
  return (
    <>
      <PageHeader title="Keuangan" breadcrumbs={[{ label: 'Dashboard', href: '/admin' }, { label: 'Keuangan' }]} description="Proses penarikan dana mitra, catat refund pelanggan, dan atur komisi platform." />
      <Tabs defaultValue="withdrawals" className="space-y-4">
        <TabsList>
          <TabsTrigger value="withdrawals">Penarikan</TabsTrigger>
          <TabsTrigger value="refunds">Refund</TabsTrigger>
          <TabsTrigger value="settings">Pengaturan</TabsTrigger>
        </TabsList>
        <TabsContent value="withdrawals"><WithdrawalsTab canManage={canManage} /></TabsContent>
        <TabsContent value="refunds"><RefundsTab canManage={canManage} /></TabsContent>
        <TabsContent value="settings"><SettingsTab canManage={canManage} /></TabsContent>
      </Tabs>
    </>
  );
}
