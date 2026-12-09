import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, OrderType, OrderStatus, OrderExecutionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOrderDto } from '../orders/dto/create-order.dto';

// orders.total is Decimal(15,2).
const MAX_ORDER_TOTAL = new Prisma.Decimal('9999999999999.99');
// holdings.quantity is Decimal(15,8).
const MAX_HOLDING_QUANTITY = new Prisma.Decimal('9999999.99999999');

// PROCESSING orders are mid-fill (claimed by the price checker) and still
// hold their reservation until they flip to FILLED or back to PENDING.
const RESERVING_STATUSES = [OrderStatus.PENDING, OrderStatus.PROCESSING];

interface OrderSpec {
  assetId: string;
  type: OrderType;
  orderType: OrderExecutionType;
  quantity: Prisma.Decimal;
}

interface LockedAsset {
  price: Prisma.Decimal;
  symbol: string;
}

export interface OrderEventPayload {
  orderId: string;
  userId: string;
  symbol: string;
  side: OrderType;
  quantity: number;
  price: number;
  amount: number;
  reason?: string;
}

/** Thrown inside a fill when the market moved back past the limit since the price check. */
class NotMarketableError extends Error {}

@Injectable()
export class TradingService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
  ) {}

  async executeOrder(userId: string, dto: CreateOrderDto) {
    if (dto.type !== OrderType.BUY && dto.type !== OrderType.SELL) {
      throw new BadRequestException('errors.orders.invalidType');
    }

    const spec: OrderSpec = {
      assetId: dto.assetId,
      type: dto.type,
      orderType: dto.orderType,
      quantity: new Prisma.Decimal(dto.quantity),
    };

    if (dto.orderType === OrderExecutionType.LIMIT) {
      if (dto.price === undefined || dto.price === null || dto.price <= 0) {
        throw new BadRequestException('errors.orders.invalidPrice');
      }
      return this.placeLimitOrder(userId, spec, new Prisma.Decimal(dto.price));
    }

    if (dto.orderType !== OrderExecutionType.MARKET) {
      throw new BadRequestException('errors.orders.invalidExecutionType');
    }

    const { order, symbol } = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      const asset = await this.lockAsset(tx, spec.assetId);
      const total = this.computeTotal(asset.price, spec.quantity);
      await this.assertAvailable(tx, userId, spec, total);
      const order = await this.fill(tx, userId, spec, asset.price, total);
      return { order, symbol: asset.symbol };
    });

    this.eventEmitter.emit('order.filled', this.eventPayload(order, symbol));
    return order;
  }

  /**
   * A limit that is already marketable fills right away at the (better or
   * equal) market price; otherwise it rests as PENDING with its funds or
   * holdings reserved. Check and insert share one transaction behind the
   * user row lock so two concurrent placements can't both pass the check.
   */
  private async placeLimitOrder(userId: string, spec: OrderSpec, limitPrice: Prisma.Decimal) {
    const { order, symbol, filled } = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, userId);
      const asset = await this.lockAsset(tx, spec.assetId);

      if (this.isMarketable(spec.type, asset.price, limitPrice)) {
        const total = this.computeTotal(asset.price, spec.quantity);
        await this.assertAvailable(tx, userId, spec, total);
        const order = await this.fill(tx, userId, spec, asset.price, total);
        return { order, symbol: asset.symbol, filled: true };
      }

      const total = this.computeTotal(limitPrice, spec.quantity);
      await this.assertAvailable(tx, userId, spec, total);
      const order = await tx.order.create({
        data: {
          userId,
          assetId: spec.assetId,
          type: spec.type,
          orderType: spec.orderType,
          quantity: spec.quantity,
          price: limitPrice,
          total,
          status: OrderStatus.PENDING,
        },
      });
      return { order, symbol: asset.symbol, filled: false };
    });

    this.eventEmitter.emit(filled ? 'order.filled' : 'order.placed', this.eventPayload(order, symbol));
    return order;
  }

  async fillPendingOrder(orderId: string) {
    const claimed = await this.prisma.order.updateMany({
      where: {
        id: orderId,
        status: OrderStatus.PENDING,
      },
      data: {
        status: OrderStatus.PROCESSING,
      },
    });

    if (claimed.count === 0) {
      return null;
    }

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { asset: { select: { symbol: true } } },
    });

    if (!order) {
      return null;
    }

    const spec: OrderSpec = {
      assetId: order.assetId,
      type: order.type,
      orderType: order.orderType,
      quantity: new Prisma.Decimal(order.quantity),
    };

    try {
      // The reservation was taken at placement, so only the guarded
      // balance/holding update inside fill() applies here.
      const { filled, symbol } = await this.prisma.$transaction(async (tx) => {
        await this.lockUser(tx, order.userId);
        const asset = await this.lockAsset(tx, order.assetId);
        if (!this.isMarketable(order.type, asset.price, order.price)) {
          throw new NotMarketableError();
        }
        const total = this.computeTotal(asset.price, spec.quantity);
        const filled = await this.fill(tx, order.userId, spec, asset.price, total, order.id);
        return { filled, symbol: asset.symbol };
      });

      this.eventEmitter.emit('order.filled', this.eventPayload(filled, symbol));
      return filled;
    } catch (err) {
      const isUnfulfillable =
        err instanceof BadRequestException || err instanceof NotFoundException;
      if (isUnfulfillable) {
        const cancelled = await this.prisma.order.updateMany({
          where: {
            id: order.id,
            status: OrderStatus.PROCESSING,
          },
          data: {
            status: OrderStatus.CANCELLED,
          },
        });

        if (cancelled.count > 0) {
          this.eventEmitter.emit(
            'order.cancelled',
            this.eventPayload(order, order.asset.symbol, err.message),
          );
        }

        return null;
      }

      await this.prisma.order.updateMany({
        where: {
          id: order.id,
          status: OrderStatus.PROCESSING,
        },
        data: {
          status: OrderStatus.PENDING,
        },
      });

      if (err instanceof NotMarketableError) {
        return null;
      }
      throw err;
    }
  }

  async cancelOrder(orderId: string, userId: string) {
    const result = await this.prisma.order.updateMany({
      where: { id: orderId, userId, status: OrderStatus.PENDING },
      data: { status: OrderStatus.CANCELLED },
    });
    if (result.count === 0) {
      throw new BadRequestException('errors.orders.cannotCancel');
    }
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { asset: { select: { symbol: true } } },
    });
    if (order) {
      this.eventEmitter.emit(
        'order.cancelled',
        this.eventPayload(order, order.asset.symbol, 'notifications.reasons.cancelledByUser'),
      );
    }
    return { cancelled: true };
  }

  private isMarketable(side: OrderType, market: Prisma.Decimal, limit: Prisma.Decimal) {
    return side === OrderType.BUY ? market.lte(limit) : market.gte(limit);
  }

  /**
   * The stored total and the cash actually moved are the same cent-rounded
   * value, so the order history always reconciles with the balance.
   */
  private computeTotal(price: Prisma.Decimal, quantity: Prisma.Decimal) {
    const total = price.mul(quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    if (total.lte(0)) {
      throw new BadRequestException('errors.orders.totalTooSmall');
    }
    if (total.gt(MAX_ORDER_TOTAL)) {
      throw new BadRequestException('errors.orders.totalTooLarge');
    }
    return total;
  }

  private async lockUser(tx: Prisma.TransactionClient, userId: string) {
    const users = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE
    `;
    if (!users || users.length === 0) {
      throw new NotFoundException('errors.common.userNotFound');
    }
  }

  private async lockAsset(tx: Prisma.TransactionClient, assetId: string): Promise<LockedAsset> {
    const assets = await tx.$queryRaw<
      Array<{ current_price: string | number | Prisma.Decimal; symbol: string }>
    >`
      SELECT current_price, symbol FROM assets WHERE id = ${assetId}::uuid FOR UPDATE
    `;

    if (!assets || assets.length === 0) {
      throw new NotFoundException('errors.orders.assetNotFound');
    }

    return { price: new Prisma.Decimal(assets[0].current_price), symbol: assets[0].symbol };
  }

  /**
   * Funds/holdings already promised to resting orders aren't spendable
   * again. Must run after lockUser() so the reading can't go stale.
   */
  private async assertAvailable(
    tx: Prisma.TransactionClient,
    userId: string,
    spec: OrderSpec,
    total: Prisma.Decimal,
  ) {
    if (spec.type === OrderType.BUY) {
      const [user, reserved] = await Promise.all([
        tx.user.findUniqueOrThrow({ where: { id: userId }, select: { balance: true } }),
        tx.order.aggregate({
          where: { userId, type: OrderType.BUY, status: { in: RESERVING_STATUSES } },
          _sum: { total: true },
        }),
      ]);
      const available = new Prisma.Decimal(user.balance).sub(reserved._sum.total ?? 0);
      if (available.lt(total)) {
        throw new BadRequestException('errors.orders.insufficientBalance');
      }
      return;
    }

    const [holding, reserved] = await Promise.all([
      tx.holding.findUnique({
        where: { userId_assetId: { userId, assetId: spec.assetId } },
        select: { quantity: true },
      }),
      tx.order.aggregate({
        where: {
          userId,
          assetId: spec.assetId,
          type: OrderType.SELL,
          status: { in: RESERVING_STATUSES },
        },
        _sum: { quantity: true },
      }),
    ]);
    const available = new Prisma.Decimal(holding?.quantity ?? 0).sub(reserved._sum.quantity ?? 0);
    if (available.lt(spec.quantity)) {
      throw new BadRequestException('errors.orders.insufficientHoldings');
    }
  }

  private async fill(
    tx: Prisma.TransactionClient,
    userId: string,
    spec: OrderSpec,
    price: Prisma.Decimal,
    total: Prisma.Decimal,
    existingOrderId?: string,
  ) {
    if (spec.type === OrderType.BUY) {
      const debited = await tx.user.updateMany({
        where: { id: userId, balance: { gte: total } },
        data: { balance: { decrement: total } },
      });
      if (debited.count === 0) {
        throw new BadRequestException('errors.orders.insufficientBalance');
      }

      const holding = await tx.holding.findUnique({
        where: { userId_assetId: { userId, assetId: spec.assetId } },
        select: { quantity: true },
      });
      if (new Prisma.Decimal(holding?.quantity ?? 0).add(spec.quantity).gt(MAX_HOLDING_QUANTITY)) {
        throw new BadRequestException('errors.orders.holdingTooLarge');
      }

      await this.updateHoldingBuy(tx, userId, spec.assetId, spec.quantity, price);
    } else {
      const debited = await tx.holding.updateMany({
        where: { userId, assetId: spec.assetId, quantity: { gte: spec.quantity } },
        data: { quantity: { decrement: spec.quantity } },
      });
      if (debited.count === 0) {
        throw new BadRequestException('errors.orders.insufficientHoldings');
      }

      await this.cleanupZeroHolding(tx, userId, spec.assetId);

      await tx.user.update({
        where: { id: userId },
        data: { balance: { increment: total } },
      });
    }

    return this.finalizeOrder(tx, userId, spec, price, total, existingOrderId);
  }

  private eventPayload(
    order: { id: string; userId: string; type: OrderType; quantity: Prisma.Decimal; price: Prisma.Decimal; total: Prisma.Decimal },
    symbol: string,
    reason?: string,
  ): OrderEventPayload {
    return {
      orderId: order.id,
      userId: order.userId,
      symbol,
      side: order.type,
      quantity: Number(order.quantity),
      price: Number(order.price),
      amount: Number(order.total),
      ...(reason ? { reason } : {}),
    };
  }

  private async updateHoldingBuy(
    tx: Prisma.TransactionClient,
    userId: string,
    assetId: string,
    quantity: Prisma.Decimal,
    buyPrice: Prisma.Decimal,
  ) {
    return tx.$executeRaw`
      INSERT INTO holdings AS h
      (
          id,
          user_id,
          asset_id,
          quantity,
          avg_buy_price,
          updated_at
      )
      VALUES
      (
          gen_random_uuid(),
          ${userId}::uuid,
          ${assetId}::uuid,
          ${quantity},
          ${buyPrice},
          now()
      )
      ON CONFLICT (user_id, asset_id)
      DO UPDATE SET
          quantity = h.quantity + EXCLUDED.quantity,
          avg_buy_price =
              (
                  h.quantity * h.avg_buy_price
                  + EXCLUDED.quantity * EXCLUDED.avg_buy_price
              )
              /
              (h.quantity + EXCLUDED.quantity),
          updated_at = now();
      `;
  }

  private async cleanupZeroHolding(
    tx: Prisma.TransactionClient,
    userId: string,
    assetId: string,
  ) {
   await tx.holding.deleteMany({
      where: {
        userId,
        assetId,
        quantity: 0,
      },
    });
  }

  private finalizeOrder(
    tx: Prisma.TransactionClient,
    userId: string,
    spec: OrderSpec,
    price: Prisma.Decimal,
    total: Prisma.Decimal,
    existingOrderId?: string,
  ) {
    const data = {
      price,
      total,
      status: OrderStatus.FILLED,
      filledAt: new Date(),
    };

    if (existingOrderId) {
      return tx.order.update({
        where: { id: existingOrderId },
        data,
      });
    }

    return tx.order.create({
      data: {
        userId,
        assetId: spec.assetId,
        type: spec.type,
        orderType: spec.orderType,
        quantity: spec.quantity,
        ...data,
      },
    });
  }
}
