import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireCustomer } from '../../common/access/access.decorators';
import { CustomerVouchersService } from './customer-vouchers.service';

@ApiTags('Customer')
@ApiBearerAuth()
@Controller('customer/vouchers')
export class CustomerVouchersController {
  constructor(private readonly vouchers: CustomerVouchersService) {}

  @Get()
  @ApiOperation({ summary: 'Vouchers the customer can use now', description: 'Switched on, started and not expired. `type` AMOUNT is rupiah, PERCENTAGE is percent (capped by `maxDiscount`). Money is a decimal string. Applying a voucher happens at booking, not here.' })
  @RequireCustomer()
  list() {
    return this.vouchers.list();
  }
}
