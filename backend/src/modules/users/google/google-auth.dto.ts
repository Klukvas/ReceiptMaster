import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
} from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { AttributionDto, sanitizeAttribution } from "../dto/attribution.dto";

export const MAX_EXCHANGE_CODE_LENGTH = 128;
export const MAX_LOCALE_LENGTH = 8;

export class GoogleExchangeDto {
  @ApiProperty({
    description:
      "The one-time code from the `/auth/google/done#code=` fragment; valid for 60 seconds, once",
    maxLength: MAX_EXCHANGE_CODE_LENGTH,
  })
  @IsString()
  @MaxLength(MAX_EXCHANGE_CODE_LENGTH)
  code: string;

  @ApiPropertyOptional({
    description:
      "Language of the welcome email if this creates the account; an unknown one falls back to the default",
    maxLength: MAX_LOCALE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_LOCALE_LENGTH)
  locale?: string;

  @ApiHideProperty()
  @IsOptional()
  @ValidateNested()
  @Transform(({ value }) => sanitizeAttribution(value), { toClassOnly: true })
  attribution?: AttributionDto;
}

export class GoogleLinkDto {
  @ApiProperty({ description: "The account's current password" })
  @IsString()
  currentPassword: string;
}

export class GoogleLinkResponseDto {
  @ApiProperty({
    description: "The Google consent URL to navigate the browser to",
  })
  url: string;
}
