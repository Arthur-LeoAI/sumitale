// Exercise the debounced editor through the same links and AI actions a writer uses.
const { test, expect } = require("@playwright/test");

async function openManuscript(page, request) {
  const response = await request.post("/api/works", {
    data: { title: "Night ferry", focus: "write", language: "en" }
  });
  expect(response.ok()).toBeTruthy();
  const { work } = await response.json();
  await page.goto(`/app/works/${work.id}/write`);
  await expect(page.getByTestId("manuscript-editor")).toBeVisible();
  return work.id;
}

async function savedChapter(request, workId) {
  const response = await request.get(`/api/works/${workId}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).work.chapters[0];
}

async function prepareSuggestion(page) {
  await page.getByTestId("write-generate").click();
  await expect(page.getByTestId("assist-accept")).toBeEnabled({ timeout: 15000 });
}

test("leaving Write immediately saves the pending title and prose", async ({ page, request }) => {
  const id = await openManuscript(page, request);
  await page.getByTestId("chapter-title").fill("Crossing");
  await page.getByTestId("manuscript-editor").fill("The last ferry waited.");
  await page.getByTestId("nav-plot").click();
  await expect(page).toHaveURL(/\/plot(?:\?|$)/);
  const chapter = await savedChapter(request, id);
  expect(chapter.title).toBe("Crossing");
  expect(chapter.content.trim()).toBe("The last ferry waited.");
});

test("a failed save keeps the writer on the page with a recoverable draft", async ({ page, request }) => {
  const id = await openManuscript(page, request);
  const patchUrl = `**/api/works/${id}/chapters/*`;
  await page.route(patchUrl, route => route.request().method() === "PATCH"
    ? route.fulfill({ status: 503, json: { error: "Save unavailable" } })
    : route.continue());
  const editor = page.getByTestId("manuscript-editor");
  await editor.fill("Keep the ending.");
  await page.getByTestId("nav-plot").click();
  await expect(page.getByTestId("save-problem")).toBeVisible();
  await expect(page).toHaveURL(/\/write(?:\?|$)/);
  await expect(editor).toHaveText("Keep the ending.");
  expect((await savedChapter(request, id)).content).toBe("");

  await page.unroute(patchUrl);
  await page.getByTestId("save-retry").click();
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  await page.getByTestId("nav-plot").click();
  await expect(page).toHaveURL(/\/plot(?:\?|$)/);
  expect((await savedChapter(request, id)).content.trim()).toBe("Keep the ending.");
});

test("accepting an older suggestion preserves edits made before acceptance", async ({ page, request }) => {
  const id = await openManuscript(page, request);
  await prepareSuggestion(page);
  const editor = page.getByTestId("manuscript-editor");
  await editor.fill("The author chose a different ending.");
  await page.getByTestId("assist-accept").click();
  await expect(page.getByTestId("assist-error")).toBeVisible();
  await expect(editor).toHaveText("The author chose a different ending.");
  expect((await savedChapter(request, id)).content.trim()).toBe("The author chose a different ending.");
});

test("the manuscript is protected from typing during an outstanding merge", async ({ page, request }) => {
  const id = await openManuscript(page, request);
  await prepareSuggestion(page);
  const mergeUrl = "**/generations/*/merge";
  let releaseMerge;
  const gate = new Promise(resolve => { releaseMerge = resolve; });
  await page.route(mergeUrl, async route => {
    await gate;
    await route.continue();
  });
  const mergeStarted = page.waitForRequest(mergeUrl);
  const editor = page.getByTestId("manuscript-editor");
  try {
    await page.getByTestId("assist-accept").click();
    await mergeStarted;
    await expect(editor).toHaveAttribute("contenteditable", "false");
    await expect(page.getByTestId("chapter-title")).not.toBeEditable();
    await editor.click();
    await page.keyboard.type("Discarded keystrokes");
    await expect(editor).not.toContainText("Discarded keystrokes");
  } finally {
    releaseMerge();
  }
  await expect(page.getByTestId("assist-notice")).toBeVisible();
  await expect(editor).toBeEditable();
  await expect(page.getByTestId("chapter-title")).toBeEditable();
  const chapter = await savedChapter(request, id);
  expect(chapter.content.trim().length).toBeGreaterThan(0);
  expect(chapter.content).not.toContain("Discarded keystrokes");
});
