import { IsOptional, IsString, Length } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';

export class SearchUsersDto extends PaginationQueryDto {
  @IsOptional()
  @IsString({ message: 'errors.users.invalidQuery' })
  @Length(1, 50, { message: 'errors.users.queryLength' })
  q?: string;
}
