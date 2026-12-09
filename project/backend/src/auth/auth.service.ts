import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import {
  RegisterDto,
  LoginDto,
} from './dto/auth.dto';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { OTP } from 'otplib';
import { encryptSecret, decryptSecret } from '../common/crypto/secret-cipher';
import { NotificationsService } from '../social/notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { setSocketTokenVersionLookup } from '../common/ws/ws-auth.util';
import { JwtPayload } from './jwt-payload.interface';

interface OAuthProfile {
  provider: string;
  providerId: string;
  email: string;
  displayName?: string;
  /** Whether the provider itself asserts the user owns this email. */
  emailVerified?: boolean;
}

interface TokenSubject {
  id: string;
  email: string;
  twoFactorEnabled: boolean;
  tokenVersion: number;
}

const MAX_2FA_LOGIN_ATTEMPTS = 5;

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly otp = new OTP();
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly notifications: NotificationsService,
    private readonly usersService: UsersService,
  ) {}

  onModuleInit() {
    setSocketTokenVersionLookup((userId) => this.getTokenVersion(userId));
  }

  /** Never throws — returns null for a missing/expired/invalid/revoked token instead. */
  async getSessionUser(accessToken: string | undefined) {
    if (!accessToken) return null;
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(
        accessToken,
        { secret: process.env.JWT_ACCESS_SECRET },
      );
      const currentVersion = await this.getTokenVersion(payload.sub);
      if (currentVersion === null || payload.tv !== currentVersion) return null;
      return await this.usersService.getMe(payload.sub);
    } catch {
      return null;
    }
  }

  /** Current User.tokenVersion, or null if the user no longer exists. */
  async getTokenVersion(userId: string): Promise<number | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tokenVersion: true },
    });
    return user?.tokenVersion ?? null;
  }

  private normalizeEmail(email: string) {
    return email.trim().toLowerCase();
  }

  // Exact match first (new rows are stored lowercase); the case-insensitive
  // fallback keeps older mixed-case rows reachable.
  private async findUserByEmail(email: string) {
    const normalized = this.normalizeEmail(email);
    return (
      (await this.prisma.user.findUnique({ where: { email: normalized } })) ??
      (await this.prisma.user.findFirst({
        where: { email: { equals: normalized, mode: 'insensitive' } },
        orderBy: { createdAt: 'asc' },
      }))
    );
  }

  private async notifyBestEffort(
    userId: string,
    input: Parameters<NotificationsService['notify']>[1],
  ) {
    try {
      await this.notifications.notify(userId, input);
    } catch (err) {
      this.logger.warn(`Failed to notify ${userId}: ${err}`);
    }
  }

  async register(dto: RegisterDto) {
    const email = this.normalizeEmail(dto.email);
    const [emailOwner, usernameOwner] = await Promise.all([
      this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true },
      }),
      this.prisma.user.findFirst({
        where: { username: { equals: dto.username, mode: 'insensitive' } },
        select: { id: true },
      }),
    ]);

    if (emailOwner) throw new ConflictException('auth.emailTaken');
    if (usernameOwner) throw new ConflictException('auth.usernameTaken');

    const passwordHash = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.user.create({
      data: {
        email,
        username: dto.username,
        passwordHash,
        language: dto.language || 'en',
        isOnline: true,
      },
    });

    const tokens = await this.generateTokens(user);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return { ...tokens, language: user.language };
  }

  async login(dto: LoginDto) {
    const user = await this.findUserByEmail(dto.email);
    if (!user || !user.passwordHash)
      throw new UnauthorizedException('auth.invalidCredentials');

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) throw new UnauthorizedException('auth.invalidCredentials');

    if (user.twoFactorEnabled) {
      // Single-use: verifyLogin2FA only accepts the jti stored here and
      // clears it on success, so a captured loginToken + code can't be replayed.
      const jti = randomUUID();
      await this.prisma.user.update({
        where: { id: user.id },
        data: { pendingLoginJti: jti, pendingLoginAttempts: 0 },
      });
      const loginToken = await this.jwtService.signAsync(
        { sub: user.id, purpose: '2fa-pending', jti },
        { expiresIn: '5m', secret: process.env.JWT_LOGIN_SECRET },
      );
      return { requires2FA: true, loginToken };
    }

    const tokens = await this.generateTokens(user);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        isOnline: true,
        lastSeen: new Date(),
      },
    });

    return { ...tokens, language: user.language };
  }

  async refreshTokens(refreshToken: string) {
    let payload: JwtPayload;

    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const user = await this.prisma.user.findUnique({
      where: {
        id: payload.sub,
      },
      select: {
        id: true,
        email: true,
        twoFactorEnabled: true,
        tokenVersion: true,
        hashedRefreshToken: true,
      },
    });

    if (
      !user ||
      !user.hashedRefreshToken ||
      payload.tv !== user.tokenVersion ||
      !this.safeEqual(this.hashToken(refreshToken), user.hashedRefreshToken)
    ) {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const tokens = await this.generateTokens(user);

    // Conditional on the digest just matched, so two concurrent refreshes
    // with the same token can't both succeed.
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        hashedRefreshToken: user.hashedRefreshToken,
        tokenVersion: user.tokenVersion,
      },
      data: { hashedRefreshToken: this.hashToken(tokens.refreshToken) },
    });
    if (count === 0) {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    return tokens;
  }

  async generate2FASecret(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('auth.errors.userNotFound');
    if (user.twoFactorEnabled) {
      throw new BadRequestException('auth.errors.twoFactorAlreadyEnabled');
    }

    const secret = this.otp.generateSecret();
    const otpauthUrl = this.otp.generateURI({
      issuer: 'TranscendenceTrading',
      label: user.email,
      secret,
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: encryptSecret(secret) },
    });

    return { secret, otpauthUrl };
  }

  async verifyLogin2FA(loginToken: string, code: string) {
    let payload: { sub: string; purpose?: string; jti?: string };
    try {
      payload = await this.jwtService.verifyAsync(loginToken, {
        secret: process.env.JWT_LOGIN_SECRET,
      });
    } catch {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const jti = payload.jti;
    if (payload.purpose !== '2fa-pending' || !jti) {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (
      !user ||
      !user.twoFactorEnabled ||
      !user.twoFactorSecret ||
      !user.pendingLoginJti ||
      !this.safeEqual(jti, user.pendingLoginJti)
    ) {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const valid = await this.verifyTotp(user.twoFactorSecret, code);
    if (!valid) {
      const { pendingLoginAttempts } = await this.prisma.user.update({
        where: { id: user.id },
        data: { pendingLoginAttempts: { increment: 1 } },
        select: { pendingLoginAttempts: true },
      });
      if (pendingLoginAttempts >= MAX_2FA_LOGIN_ATTEMPTS) {
        // Burn the pending login: the user has to go back through the password step.
        await this.prisma.user.updateMany({
          where: { id: user.id, pendingLoginJti: jti },
          data: { pendingLoginJti: null, pendingLoginAttempts: 0 },
        });
        throw new UnauthorizedException('auth.errors.twoFactorAttemptsExceeded');
      }
      throw new UnauthorizedException('auth.errors.invalid2faCode');
    }

    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, pendingLoginJti: jti },
      data: { pendingLoginJti: null, pendingLoginAttempts: 0 },
    });
    if (count === 0) {
      throw new UnauthorizedException('auth.errors.accessDenied');
    }

    const tokens = await this.generateTokens(user);
    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return { ...tokens, language: user.language };
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });

    if (!user?.passwordHash) {
      throw new BadRequestException('auth.errors.noPasswordToChange');
    }

    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) {
      throw new UnauthorizedException('auth.errors.wrongCurrentPassword');
    }

    if (currentPassword === newPassword) {
      throw new BadRequestException('auth.errors.passwordSameAsOld');
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    // Bumping tokenVersion kills every other session; the caller gets a fresh
    // pair so the session that made the change stays logged in.
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        tokenVersion: { increment: 1 },
        pendingLoginJti: null,
        pendingLoginAttempts: 0,
      },
      select: { id: true, email: true, twoFactorEnabled: true, tokenVersion: true },
    });
    const tokens = await this.generateTokens(updated);
    await this.updateRefreshToken(updated.id, tokens.refreshToken);

    await this.notifyBestEffort(userId, {
      type: 'password_changed',
      title: 'Password updated',
      body: 'Your account password was changed.',
    });

    return tokens;
  }

  async enable2FA(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.twoFactorSecret)
      throw new BadRequestException('auth.errors.setupNotInitiated');

    const valid = await this.verifyTotp(user.twoFactorSecret, code);
    if (!valid) throw new UnauthorizedException('auth.errors.invalid2faCode');

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: true },
    });

    await this.notifyBestEffort(userId, {
      type: 'two_factor_enabled',
      title: 'Two-factor authentication enabled',
      body: '2FA is now required when you sign in.',
    });

    return { success: true };
  }

  async disable2FA(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
      throw new BadRequestException('auth.errors.twoFactorNotActive');
    }

    const valid = await this.verifyTotp(user.twoFactorSecret, code);
    if (!valid) throw new UnauthorizedException('auth.errors.invalid2faCode');

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabled: false, twoFactorSecret: null },
    });

    await this.notifyBestEffort(userId, {
      type: 'two_factor_disabled',
      title: 'Two-factor authentication disabled',
      body: '2FA was turned off for your account.',
    });

    return { success: true };
  }

  // Legacy rows created before secrets were encrypted at rest (or any
  // corrupted ciphertext) would otherwise throw out of decryptSecret and
  // surface as a 500 instead of a clean "wrong code" 401.
  private async verifyTotp(encryptedSecret: string, code: string): Promise<boolean> {
    let secret: string;
    try {
      secret = decryptSecret(encryptedSecret);
    } catch {
      return false;
    }
    const result = await this.otp.verify({ token: code, secret });
    return result.valid;
  }

  // SHA-256 rather than bcrypt: bcrypt only reads the first 72 bytes, and all
  // of a user's JWTs share a much longer prefix, so any old token matched.
  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private safeEqual(a: string, b: string) {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
  }

  private async updateRefreshToken(userId: string, rt: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { hashedRefreshToken: this.hashToken(rt) },
    });
  }

  private async generateTokens(user: TokenSubject) {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      is2faActive: user.twoFactorEnabled,
      tv: user.tokenVersion,
    };
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        expiresIn: '15m',
        secret: process.env.JWT_ACCESS_SECRET,
      }),
      this.jwtService.signAsync(
        { ...payload, jti: randomUUID() },
        {
          expiresIn: '7d',
          secret: process.env.JWT_REFRESH_SECRET,
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  async logout(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        hashedRefreshToken: null,
        tokenVersion: { increment: 1 },
        pendingLoginJti: null,
        isOnline: false,
        lastSeen: new Date(),
      },
    });
  }

  async validateOAuthLogin(profile: OAuthProfile) {
    const { provider, providerId, displayName } = profile;

    if (!profile.email) {
      throw new BadRequestException('auth.errors.oauthEmailMissing');
    }
    const email = this.normalizeEmail(profile.email);

    let user = await this.findUserByEmail(email);

    if (user) {
      user = await this.linkOAuthAccount(user, profile);
    } else {
      const username = await this.generateUniqueUsername(
        displayName || `${provider}_user`,
      );

      try {
        user = await this.prisma.user.create({
          data: {
            email,
            username,
            oauthProvider: provider,
            oauthId: providerId,
          },
        });
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002' &&
          (err.meta?.target as string[])?.includes('email')
        ) {
          const existingUser = await this.findUserByEmail(email);

          if (!existingUser) {
            throw new ConflictException('auth.errors.oauthConflict');
          }

          user = await this.linkOAuthAccount(existingUser, profile);
        } else {
          throw err;
        }
      }
    }

    const tokens = await this.generateTokens(user);
    await this.updateRefreshToken(user.id, tokens.refreshToken);
    return tokens;
  }

  // Matching on email alone would let anyone who gets an unverified address
  // onto a provider account sign in as the existing owner of that email.
  private async linkOAuthAccount<
    T extends { id: string; oauthProvider: string | null; oauthId: string | null },
  >(user: T, profile: OAuthProfile) {
    if (
      user.oauthProvider === profile.provider &&
      user.oauthId === profile.providerId
    ) {
      return user;
    }
    if (profile.emailVerified !== true) {
      throw new UnauthorizedException('auth.errors.oauthEmailNotVerified');
    }
    if (!user.oauthProvider) {
      return this.prisma.user.update({
        where: { id: user.id },
        data: { oauthProvider: profile.provider, oauthId: profile.providerId },
      });
    }
    return user;
  }

  private async generateUniqueUsername(base: string): Promise<string> {
    const slug = base.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'user';
    let candidate = slug;
    let suffix = 0;

    while (
      await this.prisma.user.findFirst({
        where: { username: { equals: candidate, mode: 'insensitive' } },
        select: { id: true },
      })
    ) {
      suffix += 1;
      candidate = `${slug}${suffix}`;
    }
    return candidate;
  }
}
