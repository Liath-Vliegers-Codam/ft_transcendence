import { Controller, Get, Put, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser('userId') userId: string, @Query() { page, limit }: PaginationQueryDto) {
    return this.notifications.list(userId, page, limit);
  }

  @Get('unread-count')
  unreadCount(@CurrentUser('userId') userId: string) {
    return this.notifications.unreadCount(userId);
  }

  @Put(':id/read')
  markAsRead(@CurrentUser('userId') userId: string, @Param('id', UuidParamPipe) id: string) {
    return this.notifications.markAsRead(id, userId);
  }

  @Put('read-all')
  markAllAsRead(@CurrentUser('userId') userId: string) {
    return this.notifications.markAllAsRead(userId);
  }
}
