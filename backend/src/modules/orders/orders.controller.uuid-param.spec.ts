import { ParseUUIDPipe } from "@nestjs/common";
import { GUARDS_METADATA, ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import { OrdersController } from "./orders.controller";
import { UserThrottlerGuard } from "../../common/guards/user-throttler.guard";

// Regression: GET /orders/undefined used to reach Postgres and answer 500
// ("invalid input syntax for type uuid"); it must be refused as a 400 by the pipe.
describe("OrdersController :id params", () => {
  it.each([
    "findOne",
    "confirm",
    "update",
    "cancel",
    "remove",
    "repeat",
  ] as const)("%s validates :id as a UUID", (method) => {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      OrdersController,
      method,
    ) as Record<string, { data: string; pipes: unknown[] }>;
    const idArg = Object.values(args).find((arg) => arg.data === "id");
    expect(idArg?.pipes).toContain(ParseUUIDPipe);
  });

  it("repeat is limited per user", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      OrdersController.prototype.repeat,
    ) as unknown[];
    expect(guards).toContain(UserThrottlerGuard);
  });
});
