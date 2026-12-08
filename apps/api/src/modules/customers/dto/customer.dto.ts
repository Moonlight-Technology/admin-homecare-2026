import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export const CUSTOMER_PASSWORD_MIN_LENGTH = 8;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? undefined : typeof value === 'string' ? value.trim() : value);
const normaliseEmail = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined);

const PHONE_HINT = 'Indonesian mobile number: 08…, 628… or +628…';

class DeviceDto {
  @ApiPropertyOptional({ description: 'Random id the app generates once per install.' })
  @IsOptional() @IsString() @MaxLength(128)
  deviceId?: string;

  @ApiPropertyOptional({ example: 'Samsung SM-A515F' })
  @IsOptional() @IsString() @MaxLength(100)
  deviceName?: string;
}

export class CustomerRegisterDto extends DeviceDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name: string;

  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(60) username?: string;

  @ApiPropertyOptional({ description: 'Optional. Login is by phone number.' })
  @IsOptional() @Transform(normaliseEmail) @IsEmail() @MaxLength(254)
  email?: string;

  @ApiProperty({ example: '081234567890', description: PHONE_HINT }) @Transform(trim) @IsString() @MaxLength(20) phoneNumber: string;

  @ApiProperty({ minLength: CUSTOMER_PASSWORD_MIN_LENGTH }) @IsString() @MinLength(CUSTOMER_PASSWORD_MIN_LENGTH) @MaxLength(200) password: string;

  @ApiProperty({ example: '1990-05-17', description: 'Date only (YYYY-MM-DD), in the past.' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate must be YYYY-MM-DD' })
  birthDate: string;

  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(80) placeOfBirth?: string;

  @ApiProperty() @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) address: string;

  @ApiProperty({ example: '31.71.01.1001', description: 'Region code at level 4 (village), from GET /public/regions.' })
  @Transform(trim) @IsString() @MaxLength(20)
  regionCode: string;

  @ApiProperty({ example: '10110' }) @Transform(trim) @Matches(/^\d{5}$/, { message: 'postalCode must be 5 digits' }) postalCode: string;
}

export class CustomerLoginDto extends DeviceDto {
  @ApiProperty({ example: '081234567890', description: PHONE_HINT }) @Transform(trim) @IsString() @MinLength(1) @MaxLength(20) phoneNumber: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) password: string;
}

export class CustomerRefreshDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) refreshToken: string;
}

export class CustomerSendOtpDto {
  @ApiPropertyOptional({ description: `Defaults to the number on the account. Send a different number to change it; it takes effect only after the code is verified. ${PHONE_HINT}` })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  phoneNumber?: string;
}

export class CustomerVerifyOtpDto {
  @ApiProperty() @IsUUID() challengeId: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/, { message: 'code must be 6 digits' }) code: string;
}

export class CustomerUpdateProfileDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) address: string;
  @ApiProperty({ example: '1990-05-17' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate must be YYYY-MM-DD' }) birthDate: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(80) placeOfBirth?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(20) regionCode?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @Matches(/^\d{5}$/, { message: 'postalCode must be 5 digits' }) postalCode?: string;
}

export class CustomerSessionResponse {
  @ApiProperty() accessToken: string;
  @ApiProperty({ description: 'Seconds until the access token expires.' }) expiresIn: number;
  @ApiProperty() refreshToken: string;
  @ApiProperty({ description: 'Seconds until the refresh token expires.' }) refreshExpiresIn: number;
}
