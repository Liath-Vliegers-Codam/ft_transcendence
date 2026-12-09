import { IsNumber, Max, Min } from 'class-validator';
import { MaxDecimalPlaces } from '../../common/validators/max-decimal-places';

export const MAX_DEPOSIT = 1_000_000;

export class DepositDto {
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: 'errors.deposit.invalidAmount' })
  @MaxDecimalPlaces(2, { message: 'errors.deposit.tooPrecise' })
  @Min(1, { message: 'errors.deposit.tooSmall' })
  @Max(MAX_DEPOSIT, { message: 'errors.deposit.tooLarge' })
  amount: number;
}
