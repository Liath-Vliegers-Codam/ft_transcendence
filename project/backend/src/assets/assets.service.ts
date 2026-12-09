import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MarketDataService } from './market-data.service';
import { AssetType, Prisma } from '@prisma/client';

const MAX_HISTORY_POINTS = 200;

export interface PricePoint {
  time: number; // unix seconds
  value: number;
}

export interface AssetQueryParams {
  q?: string;
  type?: 'CRYPTO' | 'STOCK';
  sort?: 'price' | 'change' | 'name' | 'volume' | 'marketCap'; // sort field
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

@Injectable()
export class AssetsService {
  constructor(
    private prisma: PrismaService,
    private marketData: MarketDataService,
  ) {}

  async findAll(query: AssetQueryParams) {
    const {
      q,
      type,
      sort = 'marketCap',
      order = 'desc',
      page = 1,
      limit = 20,
    } = query;

    const where: Prisma.AssetWhereInput = { isActive: true };

    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { symbol: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (type) {
      where.type = type as AssetType;
    }

    const sortFieldMap: Record<string, string> = {
      price: 'currentPrice',
      change: 'change24h',
      name: 'name',
      volume: 'volume24h',
      marketCap: 'marketCap',
    };
    const orderBy = { [sortFieldMap[sort] || 'marketCap']: order };

    const [assets, total] = await Promise.all([
      this.prisma.asset.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.asset.count({ where }),
    ]);

    return {
      data: assets,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findBySymbol(symbol: string) {
    const asset = await this.prisma.asset.findUnique({
      where: { symbol: symbol.toUpperCase() },
    });

    if (!asset) {
      throw new NotFoundException('errors.assets.notFound');
    }

    return asset;
  }

  async findById(id: string) {
    const asset = await this.prisma.asset.findUnique({
      where: { id },
    });

    if (!asset) {
      throw new NotFoundException('errors.assets.notFound');
    }

    return asset;
  }

  async getPriceHistory(
    symbol: string,
    days: number = 30,
  ): Promise<PricePoint[]> {
    const asset = await this.findBySymbol(symbol);

    if (asset.type === 'CRYPTO' && asset.coingeckoId) {
      const history = await this.marketData.getCryptoHistory(
        asset.coingeckoId,
        days,
      );

      if (history.length > 0) {
        return history.map(([timestamp, price]) => ({
          time: Math.floor(timestamp / 1000),
          value: price,
        }));
      }
      // CoinGecko down/rate-limited with nothing cached: our own ticks are
      // better than an empty chart.
    }

    return this.getTickHistory(asset.id, days);
  }

  // Bucket ticks in SQL so a 90-day window (~260k crypto rows) never leaves
  // the database; each bucket yields its average price at its latest time.
  private async getTickHistory(
    assetId: string,
    days: number,
  ): Promise<PricePoint[]> {
    const bucketSeconds = Math.max(
      1,
      Math.ceil((days * 86400) / MAX_HISTORY_POINTS),
    );

    return this.prisma.$queryRaw<PricePoint[]>`
      SELECT floor(extract(epoch FROM max(recorded_at)))::float8 AS "time",
             avg(price)::float8 AS "value"
      FROM price_ticks
      WHERE asset_id = ${assetId}::uuid
        AND recorded_at >= (now() AT TIME ZONE 'UTC') - (${days}::int * interval '1 day')
      GROUP BY floor(extract(epoch FROM recorded_at) / ${bucketSeconds}::int)
      ORDER BY 1
    `;
  }
}
