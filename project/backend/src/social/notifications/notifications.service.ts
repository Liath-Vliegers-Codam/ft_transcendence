import { forwardRef, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SocialGateway } from '../social.gateway';

export interface CreateNotificationInput {
  type: string;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => SocialGateway))
    private readonly gateway: SocialGateway,
  ) {}

  async notify(userId: string, input: CreateNotificationInput) {
    const notification = await this.prisma.notification.create({
      data: {
        userId,
        type: input.type,
        title: input.title,
        body: input.body,
        data: input.data,
      },
    });

    this.gateway.emitToUser(userId, 'notification:new', notification);
    return notification;
  }

  /** notify() with the acting user's display name added to `data.username` for client-side rendering. */
  async notifyFrom(userId: string, actorId: string, input: CreateNotificationInput) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { username: true, displayName: true },
    });
    const username = actor ? actor.displayName || actor.username : '';
    const data = (input.data && typeof input.data === 'object' && !Array.isArray(input.data))
      ? input.data
      : {};
    return this.notify(userId, { ...input, data: { ...data, username } });
  }

  async list(userId: string, page = 1, limit = 30) {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const safePage = Math.max(page, 1);

    const [data, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
      }),
      this.prisma.notification.count({ where: { userId } }),
      this.unreadCount(userId),
    ]);

    return {
      data,
      unreadCount,
      meta: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) },
    };
  }

  async unreadCount(userId: string) {
    return this.prisma.notification.count({ where: { userId, isRead: false } });
  }

  async markAsRead(notificationId: string, userId: string) {
    const notification = await this.prisma.notification.findUnique({ where: { id: notificationId } });
    if (!notification) throw new NotFoundException('errors.notifications.notFound');
    if (notification.userId !== userId) throw new ForbiddenException('errors.notifications.forbidden');

    const updated = await this.prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true },
    });

    // A user can have several tabs/devices open, each holding its own socket
    // (see SocialGateway) — broadcast so the read state doesn't go stale on
    // the ones that didn't trigger this call.
    this.gateway.emitToUser(userId, 'notification:read', { id: notificationId });
    return updated;
  }

  async markAllAsRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });

    this.gateway.emitToUser(userId, 'notifications:allRead', {});
    return result;
  }
}
