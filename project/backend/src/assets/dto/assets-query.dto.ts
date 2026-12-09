import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

const SORT_FIELDS = ['price', 'change', 'name', 'volume', 'marketCap'] as const;
const SORT_ORDERS = ['asc', 'desc'] as const;
const ASSET_TYPES = ['CRYPTO', 'STOCK'] as const;

export class AssetsQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsIn(ASSET_TYPES)
  type?: (typeof ASSET_TYPES)[number];

  @IsOptional()
  @IsIn(SORT_FIELDS)
  sort?: (typeof SORT_FIELDS)[number];

  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: (typeof SORT_ORDERS)[number];

  // Plain Number() (not parseInt) so "abc" / "1.7" fail validation instead
  // of silently becoming page 1.
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.assets.invalidPage' })
  @Min(1, { message: 'errors.assets.invalidPage' })
  @Max(10000, { message: 'errors.assets.invalidPage' })
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.assets.invalidLimit' })
  @Min(1, { message: 'errors.assets.invalidLimit' })
  @Max(100, { message: 'errors.assets.invalidLimit' })
  limit?: number;
}
