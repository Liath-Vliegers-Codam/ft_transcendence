import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class HistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.assets.invalidDays' })
  @Min(1, { message: 'errors.assets.invalidDays' })
  @Max(365, { message: 'errors.assets.invalidDays' })
  days?: number;
}
