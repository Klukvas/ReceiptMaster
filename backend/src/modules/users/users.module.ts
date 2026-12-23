import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { User } from "./entities/user.entity";
import { RefreshToken } from "./entities/refresh-token.entity";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { AuditLog } from "../../common/entities/audit-log.entity";
import { AuditLogService } from "../../common/services/audit-log.service";
import { EmailModule } from "../email/email.module";
import { PasswordResetController } from "./password-reset.controller";
import { PasswordResetService } from "./password-reset.service";
import { PasswordResetStore } from "./password-reset-store";
import { passwordResetRedisProvider } from "./password-reset-redis";
import { WelcomeEmailService } from "./welcome-email.service";
import { TrialModule } from "../subscription/trial/trial.module";
import { GoogleAuthController } from "./google/google-auth.controller";
import { GoogleAccountLinker } from "./google/google-account-linker";
import { GoogleSignInService } from "./google/google-sign-in.service";
import { GoogleSignInStore } from "./google/google-sign-in-store";
import { GoogleSignInEnabledGuard } from "./google/google-sign-in-enabled.guard";

@Module({
  imports: [
    // AuditLog: a completed password reset is recorded explicitly, with its user id.
    TypeOrmModule.forFeature([User, RefreshToken, AuditLog]),
    PassportModule,
    EmailModule,
    // The trial alone, not SubscriptionModule: registration needs only the grant.
    TrialModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get<string>("JWT_SECRET"),
        signOptions: {
          expiresIn: configService.get<string>("JWT_EXPIRES_IN"),
        },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [UsersController, PasswordResetController, GoogleAuthController],
  providers: [
    UsersService,
    JwtStrategy,
    AuditLogService,
    PasswordResetService,
    PasswordResetStore,
    passwordResetRedisProvider,
    WelcomeEmailService,
    GoogleSignInEnabledGuard,
    GoogleSignInStore,
    GoogleAccountLinker,
    GoogleSignInService,
  ],
  exports: [UsersService],
})
export class UsersModule {}
