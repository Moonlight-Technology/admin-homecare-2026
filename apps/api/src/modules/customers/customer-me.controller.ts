import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentCustomer, RequireCustomer } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, CustomerContext } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { CustomerProfileService } from './customer-profile.service';
import { CustomerUpdateProfileDto } from './dto/customer.dto';

/** The signed-in customer's own profile. Open to customers whose phone is not verified yet, so they can finish signing up. */
@ApiTags('Customer')
@ApiBearerAuth()
@Controller('customer/me')
export class CustomerMeController {
  constructor(private readonly profile: CustomerProfileService) {}

  @Get()
  @ApiOperation({ summary: 'Own profile', description: 'Includes `phoneVerified` and the region chain (province, city, district, village).' })
  @RequireCustomer()
  get(@CurrentCustomer() customer: CustomerContext) {
    return this.profile.get(customer.customerId);
  }

  @Patch()
  @ApiOperation({ summary: 'Update own profile', description: 'The phone number is not editable here; change it through customer/auth/otp/send with a new number. Profile photo upload is not part of this slice.' })
  @RequireCustomer()
  update(@Body() body: CustomerUpdateProfileDto, @CurrentCustomer() customer: CustomerContext, @Req() request: AuthenticatedRequest) {
    return this.profile.update(customer.customerId, body, auditSource(request, 'PUBLIC'));
  }
}
