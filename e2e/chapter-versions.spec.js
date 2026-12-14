const { test, expect } = require("@playwright/test");

async function newStory(request) {
  const response = await request.post("/api/works", {
    data: { title: "Night ferry", focus: "write", language: "en" }
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).work;
}

async function storedChapters(request, workId) {
  const response = await request.get(`/api/works/${workId}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).work.chapters;
}

function chapterPatch(page, workId, chapterId) {
  return page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname === `/api/works/${workId}/chapters/${chapterId}`);
}

test("an older writing window cannot overwrite a chapter title saved in another window", async ({ page, context, request }) => {
  const work = await newStory(request);
  const [chapter] = work.chapters;
  const olderWindow = await context.newPage();
  const path = `/app/works/${work.id}/write?chapter=${chapter.id}`;

  await olderWindow.goto(path);
  await expect(olderWindow.getByTestId("chapter-title")).toHaveValue(chapter.title);
  await page.goto(path);
  await expect(page.getByTestId("chapter-title")).toHaveValue(chapter.title);

  const newTitle = "The crossing";
  const newProse = "The last ferry waited past midnight.";
  const rename = chapterPatch(page, work.id, chapter.id);
  await page.getByTestId("chapter-title").fill(newTitle);
  expect((await rename).ok()).toBeTruthy();
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  expect((await storedChapters(request, work.id))[0].title).toBe(newTitle);

  const save = chapterPatch(olderWindow, work.id, chapter.id);
  const editor = olderWindow.getByTestId("manuscript-editor");
  await editor.fill(newProse);
  const response = await save;
  const [stored] = await storedChapters(request, work.id);
  expect(stored.title).toBe(newTitle);
  if (response.status() === 409) {
    await expect(olderWindow.getByTestId("save-problem")).toHaveAttribute("data-kind", "conflict");
    await expect(editor).toHaveText(newProse);
    const retry = chapterPatch(olderWindow, work.id, chapter.id);
    await olderWindow.getByTestId("conflict-keep-mine").click();
    expect((await retry).ok()).toBeTruthy();
  } else {
    expect(response.ok()).toBeTruthy();
  }
  await expect(olderWindow.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  await olderWindow.reload();
  await expect(olderWindow.getByTestId("chapter-title")).toHaveValue(newTitle);
  await expect(editor).toHaveText(newProse);
});

test("the first reorder succeeds after renaming a chapter on the Plot board", async ({ page, request }) => {
  const work = await newStory(request);
  const added = await request.post(`/api/works/${work.id}/chapters`, { data: { title: "The archive" } });
  expect(added.ok()).toBeTruthy();
  const [first, second] = await storedChapters(request, work.id);

  await page.goto(`/app/works/${work.id}/plot`);
  const card = page.getByTestId("board-card").filter({ has: page.getByText(first.title, { exact: true }) });
  await card.getByTestId("board-card-open").click();
  const newTitle = "The crossing";
  await page.getByTestId("card-title").fill(newTitle);
  await page.getByTestId("card-save").click();
  await expect(page.getByTestId("card-dialog")).toBeHidden();

  const renamedCard = page.getByTestId("board-card").filter({ hasText: newTitle });
  await expect(renamedCard).toBeVisible();
  const reorder = page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname === `/api/works/${work.id}/plan`);
  await renamedCard.getByTestId("card-later").click();
  expect((await reorder).status()).toBe(200);
  const saved = await storedChapters(request, work.id);
  expect(saved.map(chapter => chapter.id)).toEqual([second.id, first.id]);
  expect(saved[1].title).toBe(newTitle);
});
