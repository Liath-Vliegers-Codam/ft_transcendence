import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';

const OUT_OF_RANGE = /numeric field overflow|out of range|22003/i;
const INVALID_UUID = /invalid input syntax for type uuid|error creating uuid|22P02/i;

/**
 * Last line of defence: HttpExceptions pass through untouched, known Prisma
 * failures caused by client input become 4xx, and anything else is a bare
 * 500 so stack traces / query text never reach the client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    // Gateways have their own error path (acks); only handle HTTP here.
    if (host.getType() !== 'http') return;

    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      res.status(status).json(typeof body === 'string' ? { statusCode: status, message: body } : body);
      return;
    }

    const mapped = this.mapPrisma(exception);
    if (mapped) {
      res.status(mapped.status).json({ statusCode: mapped.status, message: mapped.message });
      return;
    }

    this.logger.error(
      'Unhandled exception',
      exception instanceof Error ? exception.stack : String(exception),
    );
    res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: 'errors.common.internal' });
  }

  private mapPrisma(exception: unknown): { status: number; message: string } | null {
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      switch (exception.code) {
        case 'P2025':
          return { status: HttpStatus.NOT_FOUND, message: 'errors.common.notFound' };
        case 'P2002':
          return { status: HttpStatus.CONFLICT, message: 'errors.common.conflict' };
        case 'P2003':
          return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.invalidReference' };
        case 'P2023':
          return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.invalidId' };
        case 'P2007':
          return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.invalidInput' };
        case 'P2020':
          return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.valueOutOfRange' };
      }
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.invalidInput' };
    }

    // Driver-adapter errors (pg) don't always carry a Prisma code, so fall
    // back to the Postgres message/SQLSTATE for the input-caused cases.
    if (exception instanceof Error) {
      const text = `${exception.message} ${(exception as { cause?: unknown }).cause ?? ''}`;
      if (OUT_OF_RANGE.test(text)) {
        return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.valueOutOfRange' };
      }
      if (INVALID_UUID.test(text)) {
        return { status: HttpStatus.BAD_REQUEST, message: 'errors.common.invalidId' };
      }
    }
    return null;
  }
}
