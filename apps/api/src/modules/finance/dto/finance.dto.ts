import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MONEY = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;

export class FinanceSettingsDto {
  @ApiProperty({ example: '10', description: 'Platform commission in percent of the order total (0–100).' })
  @IsString() @Matches(/^(100(\.0{1,2})?|[0-9]{1,2}(\.[0-9]{1,2})?)$/, { message: 'commissionPercent must be between 0 and 100' })
  commissionPercent: string;

  @ApiProperty({ example: '50000', description: 'Smallest amount a partner may withdraw, in IDR.' })
  @IsString() @Matches(MONEY, { message: 'minimumWithdrawal must be a non-negative amount with at most 2 decimals' })
  minimumWithdrawal: string;
}

export class CreateWithdrawalDto {
  @ApiProperty({ example: '250000.00', description: 'IDR, at most 2 decimals. Held from the wallet immediately.' })
  @IsString() @Matches(MONEY, { message: 'amount must be a positive amount with at most 2 decimals' })
  amount: string;

  @ApiProperty({ example: 'BCA' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(60) bankName: string;
  @ApiProperty({ example: 'Klinik Sehat Sentosa' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) accountHolder: string;
  @ApiProperty({ example: '1234567890', description: 'Stored encrypted; returned masked.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : value)) @Matches(/^[0-9]{6,24}$/, { message: 'accountNumber must be 6–24 digits' })
  accountNumber: string;
}

export class ApproveWithdrawalDto {
  @ApiProperty({ description: 'Bank transfer reference of the manual payout.' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(100) transferReference: string;
}

export class RejectWithdrawalDto {
  @ApiProperty({ minLength: 5 }) @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class CompleteRefundDto {
  @ApiProperty({ description: 'Reference of the refund made in the Midtrans dashboard.' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(100) reference: string;
}

export class RefundQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'REFUNDED'] }) @IsOptional() @IsIn(['PENDING', 'REFUNDED']) status?: 'PENDING' | 'REFUNDED';
}

export class WithdrawalQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'PAID', 'REJECTED'] }) @IsOptional() @IsIn(['PENDING', 'PAID', 'REJECTED']) status?: 'PENDING' | 'PAID' | 'REJECTED';
}
