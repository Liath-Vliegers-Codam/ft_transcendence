import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { PriceFeedGateway } from '../websocket/price-feed.gateway';

type CoinGeckoMarket = {
  id?: string;
  current_price?: number;
  price_change_percentage_24h?: number;
  total_volume?: number;
  market_cap?: number;
  high_24h?: number;
  low_24h?: number;
};

type HistoryCacheEntry = {
  data: Array<[number, number]>;
  fetchedAt: number;
};

type Tick = { assetId: string; price: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const HISTORY_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT_BACKOFF_START_MS = 60 * 1000;
const RATE_LIMIT_BACKOFF_MAX_MS = 5 * 60 * 1000;
const MARKET_CAP_TTL_MS = 24 * 60 * 60 * 1000;
const TICK_RETENTION_DAYS = 90;
// Finnhub free tier: 60 req/min, shared by the quote and profile2 calls.
const FINNHUB_DELAY_MS = 200;

@Injectable()
export class MarketDataService {
  private readonly logger = new Logger(MarketDataService.name);

  // Shared by the price cron and history requests: both draw from the same
  // CoinGecko quota, so a 429 on either pauses both.
  private coingeckoBlockedUntil = 0;
  private coingeckoBackoffMs = 0;

  private readonly historyCache = new Map<string, HistoryCacheEntry>();
  private readonly historyInFlight = new Map<
    string,
    Promise<Array<[number, number]>>
  >();

  // In-memory is enough: a restart just re-fetches each profile once.
  private readonly marketCapFetchedAt = new Map<string, number>();

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    @Optional() private priceFeed: PriceFeedGateway,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async fetchCryptoPrices(): Promise<void> {
    if (this.isCoingeckoBlocked()) return;

    try {
      const cryptoAssets = await this.prisma.asset.findMany({
        where: { type: 'CRYPTO', isActive: true },
      });

      if (cryptoAssets.length === 0) return;

      const ids = cryptoAssets
        .map((a) => a.coingeckoId)
        .filter(Boolean)
        .join(',');

      const url = `${this.coingeckoBaseUrl()}/coins/markets?vs_currency=usd&ids=${ids}`;

      const response = await fetch(url, { headers: this.coingeckoHeaders() });

      if (!response.ok) {
        this.handleCoingeckoError(response, 'markets');
        return;
      }
      this.coingeckoBackoffMs = 0;

      const raw: unknown = await response.json();
      const markets: CoinGeckoMarket[] = Array.isArray(raw)
        ? (raw as CoinGeckoMarket[])
        : [];
      const dataById = new Map(markets.map((m) => [m.id, m]));
      const ticks: Tick[] = [];

      for (const asset of cryptoAssets) {
        if (!asset.coingeckoId) continue;
        const p = dataById.get(asset.coingeckoId);
        if (!p || typeof p.current_price !== 'number') continue;

        await this.prisma.asset.update({
          where: { id: asset.id },
          data: {
            currentPrice: p.current_price,
            change24h: p.price_change_percentage_24h ?? 0,
            volume24h: p.total_volume ?? 0,
            marketCap: p.market_cap ?? 0,
            high24h: p.high_24h ?? 0,
            low24h: p.low_24h ?? 0,
            priceUpdatedAt: new Date(),
          },
        });

        ticks.push({ assetId: asset.id, price: p.current_price });
      }

      await this.recordTicks(ticks);
      this.logger.log(`Updated ${ticks.length} crypto prices`);

      if (this.priceFeed) {
        const prices = await this.getAllPrices();
        this.priceFeed.broadcastPrices(prices);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to fetch crypto prices: ${message}`);
    }
  }

  async getCryptoHistory(
    coingeckoId: string,
    days: number = 30,
  ): Promise<Array<[number, number]>> {
    const key = `${coingeckoId}:${days}`;
    const cached = this.historyCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < HISTORY_TTL_MS) {
      return cached.data;
    }

    // Serve stale rather than spend quota we know will be refused.
    if (this.isCoingeckoBlocked()) return cached?.data ?? [];

    const pending = this.historyInFlight.get(key);
    if (pending) return pending;

    const request = this.fetchCryptoHistory(coingeckoId, days)
      .then((data) => {
        if (!data) return cached?.data ?? [];
        this.historyCache.set(key, { data, fetchedAt: Date.now() });
        return data;
      })
      .finally(() => this.historyInFlight.delete(key));

    this.historyInFlight.set(key, request);
    return request;
  }

  /** Returns null on any upstream failure so the caller can serve stale data. */
  private async fetchCryptoHistory(
    coingeckoId: string,
    days: number,
  ): Promise<Array<[number, number]> | null> {
    try {
      const url = `${this.coingeckoBaseUrl()}/coins/${encodeURIComponent(coingeckoId)}/market_chart?vs_currency=usd&days=${days}`;
      const response = await fetch(url, { headers: this.coingeckoHeaders() });

      if (!response.ok) {
        this.handleCoingeckoError(response, 'history');
        return null;
      }
      this.coingeckoBackoffMs = 0;

      const raw: unknown = await response.json();
      if (!isRecord(raw)) return null;
      const prices = (raw as { prices?: unknown }).prices;
      return Array.isArray(prices) ? (prices as Array<[number, number]>) : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to fetch crypto history: ${message}`);
      return null;
    }
  }

  // Finnhub: one call per symbol, 60 calls/min free tier
  @Cron('*/60 * * * * *')
  async fetchStockPrices(): Promise<void> {
    const apiKey = this.config.get<string>('FINNHUB_API_KEY');

    if (!apiKey || apiKey === 'your_finnhub_key_here') return;

    try {
      const stockAssets = await this.prisma.asset.findMany({
        where: { type: 'STOCK', isActive: true },
      });

      if (stockAssets.length === 0) return;

      const baseUrl =
        this.config.get<string>('FINNHUB_API_URL') ??
        'https://finnhub.io/api/v1';
      const ticks: Tick[] = [];

      for (const asset of stockAssets) {
        if (!asset.finnhubSymbol) continue;

        await this.refreshStockMarketCap(
          asset.id,
          asset.finnhubSymbol,
          baseUrl,
          apiKey,
        );

        try {
          const url = `${baseUrl}/quote?symbol=${encodeURIComponent(asset.finnhubSymbol)}&token=${apiKey}`;
          const response = await fetch(url);

          if (!response.ok) {
            this.logger.warn(
              `Finnhub returned ${response.status} for ${asset.symbol}`,
            );
            continue;
          }

          const raw: unknown = await response.json();
          const data = isRecord(raw)
            ? (raw as { c?: unknown; dp?: unknown; h?: unknown; l?: unknown })
            : {};
          const c = typeof data.c === 'number' ? data.c : undefined;
          const dp = typeof data.dp === 'number' ? data.dp : undefined;
          const h = typeof data.h === 'number' ? data.h : undefined;
          const l = typeof data.l === 'number' ? data.l : undefined;

          if (typeof c === 'number' && c > 0) {
            await this.prisma.asset.update({
              where: { id: asset.id },
              data: {
                currentPrice: c,
                change24h: dp ?? 0,
                high24h: h ?? 0,
                low24h: l ?? 0,
                priceUpdatedAt: new Date(),
              },
            });
            ticks.push({ assetId: asset.id, price: c });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Failed to fetch ${asset.symbol}: ${message}`);
        } finally {
          await this.delay(FINNHUB_DELAY_MS);
        }
      }

      await this.recordTicks(ticks);
      this.logger.log(`Updated ${ticks.length} stock prices`);

      if (ticks.length > 0 && this.priceFeed) {
        const prices = await this.getAllPrices();
        this.priceFeed.broadcastPrices(prices);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to fetch stock prices: ${message}`);
    }
  }

  // Finnhub's quote has no market cap; profile2 does (in millions of USD).
  // It barely moves intraday, so one call per symbol per day is plenty.
  private async refreshStockMarketCap(
    assetId: string,
    finnhubSymbol: string,
    baseUrl: string,
    apiKey: string,
  ): Promise<void> {
    const last = this.marketCapFetchedAt.get(finnhubSymbol);
    if (last && Date.now() - last < MARKET_CAP_TTL_MS) return;
    // Marked before the call so a failing symbol isn't retried every minute.
    this.marketCapFetchedAt.set(finnhubSymbol, Date.now());

    try {
      const url = `${baseUrl}/stock/profile2?symbol=${encodeURIComponent(finnhubSymbol)}&token=${apiKey}`;
      const response = await fetch(url);
      if (!response.ok) {
        this.logger.warn(
          `Finnhub profile2 returned ${response.status} for ${finnhubSymbol}`,
        );
        return;
      }

      const raw: unknown = await response.json();
      const cap = isRecord(raw) ? raw.marketCapitalization : undefined;
      if (typeof cap === 'number' && cap > 0) {
        await this.prisma.asset.update({
          where: { id: assetId },
          data: { marketCap: Math.round(cap * 1_000_000) },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to fetch market cap for ${finnhubSymbol}: ${message}`,
      );
    } finally {
      await this.delay(FINNHUB_DELAY_MS);
    }
  }

  private async recordTicks(ticks: Tick[]): Promise<void> {
    if (ticks.length === 0) return;
    try {
      await this.prisma.priceTick.createMany({ data: ticks });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to record price ticks: ${message}`);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async prunePriceTicks(): Promise<void> {
    try {
      const cutoff = new Date(
        Date.now() - TICK_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      );
      const { count } = await this.prisma.priceTick.deleteMany({
        where: { recordedAt: { lt: cutoff } },
      });
      this.logger.log(`Pruned ${count} price ticks`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to prune price ticks: ${message}`);
    }
  }

  async getCurrentPrice(assetId: string): Promise<number> {
    const asset = await this.prisma.asset.findUnique({
      where: { id: assetId },
      select: { currentPrice: true },
    });
    return asset ? Number(asset.currentPrice) : 0;
  }

  async getAllPrices(): Promise<
    Array<{ symbol: string; price: number; change24h: number }>
  > {
    const assets = await this.prisma.asset.findMany({
      where: { isActive: true },
      select: { symbol: true, currentPrice: true, change24h: true },
    });
    return assets.map((a) => ({
      symbol: a.symbol,
      price: Number(a.currentPrice),
      change24h: Number(a.change24h),
    }));
  }

  private coingeckoBaseUrl(): string {
    return (
      this.config.get<string>('COINGECKO_API_URL') ??
      'https://api.coingecko.com/api/v3'
    );
  }

  private coingeckoHeaders(): Record<string, string> {
    // CoinGecko's CloudFront edge 403s requests without a browser-like UA
    // (Node's fetch sends "node").
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; PaperTrade/1.0)',
      Accept: 'application/json',
    };
    const apiKey = this.config.get<string>('COINGECKO_API_KEY');
    if (apiKey) headers['x-cg-demo-api-key'] = apiKey;
    return headers;
  }

  private isCoingeckoBlocked(): boolean {
    return Date.now() < this.coingeckoBlockedUntil;
  }

  // On 429, pause all CoinGecko calls with exponential backoff (1, 2, 4, 5 min
  // cap), honouring Retry-After if it asks for longer, instead of retrying
  // every 30s and prolonging the ban.
  private handleCoingeckoError(response: Response, what: string): void {
    if (response.status !== 429) {
      this.logger.warn(`CoinGecko ${what} returned ${response.status}`);
      return;
    }

    this.coingeckoBackoffMs = Math.min(
      this.coingeckoBackoffMs > 0
        ? this.coingeckoBackoffMs * 2
        : RATE_LIMIT_BACKOFF_START_MS,
      RATE_LIMIT_BACKOFF_MAX_MS,
    );
    const retryAfterMs = Number(response.headers.get('retry-after')) * 1000;
    const waitMs = Math.min(
      Math.max(
        this.coingeckoBackoffMs,
        Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
      ),
      RATE_LIMIT_BACKOFF_MAX_MS,
    );
    this.coingeckoBlockedUntil = Date.now() + waitMs;
    this.logger.warn(
      `CoinGecko ${what} rate-limited (429); pausing requests for ${Math.round(waitMs / 1000)}s`,
    );
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
