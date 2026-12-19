import { Logger } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { EmailSenderService } from "./email-sender.service";
import { EmailModule } from "./email.module";
import { EMAIL_SENDER, type EmailSender } from "./email.types";

describe("EmailModule", () => {
  afterEach(() => jest.restoreAllMocks());

  it("provides the sender under EMAIL_SENDER and imports no domain module", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    jest.spyOn(Logger.prototype, "error").mockImplementation();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        EmailModule,
      ],
    }).compile();

    const sender = moduleRef.get<EmailSender>(EMAIL_SENDER);
    expect(sender).toBeInstanceOf(EmailSenderService);
    expect(Reflect.getMetadata("imports", EmailModule) ?? []).toEqual([]);
    await moduleRef.close();
  });
});
