import { createHash } from "crypto";
import { Logger } from "@nestjs/common";
import { CreemClient, discountCodeDigest } from "./creem.client";

const SECRET = "test-only-validation-value-32-characters";

const makeClient = (environment: string | undefined = "test") =>
  new CreemClient({
    get: (key: string) =>
      ({
        CREEM_API_KEY: "creem_test_key",
        CREEM_ENVIRONMENT: environment,
        JWT_SECRET: SECRET,
      })[key],
  } as never);

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("CreemClient", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch");
  });
  afterEach(() => fetchMock.mockRestore());

  it("posts a checkout to the test API with the user in the metadata", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ checkout_url: "https://checkout.creem.io/ch_1" }),
    );

    const link = await makeClient().createCheckout({
      productId: "prod_1",
      userId: "user-1",
      customerEmail: "buyer@example.test",
      successUrl: "https://app.example.test/settings?tab=subscription",
    });

    expect(link).toEqual({
      checkoutUrl: "https://checkout.creem.io/ch_1",
      discountApplied: false,
    });
    const [requestUrl, init] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe("https://test-api.creem.io/v1/checkouts");
    expect(init?.headers).toMatchObject({ "x-api-key": "creem_test_key" });
    expect(JSON.parse(String(init?.body))).toEqual({
      product_id: "prod_1",
      request_id: "user-1",
      success_url: "https://app.example.test/settings?tab=subscription",
      customer: { email: "buyer@example.test" },
      metadata: { userId: "user-1" },
    });
  });

  describe("discount codes", () => {
    const CODE = "LAUNCH-50";
    const checkout = () =>
      makeClient().createCheckout({
        productId: "prod_1",
        userId: "user-1",
        customerEmail: "buyer@example.test",
        successUrl: "https://app.example.test/",
        discountCode: CODE,
      });
    const sentBodies = () =>
      fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    let logged: string[];

    beforeEach(() => {
      logged = [];
      const capture = (message: unknown, ...rest: unknown[]) => {
        logged.push([message, ...rest].map(String).join(" "));
      };
      jest.spyOn(Logger.prototype, "warn").mockImplementation(capture);
      jest.spyOn(Logger.prototype, "error").mockImplementation(capture);
    });
    afterEach(() => jest.restoreAllMocks());

    it("sends the code as discount_code and reports it applied", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ checkout_url: "https://checkout.creem.io/ch_2" }),
      );

      await expect(checkout()).resolves.toEqual({
        checkoutUrl: "https://checkout.creem.io/ch_2",
        discountApplied: true,
      });
      expect(sentBodies()).toEqual([
        expect.objectContaining({ discount_code: CODE, product_id: "prod_1" }),
      ]);
    });

    it.each([400, 422])(
      "retries once without the code on a %i that names the discount",
      async (status) => {
        fetchMock
          .mockResolvedValueOnce(
            jsonResponse(
              { message: `Discount code ${CODE} not found` },
              status,
            ),
          )
          .mockResolvedValueOnce(
            jsonResponse({ checkout_url: "https://checkout.creem.io/ch_3" }),
          );

        await expect(checkout()).resolves.toEqual({
          checkoutUrl: "https://checkout.creem.io/ch_3",
          discountApplied: false,
        });
        const [first, second] = sentBodies();
        expect(first.discount_code).toBe(CODE);
        expect(first.request_id).toBe("user-1");
        expect(second).not.toHaveProperty("discount_code");
        // A distinct id, so Creem cannot dedupe the retry against the refused attempt.
        expect(second).toEqual({
          ...first,
          discount_code: undefined,
          request_id: "user-1:nodiscount",
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(logged.join("\n")).toContain(
          `hmac:${discountCodeDigest(CODE, SECRET)}`,
        );
        expect(logged.join("\n")).not.toContain(CODE);
      },
    );

    it.each([
      [
        "a 400 that does not name the discount",
        400,
        { message: "Bad product" },
      ],
      [
        "a 422 that does not name the discount",
        422,
        { message: "Invalid email" },
      ],
      ["a 403 that names the discount", 403, { message: "discount forbidden" }],
      ["a 500", 500, { message: "discount service down" }],
    ])("does not retry on %s", async (_name, status, body) => {
      fetchMock.mockResolvedValue(jsonResponse(body, status));

      await expect(checkout()).rejects.toMatchObject({
        errorCode: "PAYMENT_PROVIDER_FAILED",
        statusCode: 502,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(logged.join("\n")).not.toContain(CODE);
    });

    it("logs the code as a keyed HMAC, not a plain hash anyone could recompute", () => {
      const digest = discountCodeDigest(CODE, SECRET);
      expect(digest).toMatch(/^[0-9a-f]{16}$/);
      expect(digest).not.toBe(
        createHash("sha256").update(CODE).digest("hex").slice(0, 16),
      );
      expect(discountCodeDigest(CODE, "another-secret-value")).not.toBe(digest);
    });

    it("does not retry when the network call fails", async () => {
      fetchMock.mockRejectedValue(new Error("socket hang up"));

      await expect(checkout()).rejects.toMatchObject({
        errorCode: "PAYMENT_PROVIDER_FAILED",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("propagates a failure of the retry without the code", async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ message: "Invalid discount" }, 400),
        )
        .mockResolvedValueOnce(jsonResponse({ message: "Forbidden" }, 403));

      await expect(checkout()).rejects.toMatchObject({
        errorCode: "PAYMENT_PROVIDER_FAILED",
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("uses the production API only when the environment says so", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ customer_portal_link: "https://creem.io/portal/x" }),
    );

    await makeClient("production").createPortalLink("cust_1");
    await makeClient(undefined).createPortalLink("cust_1");

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.creem.io/v1/customers/billing",
      "https://test-api.creem.io/v1/customers/billing",
    ]);
  });

  it.each([
    ["an error status", () => jsonResponse({ message: ["Forbidden"] }, 403)],
    ["a response without a URL", () => jsonResponse({ id: "ch_1" })],
    [
      "a URL that is not https",
      () => jsonResponse({ checkout_url: "javascript:alert(1)" }),
    ],
  ])("answers 502 without provider detail on %s", async (_name, respond) => {
    fetchMock.mockResolvedValue(respond());

    const failure = makeClient()
      .createCheckout({
        productId: "prod_1",
        userId: "user-1",
        customerEmail: "buyer@example.test",
        successUrl: "https://app.example.test/",
      })
      .catch((error: unknown) => error);

    await expect(failure).resolves.toMatchObject({
      errorCode: "PAYMENT_PROVIDER_FAILED",
      statusCode: 502,
      error: "Payment provider request failed",
    });
  });

  it("answers 502 when the network call fails", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));

    await expect(makeClient().createPortalLink("cust_1")).rejects.toMatchObject(
      { errorCode: "PAYMENT_PROVIDER_FAILED" },
    );
  });

  it("switches the product of a subscription with the chosen billing behaviour", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: "sub_1", status: "active", product: "prod_2" }),
    );

    const subscription = await makeClient().changeSubscriptionProduct(
      "sub_1",
      "prod_2",
      "proration-none",
    );

    expect(subscription).toMatchObject({ id: "sub_1", product: "prod_2" });
    const [requestUrl, init] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe(
      "https://test-api.creem.io/v1/subscriptions/sub_1/upgrade",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      product_id: "prod_2",
      update_behavior: "proration-none",
    });
  });

  it("cancels at the end of the period, never immediately", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: "sub_1", status: "scheduled_cancel" }),
    );

    await makeClient().cancelSubscriptionAtPeriodEnd("sub_1");

    const [requestUrl, init] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe(
      "https://test-api.creem.io/v1/subscriptions/sub_1/cancel",
    );
    expect(JSON.parse(String(init?.body))).toEqual({ mode: "scheduled" });
  });

  it("resumes a subscription and answers 502 when the reply is not a subscription", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "sub_1", status: "active" }),
    );
    await expect(
      makeClient().resumeSubscription("sub_1"),
    ).resolves.toMatchObject({ status: "active" });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://test-api.creem.io/v1/subscriptions/sub_1/resume",
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await expect(
      makeClient().resumeSubscription("sub_1"),
    ).rejects.toMatchObject({ errorCode: "PAYMENT_PROVIDER_FAILED" });
  });
});
