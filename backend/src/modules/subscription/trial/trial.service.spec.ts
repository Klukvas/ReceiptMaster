import { Logger } from "@nestjs/common";
import { TrialService } from "./trial.service";
import { TrialIpKeys } from "./trial-ip-keys";
import { isTrialEligible } from "./trial-state";
import { UserSubscription } from "../entities/user-subscription.entity";

const SECRET = "test-only-validation-value-32-characters";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const IP = "203.0.113.7";
const ENDS_AT = new Date("2027-01-06T12:00:00.000Z");

const row = (overrides: Partial<UserSubscription> = {}): UserSubscription =>
  ({
    id: "row-1",
    user_id: USER_ID,
    plan: "free",
    creem_customer_id: null,
    creem_subscription_id: null,
    creem_status: null,
    creem_event_at: null,
    current_period_end: null,
    trial_ends_at: null,
    ...overrides,
  }) as UserSubscription;

interface Options {
  enabled?: boolean | undefined;
  cap?: number | undefined;
  grantedToday?: number;
  existing?: UserSubscription | null;
  grantRows?: { trial_ends_at: Date }[];
  ipCount?: number;
}

function setup(options: Options = {}) {
  const {
    enabled,
    cap,
    grantedToday = 0,
    existing = null,
    grantRows = [{ trial_ends_at: ENDS_AT }],
    ipCount = 0,
  } = options;
  const config = {
    get: (key: string) =>
      ({ TRIAL_ENABLED: enabled, TRIAL_DAILY_CAP: cap, JWT_SECRET: SECRET })[
        key
      ],
  };
  const query = jest.fn(async (sql: string, _parameters?: unknown[]) => {
    if (sql.includes("lock_timeout")) return [];
    if (sql.includes("pg_advisory_xact_lock")) return [];
    if (sql.includes("count(*)")) return [{ count: grantedToday }];
    if (sql.includes("INSERT INTO")) return grantRows;
    throw new Error(`unexpected SQL ${sql}`);
  });
  const manager = {
    query,
    findOne: jest.fn().mockResolvedValue(existing),
  };
  const dataSource = {
    manager,
    transaction: jest.fn(async (work: (m: typeof manager) => unknown) =>
      work(manager),
    ),
  };
  const ipCounter = {
    read: jest.fn().mockResolvedValue(ipCount),
    reserve: jest.fn().mockResolvedValue(ipCount < 3),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const alerts = { notify: jest.fn() };
  const service = new TrialService(
    config as never,
    dataSource as never,
    ipCounter,
    alerts as never,
  );
  return { service, query, dataSource, ipCounter, alerts, manager };
}

const ipKey = new TrialIpKeys(SECRET).forIp(IP);

describe("TrialService.grant", () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it("reserves the IP slot first, then grants with one guarded upsert under a bounded grant lock", async () => {
    const { service, query, ipCounter, dataSource } = setup();

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "granted",
      endsAt: ENDS_AT,
    });
    expect(ipCounter.reserve).toHaveBeenCalledWith(ipKey, 3, 86_400);
    expect(ipCounter.reserve.mock.invocationCallOrder[0]).toBeLessThan(
      dataSource.transaction.mock.invocationCallOrder[0],
    );
    expect(ipCounter.release).not.toHaveBeenCalled();
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '2s'");
    expect(statements[1]).toContain("pg_advisory_xact_lock");
    expect(statements[2]).toContain("count(*)");
    expect(statements[3]).toMatch(/ON CONFLICT \("user_id"\) DO UPDATE/);
    for (const guard of [
      '"trial_ends_at" IS NULL',
      "\"plan\" = 'free'",
      '"creem_subscription_id" IS NULL',
      '"creem_event_at" IS NULL',
    ])
      expect(statements[3]).toContain(guard);
    expect(query.mock.calls[3][1]).toEqual([USER_ID, "14 days"]);
  });

  it("keys the IP counter on an HMAC, never the address itself", () => {
    expect(ipKey).toMatch(/^[0-9a-f]{64}$/);
    expect(ipKey).not.toContain(IP);
    expect(new TrialIpKeys(SECRET).forIp("::ffff:203.0.113.7")).toBe(ipKey);
    expect(new TrialIpKeys("another-secret-value").forIp(IP)).not.toBe(ipKey);
  });

  it.each([
    ["already trialled", row({ trial_ends_at: new Date("2026-01-01") })],
    ["on a paid plan", row({ plan: "pro" })],
    ["linked to a subscription", row({ creem_subscription_id: "sub_1" })],
    [
      "paid once and downgraded",
      row({ creem_event_at: new Date("2026-01-01") }),
    ],
  ])("refuses an account %s without touching caps", async (_name, existing) => {
    const { service, dataSource, ipCounter } = setup({ existing });

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "ineligible",
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(ipCounter.reserve).not.toHaveBeenCalled();
  });

  it("answers ineligible when the guarded upsert changed nothing (a concurrent grant or payment)", async () => {
    const { service, ipCounter } = setup({ grantRows: [] });

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "ineligible",
    });
    expect(ipCounter.release).toHaveBeenCalledWith(ipKey);
  });

  it("refuses everything while the kill switch is off", async () => {
    const { service, dataSource, ipCounter } = setup({ enabled: false });

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "refused",
      reason: "disabled",
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(ipCounter.reserve).not.toHaveBeenCalled();
  });

  it("refuses the fourth trial from one address in the window", async () => {
    const { service, dataSource, ipCounter } = setup({ ipCount: 3 });

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "refused",
      reason: "ip_cap",
    });
    expect(ipCounter.reserve).toHaveBeenCalledWith(ipKey, 3, 86_400);
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(ipCounter.release).not.toHaveBeenCalled();
  });

  it("grants at most three of many parallel requests from one address", async () => {
    const { service, ipCounter } = setup();
    let slots = 0;
    ipCounter.reserve.mockImplementation(async () => {
      slots += 1;
      if (slots <= 3) return true;
      slots -= 1;
      return false;
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => service.grant(USER_ID, IP)),
    );

    expect(results.filter((r) => r.outcome === "granted")).toHaveLength(3);
    expect(results.filter((r) => r.outcome === "refused")).toHaveLength(5);
  });

  it("fails closed when Redis cannot count the address (the API path)", async () => {
    const { service, ipCounter, dataSource } = setup();
    ipCounter.reserve.mockRejectedValue(new Error("Connection is closed."));
    const warn = jest.spyOn(Logger.prototype, "warn");

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "refused",
      reason: "ip_unchecked",
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "trial.ip_check_failed on_failure=refuse Error",
    );
  });

  it("fails open on request when Redis cannot count the address: the daily cap still bounds abuse", async () => {
    const { service, ipCounter } = setup();
    ipCounter.reserve.mockRejectedValue(new Error("Connection is closed."));

    await expect(service.grant(USER_ID, IP, "grant")).resolves.toMatchObject({
      outcome: "granted",
    });
    expect(ipCounter.release).not.toHaveBeenCalled();
  });

  it("counts no IP when the request has none", async () => {
    const { service, ipCounter } = setup();

    await service.grant(USER_ID, null);

    expect(ipCounter.reserve).not.toHaveBeenCalled();
    expect(ipCounter.release).not.toHaveBeenCalled();
  });

  it("returns the slot and rethrows when the grant fails", async () => {
    const { service, ipCounter, dataSource } = setup();
    dataSource.transaction.mockRejectedValue(new Error("connection reset"));

    await expect(service.grant(USER_ID, IP)).rejects.toThrow(
      "connection reset",
    );
    expect(ipCounter.release).toHaveBeenCalledWith(ipKey);
  });

  it("refuses as busy and returns the slot when the grant lock times out", async () => {
    const { service, ipCounter, dataSource } = setup();
    dataSource.transaction.mockRejectedValue(
      Object.assign(new Error("canceling statement due to lock timeout"), {
        driverError: { code: "55P03" },
      }),
    );

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "refused",
      reason: "busy",
    });
    expect(ipCounter.release).toHaveBeenCalledWith(ipKey);
  });

  it("refuses once the daily cap is reached, with no upsert, and returns the slot", async () => {
    const { service, query, alerts, ipCounter } = setup({
      cap: 50,
      grantedToday: 50,
    });

    await expect(service.grant(USER_ID, IP)).resolves.toEqual({
      outcome: "refused",
      reason: "daily_cap",
    });
    expect(ipCounter.release).toHaveBeenCalledWith(ipKey);
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT"))).toBe(
      false,
    );
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("alerts the operator once, on the grant that fills the daily cap", async () => {
    const below = setup({ cap: 50, grantedToday: 48 });
    await below.service.grant(USER_ID, IP);
    expect(below.alerts.notify).not.toHaveBeenCalled();

    const filling = setup({ cap: 50, grantedToday: 49 });
    await filling.service.grant(USER_ID, IP);
    expect(filling.alerts.notify).toHaveBeenCalledWith({
      category: "trial_cap",
      id: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it("defaults to enabled with a daily cap of 50", async () => {
    const atDefault = setup({ grantedToday: 50 });
    await expect(atDefault.service.grant(USER_ID, IP)).resolves.toMatchObject({
      reason: "daily_cap",
    });
    const below = setup({ grantedToday: 49 });
    await expect(below.service.grant(USER_ID, IP)).resolves.toMatchObject({
      outcome: "granted",
    });
  });
});

describe("TrialService.grantAtRegistration", () => {
  afterEach(() => jest.restoreAllMocks());

  it("never throws and logs a failure by user id and error name only", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const { service, manager } = setup();
    manager.findOne.mockRejectedValue(new TypeError(`secret ${IP}`));

    await expect(
      service.grantAtRegistration(USER_ID, IP),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      `trial.grant_failed user=${USER_ID} TypeError`,
    );
  });

  it("grants without the IP cap when Redis is down, and logs it", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const { service, ipCounter, dataSource } = setup();
    ipCounter.reserve.mockRejectedValue(new Error("Connection is closed."));

    await service.grantAtRegistration(USER_ID, IP);

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "trial.ip_check_failed on_failure=grant Error",
    );
  });

  it("stays free when the grant lock times out", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const log = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    const { service, dataSource } = setup();
    dataSource.transaction.mockRejectedValue({ code: "55P03" });

    await expect(
      service.grantAtRegistration(USER_ID, IP),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      `trial.grant_lock_timeout user=${USER_ID}`,
    );
    expect(log).toHaveBeenCalledWith(
      `trial.refused user=${USER_ID} reason=busy`,
    );
  });

  it("logs a refusal without the address", async () => {
    const log = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    const { service } = setup({ ipCount: 3 });

    await service.grantAtRegistration(USER_ID, IP);

    expect(log).toHaveBeenCalledWith(
      `trial.refused user=${USER_ID} reason=ip_cap`,
    );
  });
});

describe("TrialService.statusFor", () => {
  const now = new Date("2026-12-23T12:00:00.000Z");

  it("reports a running trial of a free account as active", async () => {
    const { service, ipCounter } = setup();
    const endsAt = new Date(now.getTime() + 1000);

    await expect(
      service.statusFor(row({ trial_ends_at: endsAt }), IP, now),
    ).resolves.toEqual({ status: "active", endsAt: endsAt.toISOString() });
    expect(ipCounter.read).not.toHaveBeenCalled();
  });

  it.each([
    ["an expired trial", row({ trial_ends_at: new Date(now.getTime() - 1) })],
    ["a trial that ends now", row({ trial_ends_at: now })],
    ["a paid plan", row({ plan: "business" })],
    [
      "a paid plan inside its old trial",
      row({ plan: "pro", trial_ends_at: new Date(now.getTime() + 1000) }),
    ],
    ["a former payer", row({ creem_event_at: new Date("2026-01-01") })],
  ])("reports nothing to offer for %s", async (_name, subscription) => {
    const { service } = setup();
    await expect(service.statusFor(subscription, IP, now)).resolves.toBeNull();
  });

  it.each([
    ["available", {}],
    ["unavailable", { enabled: false }],
    ["unavailable", { ipCount: 3 }],
    ["unavailable", { cap: 10, grantedToday: 10 }],
  ] as const)(
    "reports %s for an eligible account with %o",
    async (status, options) => {
      const { service } = setup(options);
      await expect(service.statusFor(row(), IP, now)).resolves.toEqual({
        status,
      });
    },
  );

  it("reports unavailable when Redis cannot read the address, as the API would refuse", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { service, ipCounter } = setup();
    ipCounter.read.mockRejectedValue(new Error("Connection is closed."));

    await expect(service.statusFor(row(), IP, now)).resolves.toEqual({
      status: "unavailable",
    });
    jest.restoreAllMocks();
  });

  it("treats a missing row as a fresh eligible account", async () => {
    expect(isTrialEligible(null)).toBe(true);
    await expect(setup().service.statusFor(null, null, now)).resolves.toEqual({
      status: "available",
    });
  });
});
