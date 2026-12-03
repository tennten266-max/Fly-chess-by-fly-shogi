import { expect, test } from "@playwright/test";
import { SAMPLE_PGN } from "../../src/lib/chess/sample";
import { SAMPLE_PGN_2 } from "../../src/lib/chess/sample2";

test.describe("Phase 5 – Overview tab, move colours, eval graph, speed", () => {
  test("reviews an 86-ply game quickly and shows the Overview", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(SAMPLE_PGN_2);
    const t0 = Date.now();
    await page.getByTestId("pgn-load").click();

    // Overview is the default tab and appears once the review is complete
    await expect(page.getByTestId("tab-overview")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 90_000 });
    const ms = Date.now() - t0;
    console.log(`full review of 86 plies: ${(ms / 1000).toFixed(1)}s`);
    expect(ms).toBeLessThan(60_000);

    // accuracy for both players and all 10 classification rows in the requested order
    await expect(page.getByTestId("white-accuracy")).toHaveText(/\d+\.\d/);
    await expect(page.getByTestId("black-accuracy")).toHaveText(/\d+\.\d/);
    const rows = page.locator('[data-testid^="breakdown-row-"]');
    await expect(rows).toHaveCount(10);
    const order = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("breakdown-row-", "")));
    expect(order).toEqual(["brilliant", "great", "book", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder"]);
    await expect(page.getByTestId("breakdown-row-brilliant")).toContainText("絶妙手");
    await expect(page.getByTestId("breakdown-row-blunder")).toContainText("大悪手");

    // Overview shows the 4 requested sections (game info, classification stats, estimated ELO, eval graph) and NO move list
    await expect(page.getByTestId("estimated-elo-card")).toBeVisible();
    await expect(page.getByTestId("white-estimated-elo")).toHaveText(/^\d{3,4}$/);
    await expect(page.getByTestId("black-estimated-elo")).toHaveText(/^\d{3,4}$/);
    await expect(page.getByTestId("eval-graph")).toBeVisible();
    await expect(page.getByTestId("move-list")).toHaveCount(0);

    // Switching to Review tab displays the full move list with classification icons + eval graph below it
    await page.getByTestId("tab-review").click();
    const moves = page.getByTestId("move");
    await expect(moves).toHaveCount(86);
    await expect(page.locator('[data-testid="move"] .classification-icon')).toHaveCount(86);
    // opening moves are book
    await expect(moves.first()).toHaveAttribute("data-classification", "book");

    // eval graph sits directly below the move list on Review tab
    const listBox = await page.getByTestId("move-list").boundingBox();
    const graphBox = await page.getByTestId("eval-graph").boundingBox();
    expect(listBox && graphBox).toBeTruthy();
    expect(graphBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height - 1);

    // clicking the graph seeks
    await page.getByTestId("eval-graph").locator("svg").click({ position: { x: 5, y: 20 } });
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /^rnbqkbnr\/pppppppp/);
  });

  test("tints notable moves, uses green/blue arrows and slower speeds", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(SAMPLE_PGN);
    await page.getByTestId("pgn-load").click();
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("estimated-elo-card")).toBeVisible();

    // Switch to Review tab to inspect move list & coach panel
    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("review-summary")).toBeVisible();

    // tinted moves (brilliant / great / inaccuracy / mistake / miss / blunder) carry their colour
    const tinted = page.locator('[data-testid="move"][data-classification="brilliant"], [data-testid="move"][data-classification="blunder"], [data-testid="move"][data-classification="mistake"], [data-testid="move"][data-classification="inaccuracy"], [data-testid="move"][data-classification="great"], [data-testid="move"][data-classification="miss"]');
    if ((await tinted.count()) > 0) {
      const color = await tinted.first().evaluate((el) => getComputedStyle(el).color);
      expect(color).not.toBe("rgb(195, 194, 193)");
    }

    // recommended-move arrows: only the best move (and exactly-equivalent best moves) are drawn, all green
    await page.locator('[data-testid="move"][data-san="Bxb5+"]').click();
    const arrows = page.locator("[data-testid=arrows] g[data-arrow]");
    await expect(arrows.first()).toBeVisible({ timeout: 20_000 });
    const colors = await arrows.evaluateAll((els) => els.map((e) => e.getAttribute("data-color")));
    expect(colors.length).toBeGreaterThanOrEqual(1);
    for (const c of colors) expect(c).toBe("rgb(129, 182, 76)");
    await expect(page.locator("[data-testid=arrows] text")).toHaveCount(0);

    // The Analysis tab lists the same best move(s); other internal MultiPV lines are collapsed
    await page.getByTestId("tab-analysis").click();
    const bestRows = page.locator('[data-testid="engine-line"][data-best]');
    await expect(bestRows.first()).toBeVisible({ timeout: 20_000 });
    expect(await bestRows.count()).toBe(colors.length);
    await expect(page.locator('[data-testid="engine-line"]:not([data-best])')).toHaveCount(0);
    const toggle = page.getByTestId("engine-lines-toggle");
    if ((await toggle.count()) > 0) {
      await toggle.click();
      expect(await page.getByTestId("engine-line").count()).toBeGreaterThan(colors.length);
    }
    await page.getByTestId("tab-review").click();

    // board shows a classification badge on the destination square
    await expect(page.getByTestId("board-badge")).toBeVisible();

    // speed options are half as fast as before
    const values = await page.getByTestId("speed-select").locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    expect(values).toEqual(["5000", "2400", "1400", "700"]);
    await expect(page.getByTestId("speed-select")).toHaveValue("2400");
  });

  test("never leaves a stuck orange preview arrow (e.g. from f8 bishop) across moves or tab switches", async ({ page }) => {
    test.setTimeout(90_000);
    const REPORTED_PGN = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.11.30"]
[White "PlayerW"]
[Black "PlayerB"]
[Result "1-0"]
[TimeControl "600"]
[WhiteElo "572"]
[BlackElo "550"]
[ECO "C41"]

1. e4 d6 2. Nf3 e5 3. d4 f6 4. Nc3 Bg4 5. h3 Bh5 6. g4 Bg6 7. Be3 b6 8. dxe5 fxe5 9. Qd3 Nc6 10. O-O-O Nb4 11. Qb5+ c6 12. Qxb4 c5 13. Qb5+ Ke7 14. Bg5+ Nf6 15. Nd5+ Kf7 16. Bc4 Bxe4 17. Nxe5+ dxe5 18. Nxf6+ Bd5 19. Bxd5+ Ke7 20. Nxh7+ Kd6 21. Qc6# 1-0`;

    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(REPORTED_PGN);
    await page.getByTestId("pgn-load").click();
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 60_000 });

    // 1) Hover an engine line in Analysis tab, then switch tabs without moving mouse out
    await page.getByTestId("tab-analysis").click();
    await page.locator('[data-testid="move"][data-san="b6"]').click();
    const firstLine = page.getByTestId("engine-line").first();
    await expect(firstLine).toBeVisible({ timeout: 20_000 });
    await firstLine.hover();
    await page.getByTestId("tab-review").click();

    // 2) Click CoachPanel best-move suggestion on 12... c5 (where Black's f8 bishop had Be7!), then advance moves to 21. Qc6#
    await page.locator('[data-testid="move"][data-san="c5"]').click();
    const suggestion = page.getByTestId("coach-panel").locator("span[title*='矢印']");
    if ((await suggestion.count()) > 0) {
      await suggestion.click();
    }

    // Step forward and jump to checkmate (21. Qc6#): zero orange arrowsanywhere, and zero arrows at checkmate!
    await page.getByTestId("nav-next").click();
    const midColors = await page.locator("[data-testid=arrows] g[data-arrow]").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-color") ?? "")
    );
    for (const c of midColors) {
      expect(c).not.toContain("255,170,0");
      expect(c).not.toContain("255, 170, 0");
    }

    await page.getByTestId("nav-last").click();
    await expect(page.locator("[data-testid=arrows] g[data-arrow]")).toHaveCount(0);
  });
});
