import { expect, test } from "@playwright/test";
import { SAMPLE_PGN } from "../../src/lib/chess/sample";

test.describe("Phase 2 – Stockfish analysis & eval bar", () => {
  test("renders eval bar and shows engine controls", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("eval-bar")).toBeVisible();
    await expect(page.getByTestId("eval-score")).toBeVisible();

    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(SAMPLE_PGN);
    await page.getByTestId("pgn-load").click();

    await page.getByTestId("tab-analysis").click();
    await expect(page.getByTestId("engine-lines")).toBeVisible();

    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("review-progress")).toBeVisible();
  });

  test("can toggle live engine analysis", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("tab-analysis").click();
    const engineSwitch = page.getByTestId("engine-toggle-switch");
    await expect(engineSwitch).toBeVisible();
    await engineSwitch.click();
    await expect(page.getByTestId("engine-lines")).toBeVisible();
  });
});
