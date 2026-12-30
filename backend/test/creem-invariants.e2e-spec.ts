import { CreemService } from "../src/modules/creem/creem.service";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import { RestrictedAppDatabase } from "./helpers/restricted-app-database";
import { userId } from "./helpers/creem-events";
import {
  Delivery,
  Family,
  MINUTE,
  deliveriesOf,
  families,
  familyName,
  fullRefund,
  payment,
  permutations,
  renewAt,
  renewEnd,
  statusAt,
  statusChange,
} from "./helpers/creem-timeline";

const REAL_TIMERS = [
  "hrtime",
  "nextTick",
  "performance",
  "queueMicrotask",
  "setImmediate",
  "clearImmediate",
  "setInterval",
  "clearInterval",
  "setTimeout",
  "clearTimeout",
] as const;
const ENDABLE = ["canceled", "paused"];

/** What must hold once every event of a family has been delivered. */
function violations(
  family: Family,
  before: UserSubscription,
  after: UserSubscription,
): string[] {
  const found: string[] = [];
  const paid = (row: UserSubscription) => row.plan !== "free";
  if (paid(before) && !ENDABLE.includes(before.creem_status ?? ""))
    found.push(`paid plan with status ${before.creem_status} never ends`);
  if (family.refunded === "renewal" && paid(before))
    found.push(`refunded renewal left plan ${before.plan}`);
  if (paid(after)) found.push(`after the period: plan ${after.plan}`);
  const retained =
    !paid(before) &&
    before.creem_status === "paused" &&
    before.creem_subscription_id;
  if (retained && !after.creem_subscription_id)
    found.push("the downgrade unlinked a paused refunded row");
  return found;
}

describeIsolatedPostgres(
  "Creem delivery-order invariants",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let service: CreemService;
    const rows = () => db.app.getRepository(UserSubscription);
    const stored = () => rows().findOneByOrFail({ user_id: userId });
    const deliver = ({ type, object, at }: Delivery) =>
      service.handleWebhookEvent({
        id: `evt_${type}_${at}`,
        eventType: type,
        object,
        created_at: at,
      });
    const reset = async () => {
      await db.admin.query("DELETE FROM creem_adjustments");
      await db.admin.query("DELETE FROM user_subscriptions");
      await rows().insert({ user_id: userId, plan: "free" });
    };
    const afterPeriod = async () => {
      jest.useFakeTimers({
        now: renewEnd + MINUTE,
        doNotFake: [...REAL_TIMERS],
      });
      try {
        await service.downgradeCanceledSubscriptions();
      } finally {
        jest.useRealTimers();
      }
    };

    beforeAll(async () => {
      db = await openMigratedAppDatabase(connection, "creem_invariants");
      const values = {
        BILLING_ENABLED: true,
        CREEM_PRO_PRODUCT_ID: "prod_pro",
        CREEM_BUSINESS_PRODUCT_ID: "prod_business",
      };
      service = new CreemService(
        { get: (key: string) => values[key] } as never,
        rows(),
        { isConfigured: () => true } as never,
        { notify: jest.fn() } as never,
      );
      await db.admin.query(
        "INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')",
        [userId, "test@example.test"],
      );
    });
    beforeEach(reset);
    afterAll(async () => {
      await db?.close();
    });

    it.each(families.map((family) => [familyName(family), family] as const))(
      "%s: every delivery order ends without paid access",
      async (_, family) => {
        const found: string[] = [];
        for (const order of permutations(deliveriesOf(family))) {
          for (const interleave of [false, true]) {
            await reset();
            for (const delivery of order) {
              await deliver(delivery);
              if (interleave) await service.downgradeCanceledSubscriptions();
            }
            const before = await stored();
            await afterPeriod();
            const label = `${order.map((d) => d.name).join(" → ")}${interleave ? " (downgrade between)" : ""}`;
            for (const v of violations(family, before, await stored()))
              found.push(`${label}: ${v}`);
          }
        }
        expect(found).toEqual([]);
      },
      120_000,
    );

    it("a refund after a pause keeps a late renewal ending", async () => {
      await deliver(payment("first"));
      await deliver(statusChange("paused", statusAt, null));
      await deliver(fullRefund("first", statusAt + MINUTE, "paused"));
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: "paused",
        creem_subscription_id: "sub_timeline",
      });

      await deliver(payment("renewal"));
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_status: "paused",
        creem_transaction_id: "tran_renewal",
      });
      await afterPeriod();
      expect(await stored()).toMatchObject({ plan: "free" });
    });

    it("stores a pause after the reversal, so an older renewal stays ending", async () => {
      await deliver(payment("first"));
      await deliver(fullRefund("first", renewAt - MINUTE, "active"));
      await deliver(statusChange("paused", statusAt, null));
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: "paused",
        creem_subscription_id: "sub_timeline",
        creem_event_at: new Date(statusAt),
      });

      await deliver(payment("renewal"));
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_status: "paused",
      });
    });

    it("a resume after the reversal restores active, not the refunded access", async () => {
      await deliver(payment("first"));
      await deliver(statusChange("paused", renewAt - 3 * MINUTE, "first"));
      await deliver(fullRefund("first", renewAt - 2 * MINUTE, "paused"));
      await deliver(statusChange("active", renewAt - MINUTE, "first"));
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: "active",
        current_period_end: null,
        creem_subscription_id: "sub_timeline",
        creem_event_at: new Date(renewAt - MINUTE),
      });
    });

    it.each(["paused", "canceled"])(
      "keeps a %s event that arrives before the first payment",
      async (status) => {
        await deliver(statusChange(status, statusAt, null));
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_status: status,
          creem_subscription_id: "sub_timeline",
          creem_transaction_id: null,
          creem_event_at: new Date(statusAt),
        });
        await deliver(payment("renewal"));
        expect(await stored()).toMatchObject({
          plan: "pro",
          creem_status: status,
        });
      },
    );

    it("never moves a paid row that no Creem subscription links", async () => {
      await rows().update({ user_id: userId }, { plan: "business" });
      await deliver(statusChange("canceled", statusAt, null));
      expect(await stored()).toMatchObject({
        plan: "business",
        creem_status: null,
        creem_subscription_id: null,
      });
    });

    it("the downgrade keeps a free paused link but ends a paid paused row", async () => {
      await deliver(payment("first"));
      await deliver(statusChange("paused", renewAt - 2 * MINUTE, "first"));
      await deliver(fullRefund("first", renewAt - MINUTE, "paused"));
      await service.downgradeCanceledSubscriptions();
      await afterPeriod();
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: "paused",
        creem_subscription_id: "sub_timeline",
      });

      await reset();
      await deliver(payment("renewal"));
      await deliver(statusChange("paused", statusAt));
      await afterPeriod();
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: null,
        creem_subscription_id: null,
      });
    });
  },
);
