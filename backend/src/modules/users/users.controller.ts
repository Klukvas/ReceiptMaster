import {
  Controller,
  Post,
  Body,
  Get,
  UseGuards,
  Request,
  Req,
  Patch,
  Optional,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from "@nestjs/swagger";
import { ThrottlerGuard, Throttle } from "@nestjs/throttler";
import { SignInMethods, UsersService } from "./users.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { ChangePasswordDto } from "./dto/change-password.dto";
import {
  AuthResponseDto,
  ChangePasswordResponseDto,
} from "./dto/auth-response.dto";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { User } from "./entities/user.entity";
import { ApiFailureResponses } from "../../openapi/api-docs.decorators";
import { WelcomeEmailService } from "./welcome-email.service";
import { TrialService } from "../subscription/trial/trial.service";
import {
  clientIpOf,
  type ClientAddressSource,
} from "../subscription/trial/client-ip";

@ApiTags("auth")
@Controller("auth")
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly welcomeEmails: WelcomeEmailService,
    @Optional() private readonly trials?: TrialService,
  ) {}

  @Post("register")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: "Register a new user" })
  @ApiResponse({
    status: 201,
    description: "User registered successfully",
    type: AuthResponseDto,
  })
  @ApiResponse({
    status: 409,
    description: "User with this email already exists",
  })
  @ApiResponse({
    status: 429,
    description:
      "More than 5 attempts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async register(
    @Body() registerDto: RegisterDto,
    @Req() request: ClientAddressSource = {},
  ): Promise<AuthResponseDto> {
    const response = await this.usersService.register(registerDto);
    // After the account is committed, and never awaited: mail must not slow or fail sign-up.
    this.welcomeEmails.sendDetached(response.user, registerDto.locale);
    // Awaited so the first status read already shows the trial, but it never throws: a
    // refusal or failure is logged and the account simply starts on Free.
    await this.trials?.grantAtRegistration(
      response.user.id,
      clientIpOf(request),
    );
    return response;
  }

  @Post("login")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: "Login" })
  @ApiResponse({
    status: 201,
    description: "Login successful",
    type: AuthResponseDto,
  })
  @ApiResponse({ status: 401, description: "Invalid credentials" })
  @ApiResponse({
    status: 429,
    description:
      "More than 5 attempts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async login(@Body() loginDto: LoginDto): Promise<AuthResponseDto> {
    return this.usersService.login(loginDto);
  }

  @Post("refresh")
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @ApiOperation({ summary: "Refresh access token using refresh token" })
  @ApiResponse({
    status: 201,
    description: "Tokens refreshed successfully",
    type: AuthResponseDto,
  })
  @ApiFailureResponses({
    400: "Malformed or missing refresh_token",
    401: "Unknown, expired or already redeemed refresh token, or inactive user (UNAUTHORIZED); single use. A redeemed token presented again more than 30 s after its redemption also revokes every live token of its rotation family",
    429: "Too many refresh attempts from this client (20 per minute; RATE_LIMITED, with retryAfterSeconds)",
  })
  async refresh(@Body() body: RefreshTokenDto): Promise<AuthResponseDto> {
    return this.usersService.refreshToken(body.refresh_token);
  }

  @Post("logout")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({ summary: "Logout and revoke refresh token" })
  @ApiResponse({
    status: 201,
    description:
      "Logged out successfully. Every access token of the user stops working (other devices refresh). Only a refresh token of the signed-in user is revoked; any other token gets the same answer and is left alone",
  })
  async logout(
    @Body() body: RefreshTokenDto,
    @Request() req: { user: User },
  ): Promise<{ message: string }> {
    await this.usersService.revokeRefreshToken(body.refresh_token, req.user.id);
    return { message: "Logged out successfully" };
  }

  @Get("profile")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({ summary: "Get current user profile" })
  @ApiResponse({
    status: 200,
    description:
      "User profile, with `googleLinked` (a Google account is connected) and `hasPassword` (false for an account created through Google until a password reset sets one)",
    type: User,
  })
  @ApiResponse({ status: 401, description: "Unauthorized" })
  async getProfile(
    @Request() req,
  ): Promise<Omit<User, "password" | "google_sub"> & SignInMethods> {
    // google_sub is not selected for req.user; dropped here too so it can never leak.
    const {
      password: _password,
      google_sub: _googleSub,
      password_set: _passwordSet,
      ...profile
    } = req.user as User;
    const methods = await this.usersService.signInMethodsOf(profile.id);
    return { ...profile, ...methods };
  }

  @Patch("profile")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({
    summary: "Update current user profile",
    description:
      "Changing the email to another mailbox requires currentPassword; keeping it (any casing) does not.",
  })
  @ApiResponse({ status: 200, description: "Profile updated", type: User })
  @ApiFailureResponses({
    400: 'VALIDATION_ERROR: currentPassword missing for an email change ("Current password is required to change the email") or wrong ("Current password is incorrect", as in change-password); or a malformed email',
    401: "Unauthorized",
    409: "USER_ALREADY_EXISTS: another account uses this email",
  })
  async updateProfile(
    @Request() req,
    @Body() updateProfileDto: UpdateProfileDto,
  ): Promise<Omit<User, "password">> {
    return this.usersService.updateProfile(req.user.id, updateProfileDto);
  }

  @Post("change-password")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({ summary: "Change current user password" })
  @ApiResponse({
    status: 201,
    description:
      "Password changed. Every other session is signed out (access and refresh tokens); the response carries a new token pair for the calling session",
    type: ChangePasswordResponseDto,
  })
  @ApiResponse({ status: 400, description: "Validation error" })
  @ApiResponse({ status: 401, description: "Unauthorized" })
  async changePassword(
    @Request() req,
    @Body() changePasswordDto: ChangePasswordDto,
  ): Promise<ChangePasswordResponseDto> {
    const session = await this.usersService.changePassword(
      req.user.id,
      changePasswordDto,
    );
    return { message: "Password changed successfully", ...session };
  }
}
