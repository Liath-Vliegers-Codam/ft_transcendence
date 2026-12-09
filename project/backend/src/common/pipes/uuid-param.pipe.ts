import { BadRequestException, ParseUUIDPipe } from '@nestjs/common';

/** `@Param('id', UuidParamPipe)` — a malformed id is a 400, not a Prisma 500. */
export const UuidParamPipe = new ParseUUIDPipe({
  exceptionFactory: () => new BadRequestException('errors.common.invalidId'),
});
