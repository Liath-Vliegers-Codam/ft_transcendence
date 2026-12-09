import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { GetOrdersQueryDto } from './dto/get-orders.query.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UuidParamPipe } from '../common/pipes/uuid-param.pipe';

@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  getOrders(
    @CurrentUser('userId') userId: string,
    @Query() query: GetOrdersQueryDto
  ) {
    return this.ordersService.getUserOrders(userId, query);
  }

  @Post()
  createOrder(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateOrderDto
  ) {
    return this.ordersService.createOrder(userId, dto);
  }

  @Delete(':id')
  cancelOrder(
    @CurrentUser('userId') userId: string,
    @Param('id', UuidParamPipe) id: string
  ) {
    return this.ordersService.cancelOrder(userId, id);
  }
}