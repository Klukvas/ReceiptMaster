import { clientIpRateSubject } from "./client-ip-subject";

describe("clientIpRateSubject", () => {
  it("keeps an IPv4 address as is", () => {
    expect(clientIpRateSubject("203.0.113.7")).toBe("203.0.113.7");
  });

  it.each([
    "::ffff:203.0.113.7",
    "::FFFF:cb00:7107",
    "0:0:0:0:0:ffff:203.0.113.7",
  ])("turns the IPv4-mapped %p into the plain IPv4 address", (mapped) => {
    expect(clientIpRateSubject(mapped)).toBe("203.0.113.7");
  });

  it("gives two addresses of one /64 the same subject", () => {
    expect(clientIpRateSubject("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(clientIpRateSubject("2001:0db8:0001:0002:ffff:abcd:0:9")).toBe(
      "2001:db8:1:2::/64",
    );
  });

  it("tells different /64 prefixes apart", () => {
    expect(clientIpRateSubject("2001:db8:1:2::1")).not.toBe(
      clientIpRateSubject("2001:db8:1:3::1"),
    );
  });

  it("expands :: wherever it is and drops a zone index", () => {
    expect(clientIpRateSubject("::1")).toBe("0:0:0:0::/64");
    expect(clientIpRateSubject("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(clientIpRateSubject("2001:db8::")).toBe("2001:db8:0:0::/64");
  });

  it.each(["", "not-an-ip", "300.1.1.1", "2001:db8:::1"])(
    "keys malformed %p verbatim, apart from every real address",
    (malformed) => {
      const subject = clientIpRateSubject(malformed);

      expect(subject).toBe(`invalid:${malformed}`);
      expect(clientIpRateSubject(malformed)).toBe(subject);
    },
  );
});
