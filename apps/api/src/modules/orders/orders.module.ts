import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { DocumentsModule } from '../documents/documents.module';
import { FinanceModule } from '../finance/finance.module';
import { BookingKeyGuard } from './booking-key.guard';
import { BookingsService } from './bookings.service';
import { AdminOrdersController, BookingsController, ClinicOrdersController } from './orders.controllers';
import { OrdersService } from './orders.service';
import { OrderExpiryService } from './order-expiry.service';
import { PartnerOrdersController } from './partner-orders.controller';
import { VisitService } from './visit.service';

@Module({
  imports: [AvailabilityModule, DocumentsModule, FinanceModule],
  controllers: [BookingsController, ClinicOrdersController, AdminOrdersController, PartnerOrdersController],
  providers: [BookingsService, OrdersService, BookingKeyGuard, OrderExpiryService, VisitService],
  exports: [BookingsService],
})
export class OrdersModule {}
