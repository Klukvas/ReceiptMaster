import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { OpsAlertsService } from "../../common/ops-alerts/ops-alerts.service";
import { resolveLostDispute } from "./creem-adjustments";
import { disputeId } from "./creem.webhook";

export async function runDisputeLost(
  args: string[],
  source: DataSource,
  alerts?: OpsAlertsService,
) {
  if (args.length !== 1 || !disputeId.safeParse(args[0]).success) {
    throw new Error(
      "Usage: node dist/modules/creem/creem-dispute-lost.cli.js <disp_id>",
    );
  }
  return resolveLostDispute(source.manager, args[0], alerts);
}

async function main() {
  const { default: source } = await import("../../config/ormconfig");
  await source.initialize();
  try {
    const changed = await runDisputeLost(
      process.argv.slice(2),
      source,
      new OpsAlertsService(new ConfigService()),
    );
    console.log(
      changed
        ? "Dispute marked lost. Check billing in Creem."
        : "Dispute already marked lost.",
    );
  } finally {
    await source.destroy();
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error(
      "Cannot mark dispute lost. Check the database and the recorded disp_id.",
    );
    process.exitCode = 1;
  });
}
