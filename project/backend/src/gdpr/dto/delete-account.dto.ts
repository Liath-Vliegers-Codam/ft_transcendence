import { IsNotEmpty, IsString } from 'class-validator';

export class DeleteAccountDto {
  @IsString({ message: 'auth.validation.passwordRequired' })
  @IsNotEmpty({ message: 'auth.validation.passwordRequired' })
  password!: string;
}
