import { Module } from "@nestjs/common";
import { EmailSenderService } from "./email-sender.service";
import { EMAIL_SENDER } from "./email.types";

/** Self-contained: imports no domain module, so any of them can import this one without a cycle. */
@Module({
  providers: [
    EmailSenderService,
    { provide: EMAIL_SENDER, useExisting: EmailSenderService },
  ],
  exports: [EMAIL_SENDER],
})
export class EmailModule {}
