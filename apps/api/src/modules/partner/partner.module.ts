import { Module } from '@nestjs/common';
import { FacilitiesModule } from '../facilities/facilities.module';
import { PartnerFacilityController } from './partner-facility.controller';
import { PartnerMeController } from './partner-me.controller';
import { PartnerMeService } from './partner-me.service';
import { PartnerRegistrationController } from './partner-registration.controller';

/**
 * `/partner/*`: API for the partner mobile app (clinics and practitioners), see
 * docs/superpowers/plans/2026-12-02-mobile-partner-api-migration.md. Sign-in lives in AuthModule
 * (`/partner/auth/*`) because it shares the session logic with the web.
 */
@Module({
  imports: [FacilitiesModule],
  controllers: [PartnerMeController, PartnerFacilityController, PartnerRegistrationController],
  providers: [PartnerMeService],
})
export class PartnerModule {}
