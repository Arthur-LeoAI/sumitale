const { test, expect } = require("@playwright/test");

test("scene generation follows saved story material and uses the same facts in both editors", async ({ page, context, request }) => {
  const checked = async (promise) => {
    const response = await promise;
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await checked(request.patch("/api/me/preferences", { data: { uiLocale: "en" } }));
  const { work: created } = await checked(request.post("/api/works", { data: {
    title: "The lamps of Grey Harbour", language: "en", focus: "shape", premise: "A lantern keeper has one night to locate a missing ship."
  } }));
  const workPath = `/api/works/${created.id}`;
  const chapterId = created.chapters[0].id;
  const chapterPath = `${workPath}/chapters/${chapterId}`;
  const stored = async () => (await checked(request.get(workPath))).work;

  await page.goto(`/app/works/${created.id}/ideate`);
  await page.getByTestId("draft-outline").click();
  const draft = page.getByTestId("draft-card").first();
  await draft.getByTestId("draft-keep").click();
  await expect(draft).toHaveAttribute("data-status", "applied");
  const outline = (await stored()).storyBible.outline;
  expect(outline.trim()).not.toBe("");

  const card = async data => (await checked(request.post(`${workPath}/canon/entities`, { data }))).item;
  const mira = await card({ type: "character", name: "Mira", summary: "Keeps the lamps" });
  const kael = await card({ type: "character", name: "Kael", summary: "Watches the tide" });
  const rule = await card({ type: "rule", name: "Lanterns", summary: "A lit lantern casts no shadow." });
  const fact = async (predicate, extra) => {
    const work = await stored();
    const { work: next } = await checked(request.post(`${workPath}/facts`, { data: {
      baseRevision: work.structureRevision, canonRevision: work.canonRevision, fact: { predicate, value: predicate, ...extra }
    } }));
    return next.canon.facts.find(item => item.predicate === predicate).id;
  };
  const ownBelief = await fact("Kael believes the ship is nearby", { scope: "belief", knowerId: kael.id, storyFrom: 1 });
  const otherBelief = await fact("Mira suspects another harbour", { scope: "belief", knowerId: mira.id, storyFrom: 1 });
  const laterInTime = await fact("The bell is lost the next day", { storyFrom: 10 });
  const laterInBook = await fact("The missing ship is revealed later", { readerOrder: 1 });

  const first = "Mira trimmed the wick. ";
  const text = `${first}Kael considered the dark water.`;
  const { work: saved, chapter } = await checked(request.patch(chapterPath, { data: { baseRevision: created.chapters[0].revision, content: text } }));
  const earlier = { id: "scene_lamps", title: "The lamps", start: 0, end: first.length, povId: mira.id, storyTime: 2 };
  const target = { id: "scene_water", title: "The dark water", start: first.length, end: text.length };
  await checked(request.patch(`${chapterPath}/scenes`, { data: {
    baseRevision: chapter.revision, structureRevision: saved.structureRevision, scenes: [earlier, target]
  } }));

  await page.goto(`/app/works/${created.id}/write?chapter=${chapterId}`);
  await page.getByTestId("tab-scenes").click();
  const sceneRow = page.getByTestId("scene-row").filter({ hasText: target.title });
  await sceneRow.getByTestId("scene-edit").click();
  await page.getByTestId("scene-pov").selectOption(kael.id);
  await page.getByTestId("scene-story-time").fill("3");
  await page.getByTestId("scene-save").click();
  await expect(sceneRow).toBeVisible();
  await expect.poll(async () => (await stored()).chapters[0].scenes.find(scene => scene.id === target.id)).toMatchObject({ povId: kael.id, storyTime: 3 });

  await page.getByTestId("tab-brief").click();
  await expect(page.getByTestId("brief-rules")).toContainText(rule.name);
  await expect(page.getByTestId("brief-people")).toContainText(kael.name);
  await page.getByTestId("tab-assist").click();
  const account = "Kael sets down his lantern. He listens to the water.";
  await page.getByTestId("assist-instruction").fill(account);

  const manuscript = page.getByTestId("manuscript-editor");
  await manuscript.click();
  await manuscript.press("Control+Home");
  await manuscript.press("Shift+End");
  const dialogue = page.waitForEvent("dialog");
  const rejected = page.getByTestId("assist-generate").click();
  const confirmation = await dialogue;
  expect(confirmation.message()).toContain("does not belong to one scene");
  await confirmation.dismiss();
  await rejected;
  await expect(page.getByTestId("assist-error")).toBeVisible();
  expect((await stored()).generationRecords).toHaveLength(0);

  await manuscript.click();
  await manuscript.press("Control+End");
  await page.getByTestId("assist-generate").click();
  await expect(page.getByTestId("assist-result")).toBeVisible();
  const [modern] = (await stored()).generationRecords;
  expect(modern.sceneId).toBe(target.id);
  expect(modern.context.canonFactIds).toEqual(expect.arrayContaining([`derived:entity:${rule.id}`, ownBelief]));
  for (const id of [otherBelief, laterInTime, laterInBook]) expect(modern.context.canonFactIds).not.toContain(id);

  const classic = await context.newPage();
  await classic.addInitScript(id => localStorage.setItem("motai-current-work", id), created.id);
  await classic.goto("/classic/?view=editor");
  await classic.getByTestId("nav-editor").click();
  await classic.getByTestId("beta-scenes").click();
  await classic.getByTestId("scene-list").locator(".beta-row").filter({ hasText: target.title }).locator("[data-use]").click();
  await classic.getByTestId("editor-ai-instruction").fill("Sharpen the mood in this passage.");
  await classic.getByTestId("generate-editor-ai-button").click();
  await expect(classic.getByTestId("ai-edit-result")).toBeVisible();
  const previous = (await stored()).generationRecords.find(record => record.id !== modern.id);
  expect(previous.sceneId).toBe(target.id);
  expect(previous.context.canonFactIds).toEqual(modern.context.canonFactIds);
  await classic.close();

  await page.getByTestId("assist-accept").click();
  await expect(page.getByTestId("assist-notice")).toBeVisible();
  await page.reload();
  await expect(manuscript).toContainText("Kael sets down his lantern.");
  const finalWork = await stored();
  expect(finalWork.chapters[0].revision).toBeGreaterThan(chapter.revision);
  expect(finalWork.storyBible.outline).toBe(outline);
  expect(finalWork.chapters[0].scenes.find(scene => scene.id === target.id)).toMatchObject({ povId: kael.id, storyTime: 3 });
});
