import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { OrderStatus, OrderType } from '@prisma/client';

export class GetOrdersQueryDto {
  @IsOptional()
  @IsEnum(OrderStatus, { message: 'errors.orders.invalidStatus' })
  status?: OrderStatus;

  @IsOptional()
  @IsEnum(OrderType, { message: 'errors.orders.invalidType' })
  type?: OrderType;

  @IsOptional()
  @IsUUID('all', { message: 'errors.orders.invalidAsset' })
  assetId?: string;
}
