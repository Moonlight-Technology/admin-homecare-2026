import { Module } from '@nestjs/common';
import { CustomerAuthController } from './customer-auth.controller';
import { CustomerAuthService } from './customer-auth.service';
import { CustomerMeController } from './customer-me.controller';
import { CustomerOtpService } from './customer-otp.service';
import { CustomerProfileService } from './customer-profile.service';
import { CustomerVouchersController } from './customer-vouchers.controller';
import { CustomerVouchersService } from './customer-vouchers.service';
import { AdminCustomersController } from './admin-customers.controller';
import { AdminCustomersService } from './admin-customers.service';
import { CustomerConsultationsController } from './customer-consultations.controller';
import { CustomerConsultationsService } from './customer-consultations.service';

/** Patient-app identity (register, phone login, SMS check, refresh sessions, own profile) and the vouchers a customer can see. */
@Module({
  controllers: [CustomerAuthController, CustomerMeController, CustomerVouchersController, AdminCustomersController, CustomerConsultationsController],
  providers: [CustomerAuthService, CustomerOtpService, CustomerProfileService, CustomerVouchersService, AdminCustomersService, CustomerConsultationsService],
})
export class CustomersModule {}
