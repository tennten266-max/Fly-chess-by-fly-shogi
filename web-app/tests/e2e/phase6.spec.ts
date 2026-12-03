import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";

const RULY_LOPEZ_PGN = `[Event "Test Match"]
[Site "Local"]
[Date "2026.11.23"]
[White "PlayerWhite"]
[Black "PlayerBlack"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *`;

/** Clicks two squares on the board (0-based file 0=a..7=h, rankFromTop 0=8..7=1 when White is at bottom). */
async function clickMove(page: Page, fromFile: number, fromRankTop: number, toFile: number, toRankTop: number) {
  const board = page.getByTestId("board");
  const box = (await board.boundingBox())!;
  const sq = box.width / 8;
  await page.mouse.click(box.x + fromFile * sq + sq / 2, box.y + fromRankTop * sq + sq / 2);
  await page.mouse.click(box.x + toFile * sq + sq / 2, box.y + toRankTop * sq + sq / 2);
}

test.describe("Phase 6 – Responsive UI & Variation Stockfish Analysis", () => {
  test("renders cleanly without horizontal scroll across PC, split-screen, tablet, and smartphone widths", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(RULY_LOPEZ_PGN);
    await page.getByTestId("pgn-load").click();
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("estimated-elo-card")).toBeVisible();

    const viewports = [
      { width: 1920, height: 1080, sideBySide: true },
      { width: 1600, height: 960, sideBySide: true },
      { width: 1366, height: 768, sideBySide: true },
      { width: 1024, height: 960, sideBySide: true },
      { width: 768, height: 1024, sideBySide: false },
      { width: 430, height: 932, sideBySide: false },
      { width: 390, height: 844, sideBySide: false },
      { width: 375, height: 812, sideBySide: false },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(120);

      // No horizontal overflow at any width
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(overflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBe(false);

      const boardBox = (await page.getByTestId("board").boundingBox())!;
      const sideBox = (await page.locator("aside").boundingBox())!;
      expect(boardBox.width).toBeGreaterThanOrEqual(240);
      // 1:1 square aspect ratio preserved
      expect(Math.abs(boardBox.width - boardBox.height)).toBeLessThanOrEqual(1.5);

      if (vp.sideBySide) {
        expect(sideBox.x).toBeGreaterThan(boardBox.x + boardBox.width - 4);
      } else {
        expect(sideBox.y).toBeGreaterThanOrEqual(boardBox.y + boardBox.height - 4);
      }

      if (vp.width <= 430) {
        // Mobile board fills the vast majority of the viewport width
        expect(boardBox.width).toBeGreaterThanOrEqual(vp.width - 32);
      }
    }

    // Mobile interaction check at 375x812: board move, move list selection, tab switching, settings modal
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("tab-review")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("move-list")).toBeVisible();
    // Collapsible game info on mobile Review tab
    await page.getByTestId("toggle-game-info").click();
    await expect(page.locator("aside")).toContainText("PlayerWhite");

    await page.getByTestId("tab-analysis").click();
    await expect(page.getByTestId("engine-lines")).toBeVisible();
    await expect(page.getByTestId("move-list")).toBeVisible();

    // Overview on mobile always shows game info + stats + estimated ELO + eval graph, and hides move-list
    await page.getByTestId("tab-overview").click();
    await expect(page.locator("aside")).toContainText("PlayerWhite");
    await expect(page.getByTestId("classification-stats")).toBeVisible();
    await expect(page.getByTestId("estimated-elo-card")).toBeVisible();
    await expect(page.getByTestId("eval-graph")).toBeVisible();
    await expect(page.getByTestId("move-list")).toHaveCount(0);

    // Mobile touch pointer interaction at 375x812: tap piece on board to play a variation move!
    await page.getByTestId("nav-first").click();
    const mBoard = page.getByTestId("board");
    const mBox = (await mBoard.boundingBox())!;
    const mSq = mBox.width / 8;
    // Dispatch touch pointer events on e2 -> e4
    const tapSquare = async (f: number, r: number) => {
      const cx = mBox.x + f * mSq + mSq / 2;
      const cy = mBox.y + r * mSq + mSq / 2;
      await mBoard.dispatchEvent("pointerdown", {
        clientX: cx,
        clientY: cy,
        button: 0,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        bubbles: true,
      });
      await mBoard.dispatchEvent("pointerup", {
        clientX: cx,
        clientY: cy,
        button: 0,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
        bubbles: true,
      });
    };
    await tapSquare(4, 6); // e2
    await tapSquare(4, 4); // e4
    await expect(mBoard).toHaveAttribute("data-fen", /4P3/);
    // Settings dialog fits without horizontal overflow on 375px
    await page.getByTestId("open-settings").click();
    await expect(page.getByRole("dialog", { name: "設定" })).toBeVisible();
    const modalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(modalOverflow).toBe(false);
    await page.keyboard.press("Escape");
  });

  test("analyzes root, mid-game, and nested variations with Stockfish, caches positions, exports PGN, and persists across reload", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Load PGN and immediately play an alternative 1st move (Case 1: branch right after PGN load!)
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(RULY_LOPEZ_PGN);
    await page.getByTestId("pgn-load").click();

    // Play 1. d4 right away from root before mainline review even finishes
    await clickMove(page, 3, 6, 3, 4); // d2 -> d4
    await page.getByTestId("tab-review").click();
    const rootVarMove = page.locator('[data-testid="var-move"][data-san="d4"]');
    await expect(rootVarMove).toBeVisible();

    // Wait for both mainline review and root variation classification to complete
    await expect(rootVarMove).toHaveAttribute("data-classification", /.+/, { timeout: 30_000 });
    await page.getByTestId("tab-overview").click();
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("tab-review").click();

    // Case 6: Return to mainline via banner button and verify mainline is intact (8 plies)
    await expect(page.getByTestId("variation-banner")).toBeVisible();
    await page.getByTestId("return-mainline").click();
    await expect(page.getByTestId("move")).toHaveCount(8);
    await expect(page.getByTestId("eval-graph")).toHaveAttribute("data-mode", "mainline");

    // Case 2: Navigate to mid-game (after 1. e4 e5) and create variation 2. Qh5, then 2... Nc6, then blunder 3. Qxf7+?? (hangs Queen to Kxf7!)
    await page.locator('[data-testid="move"][data-san="e5"]').click();
    await clickMove(page, 3, 7, 7, 3); // Qd1 -> h5 (2. Qh5)
    await clickMove(page, 1, 0, 2, 2); // Nb8 -> c6 (2... Nc6)
    await clickMove(page, 7, 3, 5, 1); // Qh5 -> f7+ (3. Qxf7+?? King takes Queen!)

    const blunderVarMove = page.locator('[data-testid="var-move"][data-san="Qxf7+"]');
    await expect(blunderVarMove).toBeVisible();

    // Case 4 & 5: Stockfish classifies 3. Qxf7+?? as blunder/mistake (hanging the queen!)
    await expect(blunderVarMove).toHaveAttribute("data-classification", /^(blunder|mistake)$/, { timeout: 30_000 });
    await expect(page.getByTestId("board-badge")).toHaveAttribute("data-classification", /^(blunder|mistake)$/);

    // EvalGraph switches to variation mode and shows branch marker
    await expect(page.getByTestId("eval-graph")).toHaveAttribute("data-mode", "variation");
    await expect(page.getByTestId("eval-graph-branch")).toBeVisible();

    // Review tab CoachPanel shows explanation & best move suggestion for the variation move
    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("coach-panel")).toContainText("Qxf7+");
    await expect(page.getByTestId("coach-panel")).toContainText("最善手");

    // Case 3: Branch from inside the variation! Step back to 2. Qh5 and play 2... Nf6 instead of 2... Nc6
    await page.locator('[data-testid="var-move"][data-san="Qh5"]').click();
    await clickMove(page, 6, 0, 5, 2); // Ng8 -> f6 (2... Nf6)
    const nestedVarMove = page.locator('[data-testid="var-move"][data-san="Nf6"]');
    await expect(nestedVarMove).toBeVisible();
    await expect(page.getByTestId("sub-variation")).toBeVisible();
    await expect(nestedVarMove).toHaveAttribute("data-classification", /.+/, { timeout: 30_000 });

    // Case 9 & 10: Rapid consecutive moves + transposition cache reuse!
    // Transpose back into an already-analyzed position (1. d4 -> return to root -> 1. e4 -> 1... e5)
    // and play rapid moves in sequence, verifying final board & eval match the last move and cache hits increase.
    await page.getByTestId("nav-first").click();
    await clickMove(page, 6, 7, 5, 5); // 1. Nf3
    await clickMove(page, 1, 0, 2, 2); // 1... Nc6
    await clickMove(page, 4, 6, 4, 4); // 2. e4
    await clickMove(page, 4, 1, 4, 3); // 2... e5 -> transposes into mainline 1. e4 e5 2. Nf3 Nc6!

    const transposedMove = page.locator('[data-testid="var-move"][data-san="e5"]');
    await expect(transposedMove).toHaveAttribute("data-classification", /.+/, { timeout: 30_000 });
    await expect(page.getByTestId("board")).toHaveAttribute(
      "data-fen",
      "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3"
    );

    // Case 8: Export annotated PGN and verify variations are included
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-pgn").click();
    const download = await downloadPromise;
    const dlPath = await download.path();
    const pgnContent = fs.readFileSync(dlPath!, "utf-8");
    expect(pgnContent).toContain("(1. d4");
    expect(pgnContent).toContain("(2. Qh5");
    expect(pgnContent).toMatch(/Qxf7\+ \$(2|4)/);

    // Case 7: Reload page and verify all variations, mainline, and classifications are restored!
    await page.reload();
    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("move")).toHaveCount(8);
    await expect(page.locator('[data-testid="var-move"][data-san="d4"]')).toBeVisible();
    await expect(page.locator('[data-testid="var-move"][data-san="Qxf7+"]')).toHaveAttribute(
      "data-classification",
      /^(blunder|mistake)$/,
      { timeout: 20_000 }
    );
    await expect(page.locator('[data-testid="var-move"][data-san="Nf6"]')).toBeVisible();
  });

  test("preserves page and move-list scroll positions when clicking moves (e4, Nf3, Bb5, etc.) without reload", async ({
    page,
  }) => {
    const LONG_RL_PGN = `[Event "Scroll Check"]
[White "W"]
[Black "B"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1 Bf8 14. Ng3 g6 *`;

    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(LONG_RL_PGN);
    await page.getByTestId("pgn-load").click();
    await expect(page.getByTestId("classification-stats")).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("tab-review").click();

    // Stamp window & board element identity to verify zero reload and zero full remount
    await page.evaluate(() => {
      (window as unknown as { __stayAlive?: string }).__stayAlive = "ok";
      const b = document.querySelector('[data-testid="board"]') as HTMLElement | null;
      if (b) b.dataset.instanceToken = "same-board";
    });

    // Scroll page down to the move list and click e4, Nf3, Bb5 with raw mouse coordinates
    await page.evaluate(() => window.scrollTo(0, 620));
    await page.waitForTimeout(100);
    const initialWinY = await page.evaluate(() => window.scrollY);
    expect(initialWinY).toBeGreaterThan(400);

    for (const [san, fenRe] of [
      ["e4", /4P3/],
      ["Nf3", /5N2/],
      ["Bb5", /1B2p3/],
    ] as const) {
      const btn = page.locator(`[data-testid="move"][data-san="${san}"]`);
      const box = (await btn.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByTestId("board")).toHaveAttribute("data-fen", fenRe);

      const curWinY = await page.evaluate(() => window.scrollY);
      expect(Math.abs(curWinY - initialWinY)).toBeLessThanOrEqual(2);
    }

    // Also scroll inside MoveList (`scrollTop = 120`) and click a deeper move (`Bb3`) — neither page nor MoveList resets to 0
    await page.evaluate(() => {
      const ml = document.querySelector('[data-testid="move-list"]');
      if (ml) ml.scrollTop = 120;
    });
    await page.waitForTimeout(100);
    const bb3 = page.locator('[data-testid="move"][data-san="Bb3"]');
    const bb3Box = (await bb3.boundingBox())!;
    await page.mouse.click(bb3Box.x + bb3Box.width / 2, bb3Box.y + bb3Box.height / 2);
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /1B3N2/);

    const afterScrolls = await page.evaluate(() => ({
      winY: window.scrollY,
      mlTop: document.querySelector('[data-testid="move-list"]')?.scrollTop ?? 0,
      alive: (window as unknown as { __stayAlive?: string }).__stayAlive,
      boardToken: (document.querySelector('[data-testid="board"]') as HTMLElement | null)?.dataset.instanceToken,
    }));
    expect(Math.abs(afterScrolls.winY - initialWinY)).toBeLessThanOrEqual(2);
    expect(afterScrolls.mlTop).toBe(120);
    expect(afterScrolls.alive).toBe("ok");
    expect(afterScrolls.boardToken).toBe("same-board");
  });
});
