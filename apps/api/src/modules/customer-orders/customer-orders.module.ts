import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { OrdersModule } from '../orders/orders.module';
import { CustomerOrdersController } from './customer-orders.controller';
import { CustomerOrdersService } from './customer-orders.service';

/** A customer's own orders: book, list by tab, detail, pay, track, cancel before approval. */
@Module({
  imports: [OrdersModule, FinanceModule],
  controllers: [CustomerOrdersController],
  providers: [CustomerOrdersService],
})
export class CustomerOrdersModule {}
