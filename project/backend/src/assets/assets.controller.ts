import { Controller, Get, Param, Query } from '@nestjs/common';
import { AssetsService } from './assets.service';
import { Public } from '../common/decorators/public.decorator';
import { AssetsQueryDto } from './dto/assets-query.dto';
import { HistoryQueryDto } from './dto/history-query.dto';

@Controller('assets')
export class AssetsController {
  constructor(private assetsService: AssetsService) {}

  @Public()
  @Get()
  async findAll(@Query() query: AssetsQueryDto) {
    return this.assetsService.findAll({
      ...query,
      page: query.page ?? 1,
      limit: query.limit ?? 20,
    });
  }

  @Public()
  @Get(':symbol/history')
  async getHistory(
    @Param('symbol') symbol: string,
    @Query() query: HistoryQueryDto,
  ) {
    return this.assetsService.getPriceHistory(symbol, query.days ?? 30);
  }

  @Public()
  @Get(':symbol')
  async findBySymbol(@Param('symbol') symbol: string) {
    return this.assetsService.findBySymbol(symbol);
  }
}
