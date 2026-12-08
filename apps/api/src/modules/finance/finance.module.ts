import { Module } from '@nestjs/common';
import { BookingKeyGuard } from '../orders/booking-key.guard';
import { AdminFinanceController, PartnerWalletController, PaymentsController } from './finance.controllers';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';
import { WithdrawalsService } from './withdrawals.service';

/** Payments (Midtrans), the partner wallet ledger, withdrawals and the commission setting. */
@Module({
  controllers: [PartnerWalletController, AdminFinanceController, PaymentsController],
  providers: [FinanceSettingsService, LedgerService, PaymentsService, RefundsService, WithdrawalsService, BookingKeyGuard],
  exports: [LedgerService, PaymentsService],
})
export class FinanceModule {}
