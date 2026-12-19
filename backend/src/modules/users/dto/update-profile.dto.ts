import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsEmail, IsOptional, IsString } from "class-validator";
import { NormalizedEmail } from "../../../common/dto/normalized-email";

export class UpdateProfileDto {
  @ApiProperty({ description: "Trimmed and lowercased before validation" })
  @NormalizedEmail()
  @IsEmail()
  email: string;

  @ApiPropertyOptional({
    description:
      "Required when `email` names another mailbox than the current one; ignored otherwise",
  })
  @IsOptional()
  @IsString()
  currentPassword?: string;
}
