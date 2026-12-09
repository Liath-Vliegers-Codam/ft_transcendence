import { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/** Returns the user's current tokenVersion, or null if the user no longer exists. */
export type TokenVersionLookup = (userId: string) => Promise<number | null>;

// Registered by AuthService at startup so the gateways can keep calling
// getUserIdFromSocket(client, jwtService) without also injecting Prisma.
let tokenVersionLookup: TokenVersionLookup | null = null;

export function setSocketTokenVersionLookup(lookup: TokenVersionLookup) {
  tokenVersionLookup = lookup;
}

/**
 * Verifies the access_token cookie on a socket handshake and returns the
 * authenticated userId, or null if missing/invalid/revoked. Never trust a
 * userId the client sends itself (e.g. in handshake.query) — it has to come
 * from a verified JWT, the same as REST requests.
 */
export async function getUserIdFromSocket(
  client: Socket,
  jwtService: JwtService,
): Promise<string | null> {
  const token = parseCookie(client.handshake.headers.cookie, 'access_token');
  if (!token) return null;

  try {
    const payload = await jwtService.verifyAsync<{ sub: string; tv?: number }>(
      token,
      { secret: process.env.JWT_ACCESS_SECRET },
    );
    if (!payload.sub || !tokenVersionLookup) return null;

    const currentVersion = await tokenVersionLookup(payload.sub);
    if (currentVersion === null || payload.tv !== currentVersion) return null;

    return payload.sub;
  } catch {
    return null;
  }
}
