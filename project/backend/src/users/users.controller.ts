import {
  Controller,
  Get,
  Put,
  Post,
  UseGuards,
  Body,
  Param,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { DepositDto } from './dto/deposit.dto';
import { avatarUploadOptions } from './avatar-upload.config';
import { UuidParamPipe } from '../common/pipes/uuid-param.pipe';

@UseGuards(JwtAuthGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  getMe(@CurrentUser('userId') userId: string) {
    return this.usersService.getMe(userId);
  }

  @Put('me')
  updateProfile(
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.usersService.updateProfile(userId, dto);
  }

  @Put('me/avatar')
  @UseInterceptors(FileInterceptor('avatar', avatarUploadOptions))
  uploadAvatar(
    @CurrentUser('userId') userId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.usersService.updateAvatar(userId, file);
  }

  @Get('search')
  searchUsers(@CurrentUser('userId') userId: string, @Query() query: SearchUsersDto) {
    return this.usersService.searchUsers(userId, query);
  }

  @Post('deposit')
  addBalance(
    @CurrentUser('userId') userId: string,
    @Body() dto: DepositDto,
  ) {
    return this.usersService.addBalance(userId, dto.amount);
  }

  @Get(':id')
  getPublicProfile(@Param('id', UuidParamPipe) id: string) {
    return this.usersService.getPublicProfile(id);
  }
}