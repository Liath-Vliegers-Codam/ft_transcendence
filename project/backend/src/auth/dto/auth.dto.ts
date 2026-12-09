import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  IsOptional,
  IsIn,
  Length,
  ValidateBy,
  ValidationOptions,
} from 'class-validator';

// bcrypt silently ignores everything past 72 bytes, so the cap is on bytes
// (identical to 72 characters for ASCII passwords).
function MaxBytes(max: number, options?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'maxBytes',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max,
      },
    },
    options,
  );
}

// Shared by register and change-password.
function StrongPassword(): PropertyDecorator {
  return (target, key) => {
    MinLength(8, { message: 'auth.validation.passwordTooShort' })(target, key);
    MaxBytes(72, { message: 'auth.validation.passwordTooLong' })(target, key);
    Matches(/^(?=.*\p{L})(?=.*\d)/u, {
      message: 'auth.validation.passwordTooWeak',
    })(target, key);
  };
}

export class RegisterDto {
  @IsEmail({}, { message: 'auth.validation.invalidEmail' })
  @IsNotEmpty({ message: 'auth.validation.emailRequired' })
  email: string;

  @IsString()
  @IsNotEmpty({ message: 'auth.validation.usernameRequired' })
  @MinLength(3, { message: 'auth.validation.usernameTooShort' })
  @MaxLength(50, { message: 'auth.validation.usernameTooLong' })
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'auth.validation.usernameInvalidChars',
  })
  username: string;

  @IsString()
  @IsNotEmpty({ message: 'auth.validation.passwordRequired' })
  @StrongPassword()
  password: string;

  @IsString()
  @IsOptional()
  @IsIn(['en', 'fr', 'nl'], { message: 'auth.validation.invalidLanguage' })
  language?: string;
}

export class LoginDto {
  @IsEmail({}, { message: 'auth.validation.invalidEmail' })
  @IsNotEmpty({ message: 'auth.validation.emailRequired' })
  email: string;

  @IsString()
  @IsNotEmpty({ message: 'auth.validation.passwordRequired' })
  password: string;
}

export class TwoFactorCodeDto {
  @IsString()
  @IsNotEmpty({ message: 'auth.validation.codeRequired' })
  @Length(6, 6, { message: 'auth.validation.codeLengthInvalid' })
  @Matches(/^[0-9]+$/, { message: 'auth.validation.codeNumericOnly' })
  code: string;
}

export class LoginTwoFactorDto {
  @IsString()
  @IsNotEmpty({ message: 'auth.validation.loginTokenRequired' })
  loginToken: string;

  @IsString()
  @IsNotEmpty({ message: 'auth.validation.codeRequired' })
  @Length(6, 6, { message: 'auth.validation.codeLengthInvalid' })
  @Matches(/^[0-9]+$/, { message: 'auth.validation.codeNumericOnly' })
  code: string;
}

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty({ message: 'auth.validation.passwordRequired' })
  currentPassword: string;

  @IsString()
  @IsNotEmpty({ message: 'auth.validation.passwordRequired' })
  @StrongPassword()
  newPassword: string;
}