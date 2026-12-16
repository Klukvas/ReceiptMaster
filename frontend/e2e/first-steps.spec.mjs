import {
  BASE_URL,
  createState,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { makeOrder } from "./support/fixtures.mjs";
import { Results } from "./support/runner.mjs";

export async function run() {
  const results = new Results("first steps");
  await withPage({ viewport: { width: 1280, height: 900 } }, async (page) => {
    let count = 0;
    const state = createState();
    state.handlers.push(async (route, { path, search }, json) => {
      if (path === "/settings/company-info")
        await json(route, { data: { companyName: count >= 1 ? "Shop" : "" } });
      else if (path === "/receipts") {
        const params = new URLSearchParams(search);
        const total = Number(
          params.get("limit") === "1" &&
            ((params.get("status") === "generated" && count >= 3) ||
              (params.get("shared") === "true" && count === 4)),
        );
        await json(route, { data: [], total });
      } else return false;
      return true;
    });
    await installApiMocks(page, state);
    for (count = 0; count <= 4; count++) {
      if (count === 2)
        state.orders.push(makeOrder({ id: "1", recipientName: "Example" }));
      await page.goto(BASE_URL + "/dashboard");
      const checklist = page.getByTestId("first-steps");
      if (count < 4) {
        await checklist.waitFor();
        results.check(
          count + " completed steps",
          (await checklist
            .getByRole("link", { name: /^Completed/ })
            .count()) === count,
        );
      } else {
        await page.waitForLoadState("networkidle");
        results.check(
          "veteran checklist is hidden",
          !(await checklist.count()),
        );
      }
    }
    count = 0;
    await page.reload();
    await page.getByRole("button", { name: "Dismiss checklist" }).click();
    await page.reload();
    await page.waitForLoadState("networkidle");
    results.check(
      "dismissal survives reload",
      !(await page.getByTestId("first-steps").count()),
    );
  });
  return results;
}
