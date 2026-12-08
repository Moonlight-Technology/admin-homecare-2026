import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { FULFILLMENT_MODES, type FulfillmentModeName } from '../../catalog/dto/offering.dto';
import { BookingAddressDto, BookingItemDto } from '../../orders/dto/order.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const optional = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

/** The tabs of the app's order list. Together they cover every order exactly once. */
export const ORDER_TABS = ['payment', 'process', 'confirmed', 'on-the-way', 'on-process', 'done', 'cancel'] as const;
export type OrderTab = (typeof ORDER_TABS)[number];

/** Someone other than the customer. For the customer's own visit send `forSelf: true` and no patient. */
export class OrderPatientDto {
  @ApiProperty({ example: 'Siti Rahma' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiPropertyOptional({ example: '081234567890' }) @IsOptional() @Transform(optional) @Matches(/^\+?[0-9][0-9\s-]{6,19}$/, { message: 'phone must be a valid phone number' }) phone?: string | null;
  @ApiProperty({ enum: ['FEMALE', 'MALE'] }) @IsIn(['FEMALE', 'MALE']) sex: 'FEMALE' | 'MALE';
  @ApiProperty({ example: '1988-04-09', description: 'Date only (YYYY-MM-DD).' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'birthDate must be YYYY-MM-DD' }) birthDate: string;
}

/**
 * `POST customer/orders`: one patient, one clinic, one mode, one visit, one or more services of that clinic. Prices,
 * schedule and capacity are checked again on the server. Send an `Idempotency-Key` header per attempt.
 */
export class CustomerCreateOrderDto {
  @ApiProperty({ description: 'true: the customer is the patient (uses the profile). false: send `patient`.' }) @IsBoolean() forSelf: boolean;
  @ApiPropertyOptional({ type: OrderPatientDto, description: 'Required when forSelf is false.' }) @IsOptional() @ValidateNested() @Type(() => OrderPatientDto) patient?: OrderPatientDto;
  @ApiProperty() @IsUUID() facilityId: string;
  @ApiProperty({ enum: FULFILLMENT_MODES }) @IsIn(FULFILLMENT_MODES) mode: FulfillmentModeName;
  @ApiProperty({ example: '2026-12-20T02:00:00.000Z', description: 'Slot start from GET /public/facilities/:id/slots.' }) @IsDateString({ strict: true }) scheduledAt: string;
  @ApiProperty({ type: [BookingItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => BookingItemDto) items: BookingItemDto[];
  @ApiPropertyOptional({ type: BookingAddressDto, description: 'Required for HOMECARE.' }) @IsOptional() @ValidateNested() @Type(() => BookingAddressDto) address?: BookingAddressDto;
  @ApiPropertyOptional({ example: 'HEMAT10', description: 'A code from GET customer/vouchers. The discount comes off the services, never the visit fee; the platform bears it.' }) @IsOptional() @Transform(trim) @Matches(/^[A-Za-z0-9_-]{3,30}$/, { message: 'voucherCode must be 3-30 letters, digits, dash or underscore' }) voucherCode?: string;
}

export class CustomerOrdersQueryDto extends PaginationQueryDto {
  @ApiProperty({ enum: ORDER_TABS, description: 'payment: waiting for payment. process: paid, waiting for the clinic. confirmed. on-the-way. on-process. done. cancel: rejected, cancelled, expired or no-show.' })
  @IsIn(ORDER_TABS) tab: OrderTab;
}

export class CustomerCancelOrderDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @Transform(optional) @IsString() @MaxLength(500) reason?: string | null;
}

export class CustomerReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @Transform(optional) @IsString() @MaxLength(500) notes?: string | null;
}

/** Finished orders imported from the Laravel backend. */
export const ARCHIVE_TABS = ['done', 'cancel'] as const;

export class CustomerArchiveQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ARCHIVE_TABS, description: 'done: completed. cancel: cancelled. Omit for both.' })
  @IsOptional() @IsIn(ARCHIVE_TABS) tab?: (typeof ARCHIVE_TABS)[number];
}
