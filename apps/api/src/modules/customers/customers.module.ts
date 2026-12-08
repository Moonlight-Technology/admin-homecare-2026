import { Module } from '@nestjs/common';
import { CustomerAuthController } from './customer-auth.controller';
import { CustomerAuthService } from './customer-auth.service';
import { CustomerMeController } from './customer-me.controller';
import { CustomerOtpService } from './customer-otp.service';
import { CustomerProfileService } from './customer-profile.service';

/** Patient-app identity: register, phone login, SMS check, refresh sessions and the customer's own profile. */
@Module({
  controllers: [CustomerAuthController, CustomerMeController],
  providers: [CustomerAuthService, CustomerOtpService, CustomerProfileService],
})
export class CustomersModule {}
