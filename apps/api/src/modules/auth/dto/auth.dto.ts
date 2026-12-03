import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_MIN_LENGTH } from '../password.service';

const normaliseEmail = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class LoginDto {
  @ApiProperty({ example: 'admin@nakes.local' })
  @Transform(normaliseEmail)
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;
}

export class ForgotPasswordDto {
  @ApiProperty()
  @Transform(normaliseEmail)
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token: string;

  @ApiProperty({ minLength: PASSWORD_MIN_LENGTH })
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(200)
  password: string;
}

export class AcceptInvitationDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) token: string;
  @ApiProperty({ minLength: PASSWORD_MIN_LENGTH }) @IsString() @MinLength(PASSWORD_MIN_LENGTH) @MaxLength(200) password: string;
}

export class AccessTokenResponse {
  @ApiProperty() accessToken: string;
  @ApiProperty({ description: 'Seconds until the access token expires.' }) expiresIn: number;
}

export class PartnerLoginDto extends LoginDto {
  @ApiPropertyOptional({ description: 'Random id the app generates once per install; lets the user see and revoke sessions per device later.' })
  @IsOptional() @IsString() @MaxLength(128)
  deviceId?: string;

  @ApiPropertyOptional({ example: 'Samsung SM-A515F' })
  @IsOptional() @IsString() @MaxLength(100)
  deviceName?: string;
}

export class PartnerRefreshDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(200) refreshToken: string;
}

export const OTP_PURPOSES = ['PHONE_VERIFICATION'] as const;

export class SendOtpDto {
  @ApiProperty({ example: '081234567890', description: 'Indonesian mobile number: 08…, 628… or +628…' })
  @IsString() @MaxLength(20)
  phone: string;

  @ApiProperty({ enum: OTP_PURPOSES })
  @IsIn(OTP_PURPOSES)
  purpose: (typeof OTP_PURPOSES)[number];
}

export class VerifyOtpDto {
  @ApiProperty({ description: 'challengeId from the send response.' })
  @IsUUID()
  challengeId: string;

  @ApiProperty({ example: '123456' })
  @Matches(/^[0-9]{6}$/, { message: 'code must be 6 digits' })
  code: string;
}

export class PartnerSessionResponse extends AccessTokenResponse {
  @ApiProperty({ description: 'Opaque, single-use. Store it in secure storage and replace it with the one returned by every refresh.' })
  refreshToken: string;

  @ApiProperty({ description: 'Seconds until the refresh token expires if it is not used.' })
  refreshExpiresIn: number;
}
