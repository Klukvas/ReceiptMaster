import { readFileSync } from "fs";
import { join } from "path";
import { ValidationPipe } from "@nestjs/common";
import { RegisterDto } from "./register.dto";

describe("registration attribution", () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  async function parse(attribution: unknown) {
    const dto: RegisterDto = await pipe.transform(
      { email: "new@example.com", password: "password123", attribution },
      { type: "body", metatype: RegisterDto },
    );
    return dto.attribution;
  }

  const campaign = "a".repeat(128);
  const limits = {
    utmSource: campaign,
    utmMedium: campaign,
    utmCampaign: campaign,
    utmContent: campaign,
    utmTerm: campaign,
    ref: campaign,
    referrerOrigin: "https://" + Array(4).fill("a".repeat(61)).join("."),
    landingPath: "/" + "a".repeat(511),
  };

  it("keeps attribution out of the public OpenAPI contract", () => {
    const contract = JSON.parse(
      readFileSync(join(__dirname, "../../../../openapi.json"), "utf8"),
    ) as { components: { schemas: Record<string, { properties: unknown }> } };
    const { schemas } = contract.components;
    expect(schemas.RegisterDto.properties).not.toHaveProperty("attribution");
    expect(schemas).not.toHaveProperty("AttributionDto");
  });

  it("accepts every field at its limit and discards unknown keys", async () => {
    expect(limits.referrerOrigin).toHaveLength(255);
    expect(await parse({ ...limits, unknown: true })).toEqual(limits);
  });

  it("drops each field one character over its limit", async () => {
    const oversized = Object.fromEntries(
      Object.entries(limits).map(([key, value]) => [key, value + "x"]),
    );
    expect(await parse(oversized)).toBeUndefined();
  });

  it.each([
    { value: null },
    { value: false },
    { value: 42 },
    { value: "text" },
    { value: [{ ref: "x" }] },
  ])("ignores non-object attribution $value", async ({ value }) => {
    expect(await parse(value)).toBeUndefined();
  });

  it("drops wrong types and controls independently", async () => {
    expect(
      await parse({
        utmSource: "pdf",
        utmMedium: 1,
        utmCampaign: false,
        utmContent: ["test"],
        utmTerm: {},
        ref: "a\u0000b",
        referrerOrigin: "https://a\n.example",
        landingPath: "/bad\u007f",
      }),
    ).toEqual({ utmSource: "pdf" });
  });

  it.each([
    ["https://example.com/path", "/page?q=1"],
    ["https://example.com?x", "/page#x"],
    ["https://user@example.com", "//example.com"],
    ["file:///tmp", "relative"],
    ["bad", "https://example.com"],
  ])("rejects origin %s and path %s", async (referrerOrigin, landingPath) => {
    expect(await parse({ referrerOrigin, landingPath })).toBeUndefined();
  });
});
