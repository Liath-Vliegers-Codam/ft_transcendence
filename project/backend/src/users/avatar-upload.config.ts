import { memoryStorage } from 'multer';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';

export const AVATAR_DIR = path.join(process.cwd(), 'uploads', 'avatars');
export const AVATAR_URL_PREFIX = '/uploads/avatars/';

// Kept in memory so the bytes can be sniffed before anything touches disk —
// the client-supplied name and MIME type are never trusted.
export const avatarUploadOptions = {
  storage: memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024,
  },
};

type AvatarExt = 'png' | 'jpg' | 'webp';

function detectImageType(buf: Buffer): AvatarExt | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/** Validates the upload by magic bytes and writes it under a server-generated name; returns its public URL. */
export async function saveAvatar(file: Express.Multer.File): Promise<string> {
  const ext = file?.buffer ? detectImageType(file.buffer) : null;
  if (!ext) {
    throw new BadRequestException('errors.avatar.invalidType');
  }
  const filename = `${randomUUID()}.${ext}`;
  await fs.mkdir(AVATAR_DIR, { recursive: true });
  await fs.writeFile(path.join(AVATAR_DIR, filename), file.buffer, { flag: 'wx' });
  return `${AVATAR_URL_PREFIX}${filename}`;
}

/**
 * Deletes a previously stored avatar. Only a plain basename under
 * AVATAR_DIR is ever unlinked, so a tampered DB value can't point it at
 * another file. External (OAuth) avatar URLs are ignored.
 */
export async function removeAvatarFile(avatarUrl: string | null | undefined): Promise<void> {
  if (!avatarUrl || !avatarUrl.startsWith(AVATAR_URL_PREFIX)) return;
  const name = avatarUrl.slice(AVATAR_URL_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?$/.test(name)) return;
  const target = path.join(AVATAR_DIR, name);
  if (path.dirname(target) !== AVATAR_DIR) return;
  await fs.unlink(target).catch(() => undefined);
}
