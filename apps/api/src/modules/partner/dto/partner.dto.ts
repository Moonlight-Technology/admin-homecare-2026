import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { PartnerSessionResponse } from '../../auth/dto/auth.dto';
import { FacilityProfileDto, RegistrationOwnerDto, ResponsiblePersonDto } from '../../facilities/dto/facility.dto';

/**
 * `POST /partner/register/facility`: everything the app's registration form collects, in one request. Documents are
 * uploaded afterwards with the returned session (`/clinic/documents/*`), then submitted (`/clinic/verification/submit`).
 */
export class PartnerFacilityRegistrationDto {
  @ApiProperty({ type: RegistrationOwnerDto, description: 'The sign-in account. Its phone is verified separately by SMS code.' })
  @ValidateNested() @Type(() => RegistrationOwnerDto)
  owner: RegistrationOwnerDto;

  @ApiProperty({ type: FacilityProfileDto })
  @ValidateNested() @Type(() => FacilityProfileDto)
  facility: FacilityProfileDto;

  @ApiProperty({ type: ResponsiblePersonDto })
  @ValidateNested() @Type(() => ResponsiblePersonDto)
  responsiblePerson: ResponsiblePersonDto;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) deviceId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) deviceName?: string;
}

export class PartnerRegistrationResponse extends PartnerSessionResponse {
  @ApiProperty() facilityId: string;
}

export class PartnerAvailabilityDto {
  @ApiProperty({ description: 'false closes the clinic for new bookings; existing orders are not affected.' })
  @IsBoolean()
  acceptingBookings: boolean;
}
