import { IsEnum, IsNumber, ValidateIf, IsUUID, Min, Max } from 'class-validator';
import { OrderType, OrderExecutionType } from '@prisma/client';
import { MaxDecimalPlaces } from '../../common/validators/max-decimal-places';

export const MAX_ORDER_QUANTITY = 1_000_000;
export const MIN_LIMIT_PRICE = 0.00000001;
export const MAX_LIMIT_PRICE = 10_000_000;

export class CreateOrderDto {
  @IsUUID('all', { message: 'errors.orders.invalidAsset' })
  assetId: string;

  @IsEnum(OrderType, { message: 'errors.orders.invalidType' })
  type: OrderType;

  @IsEnum(OrderExecutionType, { message: 'errors.orders.invalidExecutionType' })
  orderType: OrderExecutionType;

  // Precision matches the Decimal(15,8) column — more digits are rejected
  // rather than silently rounded by Postgres.
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: 'errors.orders.invalidQuantity' })
  @MaxDecimalPlaces(8, { message: 'errors.orders.quantityTooPrecise' })
  @Min(0.00000001, { message: 'errors.orders.invalidQuantity' })
  @Max(MAX_ORDER_QUANTITY, { message: 'errors.orders.quantityTooLarge' })
  quantity: number;

  // The price column is Decimal(15,6); see MaxDecimalPlaces on quantity.
  @ValidateIf(o => o.orderType === OrderExecutionType.LIMIT)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: 'errors.orders.invalidPrice' })
  @MaxDecimalPlaces(6, { message: 'errors.orders.priceTooPrecise' })
  @Min(MIN_LIMIT_PRICE, { message: 'errors.orders.invalidPrice' })
  @Max(MAX_LIMIT_PRICE, { message: 'errors.orders.priceTooLarge' })
  price?: number;
}
