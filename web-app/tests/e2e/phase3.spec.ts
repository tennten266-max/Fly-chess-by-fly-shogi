import { expect, test } from "@playwright/test";
import { SAMPLE_PGN } from "../../src/lib/chess/sample";

test.describe("Phase 3 – Game Review, Classifications & Tabs", () => {
  test("loads game, displays review tabs, and navigates classified moves", async ({ page }) => {
    await page.goto("/");

    // Load sample PGN
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(SAMPLE_PGN);
    await page.getByTestId("pgn-load").click();

    // Verify tabs
    const tabReview = page.getByTestId("tab-review");
    const tabAnalysis = page.getByTestId("tab-analysis");
    await expect(tabReview).toBeVisible();
    await expect(tabAnalysis).toBeVisible();

    // Switch to Analysis tab and verify engine lines
    await tabAnalysis.click();
    await expect(page.getByTestId("engine-lines")).toBeVisible();

    // Switch back to Review tab
    await tabReview.click();
    await expect(page.getByTestId("review-progress")).toBeVisible();

    // Navigate moves in the move list
    const moves = page.getByTestId("move");
    await expect(moves).toHaveCount(33);

    // Jump to move 17. Rd8#
    const lastMove = page.locator('[data-testid="move"][data-san="R d8#"], [data-testid="move"][data-san="Rd8#"]').first();
    await lastMove.click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /1n1Rkb1r/);
  });
});
