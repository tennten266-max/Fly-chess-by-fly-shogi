import { expect, test } from "@playwright/test";
import { SAMPLE_PGN } from "../../src/lib/chess/sample";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

test.describe("Phase 1 – board & PGN", () => {
  test("loads a multi-game PGN and navigates moves", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", START_FEN);

    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill(SAMPLE_PGN);
    await page.getByTestId("pgn-load").click();

    await expect(page.getByTestId("game-select")).toBeVisible();
    await page.getByTestId("tab-review").click();
    await expect(page.getByTestId("move")).toHaveCount(33);
    await expect(page.getByTestId("player-w")).toContainText("Paul Morphy");

    await page.getByTestId("nav-next").click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /4P3/);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");

    await page.getByTestId("nav-last").click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /^1n1Rkb1r/);
    await page.getByTestId("nav-first").click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", START_FEN);

    // Jump to an arbitrary move from the move list
    await page.locator('[data-testid="move"][data-san="O-O-O"]').click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-fen", /2KR3R/);

    // Switch to the second game
    await page.getByTestId("game-select").selectOption("1");
    await expect(page.getByTestId("player-w")).toContainText("Adolf Anderssen");
  });

  test("shows errors for invalid PGN", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("open-import").click();
    await page.getByTestId("pgn-input").fill('[Event "x"]\n\n1. e4 e5 2. Qxz9 *');
    await page.getByTestId("pgn-load").click();
    await expect(page.getByTestId("import-errors")).toBeVisible();
  });

  test("moves pieces by click and by drag, flips board", async ({ page }) => {
    await page.goto("/");
    const board = page.getByTestId("board");
    const box = (await board.boundingBox())!;
    const sq = box.width / 8;
    const center = (file: number, rankFromTop: number) => ({
      x: box.x + file * sq + sq / 2,
      y: box.y + rankFromTop * sq + sq / 2,
    });

    // click-click: e2 -> e4
    let p = center(4, 6);
    await page.mouse.click(p.x, p.y);
    p = center(4, 4);
    await page.mouse.click(p.x, p.y);
    await expect(board).toHaveAttribute("data-fen", /4P3/);

    // drag: e7 -> e5
    const from = center(4, 1);
    const to = center(4, 3);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 20, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(board).toHaveAttribute("data-fen", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");

    // illegal move is rejected
    const a = center(4, 7); // e1 king
    const b = center(4, 5); // e3 (illegal for king? e2 empty so Ke2 legal; e3 illegal)
    await page.mouse.click(a.x, a.y);
    await page.mouse.click(b.x, b.y);
    await expect(board).toHaveAttribute("data-fen", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");

    await page.getByTestId("flip").click();
    await expect(board).toHaveAttribute("data-orientation", "black");
  });
});
