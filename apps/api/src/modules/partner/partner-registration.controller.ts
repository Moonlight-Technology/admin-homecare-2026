import { Body, Controller, Post, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/access/access.decorators';
import type { AuthenticatedRequest } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { respond } from '../auth/partner-auth.controller';
import { FacilitiesService } from '../facilities/facilities.service';
import { ResponsiblePersonService } from '../facilities/responsible-person.service';
import { PartnerFacilityRegistrationDto, PartnerRegistrationResponse } from './dto/partner.dto';

/** Self-registration from the partner app (plan A5). Same rules as `/clinic-registration`, plus the responsible person. */
@ApiTags('Partner')
@Controller('partner/register')
export class PartnerRegistrationController {
  constructor(
    private readonly facilities: FacilitiesService,
    private readonly responsiblePerson: ResponsiblePersonService,
    private readonly auth: AuthService,
  ) {}

  @Post('facility')
  @ApiOperation({
    summary: 'Register a clinic from the partner app',
    description:
      'Creates the owner account, the clinic (DRAFT, not bookable), and its responsible person in one commit, and signs the app in. ' +
      'Next: verify the owner phone (/partner/auth/otp/*), upload the documents listed by GET /clinic/verification (/clinic/documents/upload-init → PUT → complete), ' +
      'then POST /clinic/verification/submit. The clinic becomes active when a reviewer approves it. 409 DUPLICATE when the email is taken.',
  })
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiCreatedResponse({ type: PartnerRegistrationResponse })
  async facility(@Body() body: PartnerFacilityRegistrationDto, @Req() request: AuthenticatedRequest): Promise<PartnerRegistrationResponse> {
    const source = auditSource(request, 'PUBLIC');
    const { facilityId, userId } = await this.facilities.register({ owner: body.owner, facility: body.facility }, source, (tx, created) =>
      this.responsiblePerson.save(tx, created.facilityId, body.responsiblePerson, { ...source, actorId: created.userId }).then(() => undefined),
    );
    const session = await this.auth.startSession(userId, { ...source, actorId: userId }, 'MOBILE', { deviceId: body.deviceId, deviceName: body.deviceName });
    return { facilityId, ...respond(session) };
  }
}
