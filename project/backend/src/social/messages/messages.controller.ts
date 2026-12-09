import { Body, Controller, Get, Logger, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe';
import { MessagesService } from './messages.service';
import { NotificationsService, CreateNotificationInput } from '../notifications/notifications.service';
import { SocialGateway } from '../social.gateway';
import { GetConversationQueryDto, SendMessageDto } from './dto/messages.dto';

@Controller('messages')
@UseGuards(JwtAuthGuard)
export class MessagesController {
  private readonly logger = new Logger(MessagesController.name);

  constructor(
    private readonly messagesService: MessagesService,
    private readonly notifications: NotificationsService,
    private readonly socialGateway: SocialGateway,
  ) {}

  private async notifyBestEffort(userId: string, actorId: string, input: CreateNotificationInput) {
    try {
      await this.notifications.notifyFrom(userId, actorId, input);
    } catch (err) {
      this.logger.warn(`Failed to send notification to ${userId}: ${err}`);
    }
  }

  // REST fallback for sending a message (the primary path is the
  // `message:send` websocket event) — kept in sync so a message sent
  // through either path shows up live for a connected recipient.
  @Post(':otherUserId')
  async sendMessage(
    @CurrentUser('userId') senderId: string,
    @Param('otherUserId', UuidParamPipe) otherUserId: string,
    @Body() dto: SendMessageDto,
  ) {
    const message = await this.messagesService.sendMessage(senderId, otherUserId, dto.content);

    this.socialGateway.emitToUser(otherUserId, 'message:new', message);
    this.socialGateway.emitToUser(senderId, 'message:new', message);

    await this.notifyBestEffort(otherUserId, senderId, {
      type: 'message',
      title: 'New message',
      body: message.content.slice(0, 80),
      data: { fromUserId: senderId },
    });
    return message;
  }

  // Must come before the ':otherUserId' route below, or Nest would try to
  // match "unread-counts" itself as a user id.
  @Get('unread-counts')
  getUnreadCounts(@CurrentUser('userId') userId: string) {
    return this.messagesService.getUnreadCounts(userId);
  }

  @Get(':otherUserId')
  getConversation(
    @CurrentUser('userId') userId: string,
    @Param('otherUserId', UuidParamPipe) otherUserId: string,
    @Query() { limit, before }: GetConversationQueryDto,
  ) {
    return this.messagesService.getConversation(userId, otherUserId, limit, before);
  }

  @Put(':otherUserId/read')
  markAsRead(
    @CurrentUser('userId') userId: string,
    @Param('otherUserId', UuidParamPipe) otherUserId: string,
  ) {
    return this.messagesService.markAsRead(userId, otherUserId);
  }
}
