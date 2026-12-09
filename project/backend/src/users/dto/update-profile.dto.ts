import { IsOptional, IsString, Matches, Length, IsIn, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';

export class UpdateProfileDto {
  @IsOptional()
  @IsString({ message: 'errors.users.invalidUsername' })
  @Length(3, 50, { message: 'errors.users.usernameLength' })
  @Matches(/^[a-zA-Z0-9_]+$/, { message: 'errors.users.usernameChars' })
  username?: string;

  // Trimmed; an empty/whitespace-only value clears the display name (null)
  // so the UI falls back to the username.
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @IsString({ message: 'errors.users.invalidDisplayName' })
  @MaxLength(100, { message: 'errors.users.displayNameTooLong' })
  displayName?: string | null;

  @IsOptional()
  @IsIn(['en', 'fr', 'nl'], { message: 'errors.users.invalidLanguage' })
  language?: string;
}
