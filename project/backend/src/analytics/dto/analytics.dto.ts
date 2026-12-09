import {
  IsOptional,
  IsDate,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
} from 'class-validator';
import { Transform } from 'class-transformer';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function toDate({ value }: { value?: string }) {
  if (!value) return undefined;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? value : date;
}

/**
 * `to` becomes an *exclusive* upper bound: a date-only value means "through
 * the end of that day" (next midnight UTC), and a full timestamp keeps its
 * old inclusive meaning via +1ms. Queries then use `lt: to`.
 */
function toExclusiveEnd({ value }: { value?: string }) {
  if (!value) return undefined;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Date(date.getTime() + (DATE_ONLY.test(value) ? DAY_MS : 1));
}

@ValidatorConstraint({ name: 'dateRange', async: false })
class DateRangeValidator implements ValidatorConstraintInterface {
  validate(from: Date | undefined, args: ValidationArguments) {
    const dto = args.object as DateRangeDto;

    if (!(from instanceof Date) || !(dto.to instanceof Date)) {
      return true;
    }

    return from.getTime() < dto.to.getTime();
  }

  defaultMessage() {
    return 'errors.analytics.invalidRange';
  }
}

export class DateRangeDto {
  @IsOptional()
  @Transform(toDate)
  @IsDate({ message: 'errors.analytics.invalidDate' })
  @Validate(DateRangeValidator)
  from?: Date;

  /** Exclusive upper bound — see toExclusiveEnd. */
  @IsOptional()
  @Transform(toExclusiveEnd)
  @IsDate({ message: 'errors.analytics.invalidDate' })
  to?: Date;
}
