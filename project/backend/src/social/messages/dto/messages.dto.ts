import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Transform, Type } from 'class-transformer';

export const MAX_MESSAGE_LENGTH = 2000;

export class SendMessageDto {
  @IsString({ message: 'errors.messages.invalidContent' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty({ message: 'errors.messages.empty' })
  @MaxLength(MAX_MESSAGE_LENGTH, { message: 'errors.messages.tooLong' })
  content: string;
}

export class GetConversationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'errors.common.invalidLimit' })
  @Min(1, { message: 'errors.common.invalidLimit' })
  @Max(100, { message: 'errors.common.invalidLimit' })
  limit?: number;

  @IsOptional()
  @IsUUID('all', { message: 'errors.common.invalidId' })
  before?: string;
}
