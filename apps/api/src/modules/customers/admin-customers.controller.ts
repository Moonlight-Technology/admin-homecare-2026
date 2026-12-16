import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { RequirePlatform } from '../../common/access/access.decorators';
import { PLATFORM_PERMISSIONS } from '../users-access/permissions.catalog';
import { AdminCustomersService } from './admin-customers.service';

export class AdminCustomersQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['verified', 'unverified'])
  verification?: 'verified' | 'unverified';

  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status?: 'ACTIVE' | 'SUSPENDED';
}

@ApiTags('Admin: Customers')
@Controller('admin/customers')
export class AdminCustomersController {
  constructor(private readonly customers: AdminCustomersService) {}

  @Get()
  @RequirePlatform(PLATFORM_PERMISSIONS.platformUserRead)
  @ApiOperation({ summary: 'Monitor customer registrations, phone verification and last activity.' })
  list(@Query() query: AdminCustomersQueryDto) {
    return this.customers.list(query);
  }
}
