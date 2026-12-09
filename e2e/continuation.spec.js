const { test, expect } = require("@playwright/test");

const passage = "The ferry waited.";

async function startTwoChapters(page, request) {
  const response = await request.post("/api/works", {
    data: { title: "Two crossings", focus: "write", language: "en" }
  });
  expect(response.ok()).toBeTruthy();
  const { work } = await response.json();
  await page.goto(`/app/works/${work.id}/write`);
  const editor = page.getByTestId("manuscript-editor");
  await editor.fill(passage);
  await page.getByTestId("chapter-add").click();
  await expect(page.getByTestId("chapter-item").nth(1)).toHaveAttribute("data-active", "true");
  await editor.fill(passage);
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  return work.id;
}

test("the library continues the chapter named on its card", async ({ page, request }) => {
  const workId = await startTwoChapters(page, request);
  const chapterId = await page.getByTestId("chapter-item").nth(1).getAttribute("data-chapter-id");
  await page.getByTestId("brand-wordmark").click();
  const link = page.locator(`[data-work-id="${workId}"]`).getByTestId("work-continue");
  await expect(link).toContainText("2");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`chapter=${chapterId}$`));
  await expect(page.getByTestId("chapter-item").nth(1)).toHaveAttribute("data-active", "true");
});

for (const timing of ["before", "after"]) {
  test(`rewrites that finish ${timing} switching chapters stay with the original passage`, async ({ page, request }) => {
    await startTwoChapters(page, request);
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route("**/variants", async (route) => {
      await pending;
      await route.fulfill({ json: { variants: [{ key: "leaner", label: "Leaner", text: "A ferry." }] } });
    });
    const requested = page.waitForRequest("**/variants");
    const received = page.waitForResponse("**/variants");
    await page.getByTestId("tab-assist").click();
    const editor = page.getByTestId("manuscript-editor");
    await editor.click();
    await editor.press("Home");
    await editor.press("Shift+End");
    await page.getByTestId("ways-ask").click();
    await requested;
    if (timing === "before") {
      release();
      await expect(page.getByTestId("way-use")).toBeVisible();
    }
    await page.getByTestId("chapter-open").first().click();
    await expect(page.getByTestId("chapter-item").first()).toHaveAttribute("data-active", "true");
    release();
    await received;
    await expect(page.getByTestId("ways-ask")).toBeEnabled();
    await expect(page.getByTestId("way-use")).toHaveCount(0);
    await expect(editor).toHaveText(passage);
  });
}
