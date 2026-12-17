import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { CurrentCustomer, RequireCustomer } from '../../common/access/access.decorators';
import type { CustomerContext } from '../../common/access/auth-context';
import { CustomerConsultationsService } from './customer-consultations.service';

class SendConsultationMessageDto {
  @ApiProperty({ maxLength: 2000 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MinLength(1) @MaxLength(2000)
  message: string;
}

@ApiTags('Customer: Consultations')
@ApiBearerAuth()
@Controller('customer/consultations')
export class CustomerConsultationsController {
  constructor(private readonly consultations: CustomerConsultationsService) {}

  @Get()
  @ApiOperation({ summary: 'List own Firestore consultation rooms', description: 'Includes rooms stored under the customer UUID or the imported Laravel customer id.' })
  @RequireCustomer()
  list(@CurrentCustomer() customer: CustomerContext) {
    return this.consultations.list(customer.customerId);
  }

  @Get(':roomId')
  @RequireCustomer()
  get(@CurrentCustomer() customer: CustomerContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.consultations.get(customer.customerId, roomId);
  }

  @Post(':roomId/messages')
  @ApiOperation({ summary: 'Send a customer message to an owned consultation room' })
  @RequireCustomer()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  send(@CurrentCustomer() customer: CustomerContext, @Param('roomId', ParseUUIDPipe) roomId: string, @Body() body: SendConsultationMessageDto) {
    return this.consultations.send(customer.customerId, roomId, body.message);
  }

  @Delete(':roomId')
  @ApiOperation({ summary: 'Finish and delete an owned consultation room', description: 'Matches the existing customer app behavior; the chat history is deleted.' })
  @RequireCustomer()
  finish(@CurrentCustomer() customer: CustomerContext, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.consultations.finish(customer.customerId, roomId);
  }
}
