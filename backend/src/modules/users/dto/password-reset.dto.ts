import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { NormalizedEmail } from "../../../common/dto/normalized-email";
import { EMAIL_LOCALES, type EmailLocale } from "../../email/email.types";
import { RESET_TOKEN_PATTERN } from "../password-reset-token";
import {
  MAX_PASSWORD_BYTES,
  MaxPasswordBytes,
  MIN_PASSWORD_LENGTH,
} from "./password-policy";

const MAX_EMAIL_LENGTH = 254;

export class PasswordResetRequestDto {
  @ApiProperty({
    description:
      "Address of the account. Trimmed and lowercased; the answer is the same whether or not an account exists",
    maxLength: MAX_EMAIL_LENGTH,
  })
  @NormalizedEmail()
  @IsEmail()
  @MaxLength(MAX_EMAIL_LENGTH)
  email: string;

  @ApiPropertyOptional({
    description: "Language of the email; English when absent",
    enum: [...EMAIL_LOCALES],
  })
  @IsOptional()
  @IsIn(EMAIL_LOCALES)
  locale?: EmailLocale;
}

export class PasswordResetConfirmDto {
  @ApiProperty({
    description:
      "Token from the reset link (the #token= fragment): 43 base64url characters",
    pattern: RESET_TOKEN_PATTERN.source,
  })
  @IsString()
  @Matches(RESET_TOKEN_PATTERN)
  token: string;

  @ApiProperty({
    description: `New password: at least ${MIN_PASSWORD_LENGTH} characters and at most ${MAX_PASSWORD_BYTES} bytes in UTF-8`,
    minLength: MIN_PASSWORD_LENGTH,
  })
  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxPasswordBytes()
  password: string;
}
