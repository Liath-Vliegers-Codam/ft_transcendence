import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export const MAX_PAGE = 10000;
export const MAX_LIMIT = 100;

export class PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.common.invalidPage' })
  @Min(1, { message: 'errors.common.invalidPage' })
  @Max(MAX_PAGE, { message: 'errors.common.invalidPage' })
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.common.invalidLimit' })
  @Min(1, { message: 'errors.common.invalidLimit' })
  @Max(MAX_LIMIT, { message: 'errors.common.invalidLimit' })
  limit?: number;
}
