import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { removeAvatarFile, saveAvatar } from './avatar-upload.config';
import { NotificationsService } from '../social/notifications/notifications.service';

const PUBLIC_PROFILE_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isOnline: true,
  lastSeen: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

const OWN_PROFILE_SELECT = {
  ...PUBLIC_PROFILE_SELECT,
  email: true,
  balance: true,
  language: true,
  twoFactorEnabled: true,
  oauthProvider: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  // A notification failure here is a secondary side-effect of an already
  // successful profile/balance change and shouldn't turn that into a 500.
  private async notifyBestEffort(userId: string, input: Parameters<NotificationsService['notify']>[1]) {
    try {
      await this.notifications.notify(userId, input);
    } catch (err) {
      this.logger.warn(`Failed to notify ${userId}: ${err}`);
    }
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: OWN_PROFILE_SELECT,
    });
    if (!user) throw new NotFoundException('errors.common.userNotFound');
    return user;
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.username) {
      // The unique index is case-sensitive; compare case-insensitively so
      // "EVALUATOR1" can't be claimed while "evaluator1" exists.
      const existing = await this.prisma.user.findFirst({
        where: { username: { equals: dto.username, mode: 'insensitive' }, NOT: { id: userId } },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException('errors.users.usernameTaken');
      }
    }

    try {
      const updated = await this.prisma.user.update({
        where: { id: userId },
        data: dto,
        select: OWN_PROFILE_SELECT,
      });

      // Only a real profile change is worth a notification — this endpoint
      // is also how the language switcher persists its choice, and nobody
      // needs to be told they changed their own language.
      if (dto.username !== undefined || dto.displayName !== undefined) {
        await this.notifyBestEffort(userId, {
          type: 'profile_updated',
          title: 'Profile updated',
          body: 'Your profile information was updated.',
          data: { username: updated.displayName || updated.username },
        });
      }

      return updated;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
        throw new NotFoundException('errors.common.userNotFound');
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('errors.users.usernameTaken');
      }
      throw e;
    }
  }

  async updateAvatar(userId: string, file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('errors.avatar.noFile');
    }

    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatarUrl: true },
    });

    const avatarUrl = await saveAvatar(file);

    let updated: Prisma.UserGetPayload<{ select: typeof OWN_PROFILE_SELECT }>;
    try {
      updated = await this.prisma.user.update({
        where: { id: userId },
        data: { avatarUrl },
        select: OWN_PROFILE_SELECT,
      });
    } catch (e) {
      await removeAvatarFile(avatarUrl);
      throw e;
    }

    await removeAvatarFile(current?.avatarUrl);

    await this.notifyBestEffort(userId, {
      type: 'avatar_updated',
      title: 'Profile updated',
      body: 'Your avatar was updated.',
      data: { username: updated.displayName || updated.username },
    });

    return updated;
  }

  async getPublicProfile(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: PUBLIC_PROFILE_SELECT,
    });
    if (!user) throw new NotFoundException('errors.common.userNotFound');
    return user;
  }

  async searchUsers(requesterId: string, query: SearchUsersDto) {
    const { q, page = 1, limit = 20 } = query;

    // Prisma's `contains` becomes a LIKE without escaping, so a bare "%" or
    // "_" would match every user.
    const pattern = q?.replace(/[\\%_]/g, (c) => `\\${c}`);

    const where: Prisma.UserWhereInput = {
      NOT: { id: requesterId },
      ...(pattern
        ? {
            OR: [
              { username: { contains: pattern, mode: 'insensitive' } },
              { displayName: { contains: pattern, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: PUBLIC_PROFILE_SELECT,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { username: 'asc' },
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async addBalance(userId: string, amount: number) {
    if (amount <= 0) {
      throw new BadRequestException('errors.deposit.tooSmall');
    }
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        // totalDeposited is tracked separately from balance so P&L
        // calculations (portfolio, leaderboard) can subtract it back out —
        // otherwise a deposit would show up as fake trading profit.
        data: { balance: { increment: amount }, totalDeposited: { increment: amount } },
        select: OWN_PROFILE_SELECT,
      });

      await this.notifyBestEffort(userId, {
        type: 'deposit',
        title: 'Deposit successful',
        body: `Your account was credited $${amount.toFixed(2)}.`,
        data: { amount },
      });

      return user;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
        throw new NotFoundException('errors.common.userNotFound');
      }
      throw e;
    }
  }
}
