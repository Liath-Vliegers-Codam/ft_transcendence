import { registerDecorator, ValidationOptions } from 'class-validator';
import { Prisma } from '@prisma/client';

/**
 * class-validator's `IsNumber({ maxDecimalPlaces })` counts digits after the
 * "." in `String(value)`, so exponent forms slip through (1.23e-9 → "23e-9",
 * 5 places). Decimal.js parses the exact shortest representation instead.
 */
export function MaxDecimalPlaces(places: number, options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'maxDecimalPlaces',
      target: object.constructor,
      propertyName,
      constraints: [places],
      options,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'number' || !Number.isFinite(value)) return false;
          return new Prisma.Decimal(value).decimalPlaces() <= places;
        },
      },
    });
  };
}
