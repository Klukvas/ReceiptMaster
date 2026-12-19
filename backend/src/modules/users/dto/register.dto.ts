import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
} from "class-validator";
import { NormalizedEmail } from "../../../common/dto/normalized-email";
import { EMAIL_LOCALES, type EmailLocale } from "../../email/email.types";
import {
  MAX_PASSWORD_BYTES,
  MaxPasswordBytes,
  MIN_PASSWORD_LENGTH,
} from "./password-policy";

export class RegisterDto {
  @ApiProperty({
    description: "Address of the new account. Trimmed and lowercased",
    example: "user@example.com",
  })
  @NormalizedEmail()
  @IsEmail()
  email: string;

  @ApiProperty({
    description: `Password: at least ${MIN_PASSWORD_LENGTH} characters and at most ${MAX_PASSWORD_BYTES} bytes in UTF-8`,
    minLength: MIN_PASSWORD_LENGTH,
  })
  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxPasswordBytes()
  password: string;

  @ApiPropertyOptional({
    description: "Language of the welcome email; English when absent",
    enum: [...EMAIL_LOCALES],
  })
  @IsOptional()
  @IsIn(EMAIL_LOCALES)
  locale?: EmailLocale;
}
