import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentFacility, RequireFacility } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, FacilityScope } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { FACILITY_PERMISSIONS as CLINIC } from '../users-access/permissions.catalog';
import { ArrivalUploadInitDto, ArriveDto, VisitLocationDto } from './dto/order.dto';
import { VisitService } from './visit.service';

const clinicSource = (request: AuthenticatedRequest) => ({ ...auditSource(request, 'FACILITY'), actorId: request.auth!.userId });

/**
 * Homecare travel steps for the partner app. Listing, approving, rejecting, assigning and completing orders use the
 * existing `/clinic/orders/*` routes with the same session.
 */
@ApiTags('Partner')
@Controller('partner/orders/:id')
export class PartnerOrdersController {
  constructor(private readonly visits: VisitService) {}

  @Post('depart')
  @ApiOperation({
    summary: 'Leave for a homecare visit',
    description: 'CONFIRMED orders also start (IN_PROGRESS) and need every service assigned first (422 ORDER_NOT_ASSIGNED). 422 VISIT_NOT_HOMECARE for on-site orders; 409 VISIT_STAGE_INVALID when already departed.',
  })
  @RequireFacility(CLINIC.orderProgress)
  @HttpCode(HttpStatus.OK)
  depart(@CurrentFacility() scope: FacilityScope, @Param('id', ParseUUIDPipe) id: string, @Req() request: AuthenticatedRequest) {
    return this.visits.depart(scope.facilityId, id, clinicSource(request));
  }

  @Post('arrival/upload-init')
  @ApiOperation({ summary: 'Start the proof-of-arrival photo upload', description: 'JPG or PNG, at most 5 MB. PUT the bytes to the returned URL, then call arrive. Only while on the way.' })
  @RequireFacility(CLINIC.orderProgress)
  arrivalUploadInit(@CurrentFacility() scope: FacilityScope, @Param('id', ParseUUIDPipe) id: string, @Body() body: ArrivalUploadInitDto, @Req() request: AuthenticatedRequest) {
    return this.visits.arrivalUploadInit(scope.facilityId, id, body, request.auth!.userId);
  }

  @Post('arrive')
  @ApiOperation({ summary: 'Arrive at the patient', description: 'Attaches the uploaded photo and the optional coordinates. 409 VISIT_NOT_EN_ROUTE unless departed.' })
  @RequireFacility(CLINIC.orderProgress)
  @HttpCode(HttpStatus.OK)
  arrive(@CurrentFacility() scope: FacilityScope, @Param('id', ParseUUIDPipe) id: string, @Body() body: ArriveDto, @Req() request: AuthenticatedRequest) {
    return this.visits.arrive(scope.facilityId, id, body, clinicSource(request));
  }

  @Post('location')
  @ApiOperation({ summary: 'Send the current position while on the way', description: 'Only the latest position is kept. Send at most every ~10 s or 20 m. 409 VISIT_NOT_EN_ROUTE otherwise.' })
  @RequireFacility(CLINIC.orderProgress)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  location(@CurrentFacility() scope: FacilityScope, @Param('id', ParseUUIDPipe) id: string, @Body() body: VisitLocationDto) {
    return this.visits.recordLocation(scope.facilityId, id, body);
  }
}
