import { Body, Controller, Get, Patch, Put, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentFacility, RequireFacility } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, FacilityScope } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { ResponsiblePersonDto, UpdateFacilityProfileDto } from '../facilities/dto/facility.dto';
import { FacilitiesService } from '../facilities/facilities.service';
import { FacilityMediaService } from '../facilities/facility-media.service';
import { ResponsiblePersonService } from '../facilities/responsible-person.service';
import { FACILITY_PERMISSIONS as CLINIC } from '../users-access/permissions.catalog';
import { PartnerAvailabilityDto } from './dto/partner.dto';

const clinicSource = (request: AuthenticatedRequest) => ({ ...auditSource(request, 'FACILITY'), actorId: request.auth!.userId });

/** Partner app routes for a clinic; they act on the caller's own facility, resolved from their membership. */
@ApiTags('Partner')
@Controller('partner')
export class PartnerFacilityController {
  constructor(
    private readonly facilities: FacilitiesService,
    private readonly media: FacilityMediaService,
    private readonly responsiblePerson: ResponsiblePersonService,
  ) {}

  @Get('facility/profile')
  @ApiOperation({
    summary: 'Clinic profile for the partner app',
    description: 'One call for the profile screen: clinic details, open/closed switch, logo and gallery (signed links), and the responsible person (masked). Upload or change media through /clinic/profile/media/*.',
  })
  @RequireFacility(CLINIC.profileRead)
  async profile(@CurrentFacility() scope: FacilityScope) {
    const [facility, media, responsiblePerson] = await Promise.all([
      this.facilities.detail(scope.facilityId),
      this.media.list(scope.facilityId),
      this.responsiblePerson.get(scope.facilityId),
    ]);
    return { ...facility, media, responsiblePerson };
  }

  @Patch('facility/profile')
  @ApiOperation({
    summary: 'Update the clinic profile',
    description: 'Same rules as PATCH /clinic/profile: send only changed fields; locked while under review (409 FACILITY_LOCKED_FOR_REVIEW); the legal identity is locked after verification (422 VERIFIED_FIELDS_LOCKED). Returns the full partner profile.',
  })
  @RequireFacility(CLINIC.profileUpdate)
  async updateProfile(@CurrentFacility() scope: FacilityScope, @Body() body: UpdateFacilityProfileDto, @Req() request: AuthenticatedRequest) {
    await this.facilities.updateProfile(scope.facilityId, body, clinicSource(request), 'CLINIC');
    return this.profile(scope);
  }

  @Get('facility/responsible-person')
  @ApiOperation({ summary: 'The clinic responsible person (CEO / PIC)', description: 'NIK and NIP are masked. null when not filled in yet.' })
  @RequireFacility(CLINIC.profileRead)
  getResponsiblePerson(@CurrentFacility() scope: FacilityScope) {
    return this.responsiblePerson.get(scope.facilityId);
  }

  @Put('facility/responsible-person')
  @ApiOperation({
    summary: 'Set the clinic responsible person',
    description: 'Send the whole record including NIK each time. Locked while the clinic is under review (409 FACILITY_LOCKED_FOR_REVIEW) and after verification (422 VERIFIED_FIELDS_LOCKED).',
  })
  @RequireFacility(CLINIC.profileUpdate)
  setResponsiblePerson(@CurrentFacility() scope: FacilityScope, @Body() body: ResponsiblePersonDto, @Req() request: AuthenticatedRequest) {
    return this.responsiblePerson.upsert(scope.facilityId, body, clinicSource(request), 'CLINIC');
  }

  @Put('availability')
  @ApiOperation({
    summary: 'Open or close the clinic for new bookings',
    description: 'Closed clinics stay in the public catalog with acceptingBookings=false, show no public slots, and reject new bookings. Orders already placed continue. Sending the current value changes nothing.',
  })
  @RequireFacility(CLINIC.scheduleManage)
  availability(@CurrentFacility() scope: FacilityScope, @Body() body: PartnerAvailabilityDto, @Req() request: AuthenticatedRequest) {
    return this.facilities.setAcceptingBookings(scope.facilityId, body.acceptingBookings, clinicSource(request));
  }
}
