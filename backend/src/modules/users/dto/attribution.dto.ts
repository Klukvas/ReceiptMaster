import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

export class AttributionDto {
  @ApiPropertyOptional({ maxLength: 128, example: "newsletter" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  utmSource?: string;

  @ApiPropertyOptional({ maxLength: 128, example: "email" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  utmMedium?: string;

  @ApiPropertyOptional({ maxLength: 128, example: "spring_launch" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  utmCampaign?: string;

  @ApiPropertyOptional({ maxLength: 128, example: "hero_cta" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  utmContent?: string;

  @ApiPropertyOptional({ maxLength: 128, example: "invoice_generator" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  utmTerm?: string;

  @ApiPropertyOptional({ maxLength: 128, example: "partner42" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  ref?: string;

  @ApiPropertyOptional({ maxLength: 255, example: "https://www.example.com" })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  referrerOrigin?: string;

  @ApiPropertyOptional({ maxLength: 512, example: "/tools/invoice" })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  landingPath?: string;
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

// Read only known scalar fields, even when the discarded input is deeply nested.
export function sanitizeAttribution(
  value: unknown,
): AttributionDto | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const input = value as Record<string, unknown>;
  const result = new AttributionDto();
  const copy = (
    key: keyof AttributionDto,
    limit: number,
    valid?: (text: string) => boolean,
  ) => {
    const text = input[key];
    if (
      typeof text === "string" &&
      text.length <= limit &&
      text.trim() &&
      !/[\p{Cc}\p{Cs}]/u.test(text) &&
      (!valid || valid(text))
    ) {
      result[key] = text;
    }
  };
  copy("utmSource", 128);
  copy("utmMedium", 128);
  copy("utmCampaign", 128);
  copy("utmContent", 128);
  copy("utmTerm", 128);
  copy("ref", 128);
  copy("referrerOrigin", 255, isOrigin);
  copy("landingPath", 512, (path) => /^\/(?!\/)[^?#\\]*$/.test(path));
  return Object.keys(result).length ? result : undefined;
}
