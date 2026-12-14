const { test, expect } = require("@playwright/test");

async function openClassicChapter(page, request) {
  const created = await request.post("/api/works", { data: { title: "双窗口灯塔" } });
  expect(created.ok()).toBeTruthy();
  const { work } = await created.json();
  const workPath = `/api/works/${work.id}`;
  const original = work.chapters[0];
  const chapterPath = `${workPath}/chapters/${original.id}`;
  const initialized = await request.patch(chapterPath, { data: {
    baseRevision: original.revision, title: "第一章 灯塔", content: "灯下的旧稿。"
  } });
  expect(initialized.ok()).toBeTruthy();
  const { chapter } = await initialized.json();

  await page.addInitScript((id) => localStorage.setItem("motai-current-work", id), work.id);
  await page.goto("/classic/?view=editor");
  const title = page.getByTestId("chapter-title-input");
  const editor = page.getByTestId("rich-editor").locator(".ql-editor");
  await expect(title).toHaveValue(chapter.title);
  await expect(editor).toContainText(chapter.content);

  async function saveElsewhere(change) {
    const saved = await request.patch(chapterPath, { data: { baseRevision: chapter.revision, ...change } });
    expect(saved.ok()).toBeTruthy();
  }
  async function stored() {
    const response = await request.get(workPath);
    expect(response.ok()).toBeTruthy();
    const { chapters } = (await response.json()).work;
    const [{ title, content }] = chapters;
    return { title, content };
  }
  return { title, editor, chapterPath, saveElsewhere, stored };
}

async function keepClassicDraft(page) {
  const conflict = page.getByTestId("beta-dialog");
  await expect(conflict).toBeVisible();
  await conflict.locator("#keepLocal").click();
  await expect(conflict).toBeHidden();
}

test("classic conflict recovery never sends an untouched stale title on later edits", async ({ page, request }) => {
  const { title, editor, saveElsewhere, stored } = await openClassicChapter(page, request);
  const remoteTitle = "第一章 暴风中的灯塔";
  await saveElsewhere({ title: remoteTitle });

  await editor.fill("本窗口补写的段落。");
  await keepClassicDraft(page);
  await expect.poll(stored).toEqual({ title: remoteTitle, content: "本窗口补写的段落。" });

  const continued = "本窗口接着补写下一段。";
  await editor.fill(continued);
  await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved");
  await expect.poll(stored).toEqual({ title: remoteTitle, content: continued });
  await expect(title).toHaveValue(remoteTitle);
});

test("classic conflict recovery keeps an edited title and leaves newer prose intact", async ({ page, request }) => {
  const { title, editor, saveElsewhere, stored } = await openClassicChapter(page, request);
  const remoteProse = "另一个窗口新保存的正文。";
  const localTitle = "第一章 夜里的灯塔";
  await saveElsewhere({ content: remoteProse });

  await title.fill(localTitle);
  await keepClassicDraft(page);

  await expect.poll(stored).toEqual({ title: localTitle, content: remoteProse });
  await expect(title).toHaveValue(localTitle);
  await expect(editor).toContainText(remoteProse);
});

test("classic autosave keeps title and prose edits entered while a save is in flight", async ({ page, request }) => {
  const { title, editor, chapterPath, stored } = await openClassicChapter(page, request);
  const patches = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  await page.route(`**${chapterPath}`, async (route) => {
    if (route.request().method() === "PATCH") {
      patches.push(route.request().postDataJSON());
      if (patches.length === 1) {
        signalStarted();
        await held;
      }
    }
    await route.continue();
  });

  const nextTitle = "第一章 海面上的光";
  const nextProse = "保存期间补写的新稿。";
  try {
    await editor.fill("先保存这句。");
    await started;
    await title.fill(nextTitle);
    await editor.fill(nextProse);
  } finally {
    release();
  }

  await expect(page.getByTestId("editor-save-state")).toHaveAttribute("data-state", "saved");
  await expect.poll(stored).toEqual({ title: nextTitle, content: nextProse });
  expect(patches[0]).not.toHaveProperty("title");
  expect(patches.at(-1)).toHaveProperty("title", nextTitle);
  await expect(title).toHaveValue(nextTitle);
  await expect(editor).toContainText(nextProse);
});
