import { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";
import {
  EmailPreferencesController,
  UNSUBSCRIBE_DONE_MESSAGE,
} from "./email-preferences.controller";
import { EmailPreferencesService } from "./email-preferences.service";
import { UnsubscribeTokens } from "./unsubscribe-token";

const SECRET = "test-jwt-secret-that-is-at-least-32-characters";
const USER = "0b6c2f8e-7d4a-4f1e-9c3b-5a6d7e8f9a0b";

function setup(optedOut = false) {
  const query = jest.fn(async (sql: string, _params?: unknown[]) =>
    sql.includes("SELECT") ? [{ optedOut }] : [[], 1],
  );
  const tokens = new UnsubscribeTokens(SECRET);
  const service = new EmailPreferencesService(
    { query } as unknown as DataSource,
    tokens,
  );
  const controller = new EmailPreferencesController(service);
  const updates = () =>
    query.mock.calls.filter(([sql]) => String(sql).includes("UPDATE"));
  return { query, tokens, service, controller, updates };
}

describe("email preferences", () => {
  beforeEach(() => jest.spyOn(Logger.prototype, "log").mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it("reads the trial reminder opt-out of the signed-in account", async () => {
    const { controller, query } = setup(true);

    await expect(controller.get({ user: { id: USER } })).resolves.toEqual({
      lifecycleOptOut: true,
    });
    expect(query.mock.calls[0][1]).toEqual([USER]);
  });

  it("switches reminders off and on for the signed-in account only", async () => {
    const { controller, updates } = setup();

    await controller.update({ user: { id: USER } }, { lifecycleOptOut: true });
    await controller.update({ user: { id: USER } }, { lifecycleOptOut: false });

    expect(updates().map(([, params]) => params)).toEqual([
      [USER, true],
      [USER, false],
    ]);
    expect(String(updates()[0][0])).toContain(
      'COALESCE("lifecycle_email_opt_out_at", now())',
    );
  });

  describe("unsubscribe", () => {
    it("opts out the account a body token names, keeping an earlier opt-out time", async () => {
      const { controller, tokens, updates } = setup();

      const answer = await controller.unsubscribe(undefined, {
        token: tokens.sign(USER),
      });

      expect(answer).toEqual({ message: UNSUBSCRIBE_DONE_MESSAGE });
      expect(updates()).toHaveLength(1);
      expect(updates()[0][1]).toEqual([USER]);
      expect(String(updates()[0][0])).toContain(
        '"lifecycle_email_opt_out_at" IS NULL',
      );
    });

    it("takes the RFC 8058 one-click form post with the token in the query", async () => {
      const { controller, tokens, updates } = setup();

      await controller.unsubscribe(tokens.sign(USER), {
        "List-Unsubscribe": "One-Click",
      });

      expect(updates()[0][1]).toEqual([USER]);
    });

    it.each([
      ["a forged token", undefined, { token: `1.${USER}.${"A".repeat(43)}` }],
      ["no token", undefined, {}],
      ["a malformed query", ["a", "b"], { "List-Unsubscribe": "One-Click" }],
      ["a non-object body", undefined, "token"],
      ["a number", 42, null],
    ])(
      "answers %s exactly as a valid token, changing nothing",
      async (_name, queryToken, body) => {
        const { controller, query } = setup();

        const answer = await controller.unsubscribe(queryToken, body);

        expect(answer).toEqual({ message: UNSUBSCRIBE_DONE_MESSAGE });
        expect(query).not.toHaveBeenCalled();
      },
    );
  });
});
