import { Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { isIPv6 } from "node:net";

@Injectable()
export class PublicToolsThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const ip = String(req.ip);
    if (!isIPv6(ip)) return ip;
    const canonical = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(
      1,
      -1,
    );
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
    if (mapped) {
      const high = parseInt(mapped[1], 16),
        low = parseInt(mapped[2], 16);
      return [high >> 8, high & 255, low >> 8, low & 255].join(".");
    }
    const [left, right] = canonical.split("::");
    const prefix = left ? left.split(":") : [];
    const suffix = right ? right.split(":") : [];
    return (
      [
        ...prefix,
        ...Array(8 - prefix.length - suffix.length).fill("0"),
        ...suffix,
      ]
        .slice(0, 4)
        .join(":") + "::/64"
    );
  }
}
