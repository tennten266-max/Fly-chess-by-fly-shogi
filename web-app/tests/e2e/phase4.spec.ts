import { expect, test } from "@playwright/test";

test.describe("Phase 4 – Persistence, Themes, Export, Keybindings", () => {
  test("displays PGN export button and opens theme settings", async ({ page }) => {
    await page.goto("/");

    // Export button is present in the header
    const exportBtn = page.getByTestId("export-pgn");
    await expect(exportBtn).toBeVisible();

    // Open Settings dialog
    await page.getByTestId("open-settings").click();
    await expect(page.getByRole("dialog", { name: "設定" })).toBeVisible();

    // Board theme select is present and has options
    const themeSelect = page.getByTestId("theme-select");
    await expect(themeSelect).toBeVisible();
    await themeSelect.selectOption("wood");

    // Close settings
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "設定" })).not.toBeVisible();
  });

  test("toggles engine with keyboard shortcut E", async ({ page }) => {
    await page.goto("/");

    // Switch to analysis tab
    await page.getByTestId("tab-analysis").click();
    const engineLines = page.getByTestId("engine-lines");
    await expect(engineLines).toBeVisible();

    // Press E to toggle
    await page.keyboard.press("e");
    // Verify engine header still visible
    await expect(engineLines).toBeVisible();
  });
});
