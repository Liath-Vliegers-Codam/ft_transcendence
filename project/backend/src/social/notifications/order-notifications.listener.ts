import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationsService } from './notifications.service';
import type { OrderEventPayload } from '../../trading/trading.service';

/** Turns trading-engine events into notifications, decoupled from the trading module. */
@Injectable()
export class OrderNotificationsListener {
  private readonly logger = new Logger(OrderNotificationsListener.name);

  constructor(private readonly notifications: NotificationsService) {}

  // Render params for t('notifications.types.<type>.*', data); title/body
  // stay English as a fallback for clients that don't translate.
  private renderData(p: OrderEventPayload) {
    return {
      orderId: p.orderId,
      symbol: p.symbol,
      side: p.side,
      quantity: p.quantity,
      price: p.price,
      amount: p.amount,
      ...(p.reason ? { reason: p.reason } : {}),
    };
  }

  @OnEvent('order.filled')
  async onOrderFilled(payload: OrderEventPayload) {
    try {
      await this.notifications.notify(payload.userId, {
        type: 'order_filled',
        title: 'Order filled',
        body: `Your ${payload.side} order for ${payload.quantity} ${payload.symbol} was filled at $${payload.price}.`,
        data: this.renderData(payload),
      });
    } catch (err) {
      // trading.service.ts fires this with a plain (unawaited) EventEmitter2
      // .emit() — an uncaught rejection here would be a silent unhandled
      // promise rejection, not a request that could surface it to a caller.
      this.logger.warn(`Failed to notify ${payload.userId} of order fill: ${err}`);
    }
  }

  @OnEvent('order.placed')
  async onOrderPlaced(payload: OrderEventPayload) {
    try {
      await this.notifications.notify(payload.userId, {
        type: 'order_placed',
        title: 'Limit order placed',
        body: `Your limit ${payload.side} order for ${payload.quantity} ${payload.symbol} at $${payload.price} is pending.`,
        data: this.renderData(payload),
      });
    } catch (err) {
      this.logger.warn(`Failed to notify ${payload.userId} of order placement: ${err}`);
    }
  }

  @OnEvent('order.cancelled')
  async onOrderCancelled(payload: OrderEventPayload) {
    try {
      await this.notifications.notify(payload.userId, {
        type: 'order_cancelled',
        title: 'Order cancelled',
        body: `Your ${payload.side} order for ${payload.quantity} ${payload.symbol} was cancelled.`,
        data: this.renderData(payload),
      });
    } catch (err) {
      this.logger.warn(`Failed to notify ${payload.userId} of order cancellation: ${err}`);
    }
  }
}
