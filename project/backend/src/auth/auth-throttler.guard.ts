import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { isIP } from 'net';
import type { Request } from 'express';

function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd');
}

/**
 * Behind Caddy every request arrives from the proxy container, so keying on
 * the socket address would put all clients in one bucket. Caddy (no
 * trusted_proxies configured) overwrites X-Forwarded-For with the address it
 * saw, so the right-most entry is the real client. The header is only trusted
 * when the direct peer is on a private network, i.e. the proxy itself;
 * otherwise a directly-connecting client could spoof it to dodge the limit.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    const { socket, ip, headers } = req as Request;
    const peer = socket?.remoteAddress ?? ip ?? 'unknown';
    const header = headers?.['x-forwarded-for'];
    const raw = Array.isArray(header) ? header.join(',') : header;

    if (raw && isPrivateAddress(peer)) {
      const hops = raw
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean);
      const client = hops[hops.length - 1];
      if (client && isIP(client)) return Promise.resolve(client);
    }
    return Promise.resolve(peer);
  }
}

export const ONE_MINUTE_MS = 60_000;
