import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { NotificationDeliveryStatus, Prisma } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';
import { RequirePlatform } from '../../common/access/access.decorators';
import { paginate, PaginationQueryDto, skipTake } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { PLATFORM_PERMISSIONS } from '../users-access/permissions.catalog';

class SmsLogQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: NotificationDeliveryStatus })
  @IsOptional()
  @IsEnum(NotificationDeliveryStatus)
  status?: NotificationDeliveryStatus;
}

/** Safe delivery metadata only: no phone number, OTP, or provider response body. */
@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('admin/notifications/sms')
export class NotificationLogsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @RequirePlatform(PLATFORM_PERMISSIONS.auditRead)
  async list(@Query() query: SmsLogQueryDto) {
    const where: Prisma.NotificationDeliveryWhereInput = {
      channel: 'SMS',
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { OR: [
        { providerMessageId: { contains: query.search, mode: 'insensitive' } },
        { lastErrorCode: { contains: query.search, mode: 'insensitive' } },
        { outbox: { entityId: { contains: query.search, mode: 'insensitive' } } },
      ] } : {}),
    };
    const [deliveries, total, queuedOutbox, queuedTotal, heartbeat, pause] = await Promise.all([
      this.prisma.notificationDelivery.findMany({
        where,
        orderBy: [{ createdAt: query.sortOrder }, { id: query.sortOrder }],
        ...skipTake(query),
        select: {
          id: true, status: true, attempts: true, providerMessageId: true, lastErrorCode: true,
          createdAt: true, updatedAt: true, submittedAt: true, acceptedAt: true, availableAt: true,
          outbox: { select: { eventType: true, entityType: true, entityId: true } },
        },
      }),
      this.prisma.notificationDelivery.count({ where }),
      this.prisma.notificationOutbox.findMany({
        where: { eventType: 'PHONE_OTP_REQUESTED', deliveries: { none: {} } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, entityType: true, entityId: true, status: true, createdAt: true, materializedAt: true, skipReason: true },
      }),
      this.prisma.notificationOutbox.count({ where: { eventType: 'PHONE_OTP_REQUESTED', deliveries: { none: {} } } }),
      this.prisma.notificationControl.findFirst({ where: { key: { startsWith: 'worker:' } }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      this.prisma.notificationControl.findUnique({ where: { key: 'channel:SMS' }, select: { reason: true, pausedUntil: true } }),
    ]);
    return {
      ...paginate(deliveries, total, query),
      queuedOutbox,
      queuedTotal,
      workerLastSeenAt: heartbeat?.updatedAt ?? null,
      smsPause: pause?.pausedUntil && pause.pausedUntil > new Date() ? pause : null,
    };
  }
}
