import { Controller, Get } from '@nestjs/common';
import { ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Authenticated, CurrentAuth } from '../../common/access/access.decorators';
import type { AuthContext } from '../../common/access/auth-context';
import { PartnerMeService } from './partner-me.service';

/** `GET /partner/me`: who the partner app is signed in as and whether it may take orders yet. */
@ApiTags('Partner')
@Controller('partner/me')
export class PartnerMeController {
  constructor(private readonly partnerMe: PartnerMeService) {}

  @Get()
  @Authenticated()
  @ApiOperation({
    summary: 'Current partner account',
    description: 'Clinic members get accountType FACILITY (the clinic picked by X-Facility-Id, else their first one); practitioners with their own account get PRACTITIONER. Use canAcceptOrders to tell "signed in but not active yet" apart from "active".',
  })
  @ApiForbiddenResponse({ description: 'The account is neither a clinic member nor a practitioner.' })
  me(@CurrentAuth() auth: AuthContext) {
    return this.partnerMe.me(auth);
  }
}
