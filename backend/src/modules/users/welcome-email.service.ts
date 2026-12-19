import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { resolveEmailLocale } from "../email/email-locale";
import { EMAIL_SENDER, type EmailSender } from "../email/email.types";
import { renderWelcomeEmail } from "../email/templates/render-email";
import { frontendOrigin } from "./frontend-origin";

export interface NewAccount {
  readonly id: string;
  readonly email: string;
}

/** One welcome email per account; registration never waits for it nor fails with it. */
@Injectable()
export class WelcomeEmailService {
  private readonly logger = new Logger(WelcomeEmailService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
  ) {}

  /** Returns at once; a failure is logged with the user id and the error name only. */
  sendDetached(account: NewAccount, locale?: string): void {
    this.send(account, locale).catch((error: unknown) =>
      this.logger.warn(
        `welcome_email.failed user=${account.id} ${error instanceof Error ? error.name : typeof error}`,
      ),
    );
  }

  private async send(account: NewAccount, requestedLocale?: string) {
    const locale = resolveEmailLocale(requestedLocale);
    const rendered = renderWelcomeEmail({
      locale,
      appUrl: frontendOrigin(this.config),
    });
    await this.sender.send({
      kind: "welcome",
      locale,
      to: { email: account.email, userId: account.id },
      ...rendered,
      idempotencyKey: `welcome:${account.id}`,
    });
  }
}
