const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-brief-"));
process.env.DATA_FILE = path.join(dir, "db.json");
process.env.ENV_FILE = path.join(dir, ".env");
process.env.MOTAI_TEST_AI = "1";

const { buildSceneBrief, normalizeExcluded } = require("../src/scene-brief");
const { normalizeCanon } = require("../src/continuity");
const { continuityFacts } = require("../src/canon-model");
const { selectTemporalFacts } = require("../src/temporal");
const { createAppServer } = require("../server");

const server = createAppServer();
let base;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fsp.rm(dir, { recursive: true, force: true });
});

async function call(url, method = "GET", data) {
  const response = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  return { status: response.status, body: await response.json() };
}

function story() {
  return {
    language: "en",
    chapters: [
      { id: "c1", content: "Mira waited at Low Ford. The ferryman did not look up.", planning: { goal: "Get Mira across the river" }, scenes: [{ participants: "Mira, Kael", location: "the ferry" }], briefExcluded: ["derived:entity:kael", "derived:entity:voss", "not an id!"] },
      { id: "c2", content: "" }
    ],
    canon: normalizeCanon({
      entities: [
        { id: "mira", type: "character", name: "Mira", summary: "A mapmaker" },
        { id: "kael", type: "character", name: "Kael", summary: "A warden" },
        { id: "voss", type: "character", name: "Voss", summary: "Governor" },
        { id: "tam", type: "character", name: "Old Tam" },
        { id: "miranda", type: "character", name: "Mir", summary: "Only a prefix of Mira" },
        { id: "ford", type: "location", name: "Low Ford", summary: "A crossing" },
        { id: "rule", type: "rule", name: "Self-drawn maps", summary: "A map drawn for oneself misleads its maker" }
      ],
      relations: [{ id: "r1", fromId: "kael", toId: "mira", kind: "friend" }, { id: "r2", fromId: "voss", toId: "mira", kind: "enemy" }],
      events: [{ id: "e1", title: "Kael lets her go", chapterId: "c1", participantIds: ["kael", "tam"] }, { id: "e2", title: "Later", chapterId: "c2" }],
      setups: [
        { id: "s1", description: "The mark on the map", plantedIn: { kind: "chapter", id: "c1" } },
        { id: "s2", description: "Planted later", plantedIn: { kind: "chapter", id: "c2" } },
        { id: "s3", description: "Already paid", plantedIn: { kind: "chapter", id: "c1" }, status: "paid" }
      ]
    })
  };
}

const items = (brief, key) => brief.sections.find((section) => section.key === key).items;

test("the brief gathers who and what this chapter touches, from its plan, scenes and text", () => {
  const brief = buildSceneBrief(story(), "c1");
  assert.deepEqual(brief.goal, { text: "Get Mira across the river", source: "planning" });
  // Whole names only: "Mir" is not found inside "Mira".
  assert.deepEqual(items(brief, "people").map((item) => [item.label, item.reason]), [["Mira", "named"], ["Kael", "named"], ["Old Tam", "event"]]);
  assert.deepEqual(items(brief, "places").map((item) => item.label), ["Low Ford"]);
  // Only relationships between people who are here.
  assert.deepEqual(items(brief, "relations").map((item) => item.factId), ["derived:relation:r1"]);
  assert.deepEqual(items(brief, "threads").map((item) => [item.label, item.reason]), [["Kael lets her go", "happens"], ["The mark on the map", "open"]]);
  assert.equal(buildSceneBrief(story(), "missing"), null);
});

test("cards and open threads can be left out; rules, relationships and events always stay", () => {
  const brief = buildSceneBrief(story(), "c1");
  const excludable = (key) => items(brief, key).map((item) => item.excludable);
  assert.deepEqual(excludable("people"), [true, true, false], "a card with nothing on it has no fact to leave out");
  assert.deepEqual(excludable("rules"), [false]);
  assert.deepEqual(excludable("relations"), [false]);
  assert.deepEqual(excludable("threads"), [false, true]);
  // Cards not named here are still given to the assistant, so the brief lists them too.
  assert.deepEqual(items(brief, "others").map((item) => [item.label, item.excludable]), [["Voss", true], ["Mir", true]]);
  // Only what is in this brief counts as left out.
  assert.deepEqual(brief.excluded, ["derived:entity:kael", "derived:entity:voss"]);
  assert.deepEqual(normalizeExcluded(["a:b", "a:b", "bad id", 7, "x".repeat(200)]), ["a:b"]);
});

test("a goal comes from the scenes when the plan has none", () => {
  const work = story();
  work.chapters[0].planning = {};
  work.chapters[0].scenes = [{ goal: "Reach the ferry" }, { goal: "Lose Kael" }];
  assert.deepEqual(buildSceneBrief(work, "c1").goal, { text: "Reach the ferry\nLose Kael", source: "scenes" });
});

test("the brief and writing context place an event-anchored payoff in the current chapter order", () => {
  const work = {
    language: "en",
    chapters: Array.from({ length: 10 }, (_, n) => ({ id: `c${n + 1}` })),
    canon: normalizeCanon({
      events: [{ id: "plant", title: "A mark is drawn", chapterId: "c2" }, { id: "payoff", title: "The mark is explained", chapterId: "c9" }],
      setups: [{ id: "mark", description: "The mark in the map", plantedIn: { kind: "event", id: "plant" }, paidOffIn: { kind: "event", id: "payoff" }, status: "paid" }]
    })
  };
  const briefPhase = id => items(buildSceneBrief(work, id), "threads").find(item => item.setupId === "mark")?.reason;
  const promptFact = id => selectTemporalFacts(continuityFacts(work, id), {
    readerOrder: work.chapters.findIndex(chapter => chapter.id === id)
  }).find(fact => fact.id === "derived:setup:mark");

  assert.equal(briefPhase("c1"), undefined);
  assert.equal(promptFact("c1"), undefined);
  assert.equal(briefPhase("c3"), "open");
  assert.match(promptFact("c3").value, /not paid off yet/);
  assert.equal(promptFact("c3").status, "active");
  assert.equal(briefPhase("c9"), "payoff");
  assert.match(promptFact("c9").value, /paid off in this chapter/);
  assert.equal(briefPhase("c10"), undefined);
  assert.equal(promptFact("c10").status, "resolved");

  const [payoff] = work.chapters.splice(8, 1);
  work.chapters.splice(2, 0, payoff);
  assert.equal(briefPhase("c3"), undefined);
  assert.equal(promptFact("c3").status, "resolved");
  assert.equal(briefPhase("c9"), "payoff");
  work.chapters.splice(2, 1);
  work.chapters.unshift(payoff);
  assert.equal(briefPhase("c9"), undefined);
  assert.equal(briefPhase("c3"), "open");
  assert.match(promptFact("c3").value, /not paid off yet/);
});

test("HTTP: what the writer unticks in the brief is left out of what the assistant is given", async () => {
  const { body: { work } } = await call("/api/works", "POST", { title: "Brief", language: "en" });
  const chapter = work.chapters[0];
  const root = `/api/works/${work.id}`;
  const card = async (data) => (await call(`${root}/canon/entities`, "POST", data)).body.item;
  const mira = await card({ type: "character", name: "Mira", summary: "A mapmaker" });
  const kael = await card({ type: "character", name: "Kael", summary: "A warden" });
  const rule = await card({ type: "rule", name: "Maps", summary: "A self-drawn map misleads its maker" });
  const saved = await call(`${root}/chapters/${chapter.id}`, "PATCH", { baseRevision: chapter.revision, content: "Mira and Kael met at the ferry." });

  const brief = (await call(`${root}/chapters/${chapter.id}/brief`)).body.brief;
  assert.deepEqual(brief.sections.find((section) => section.key === "people").items.map((item) => item.label), ["Mira", "Kael"]);
  assert.deepEqual(brief.excluded, []);

  // Untick Kael, and try to untick the rule too.
  const kaelFact = `derived:entity:${kael.id}`;
  const ruleFact = `derived:entity:${rule.id}`;
  const unticked = await call(`${root}/chapters/${chapter.id}`, "PATCH", { baseRevision: saved.body.chapter.revision, briefExcluded: [kaelFact, ruleFact] });
  assert.equal(unticked.status, 200);
  assert.equal(unticked.body.chapter.revision, saved.body.chapter.revision, "unticking does not count as an edit of the text");

  const started = await call("/api/tasks", "POST", { requestId: `brief-${work.id}`, workId: work.id, chapterId: chapter.id, baseRevision: saved.body.chapter.revision, mode: "continue", instruction: "", range: { index: 0, length: 0 } });
  let task = started.body.task;
  while (!["completed", "failed"].includes(task.status)) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    task = (await call(`/api/tasks/${task.id}`)).body.task;
  }
  assert.equal(task.status, "completed", task.message);
  const used = task.result.generation.context.canonFactIds;
  assert.ok(used.includes(`derived:entity:${mira.id}`));
  assert.ok(!used.includes(kaelFact), "the unticked card is left out");
  assert.ok(used.includes(ruleFact), "a rule stays even if asked to leave it out");
});

test("HTTP: explicit and inferred scenes use the same time and POV, and uncertain ranges require confirmation", async () => {
  const { body: { work } } = await call("/api/works", "POST", { title: "Two points of view", language: "en" });
  const [chapter] = work.chapters;
  const root = `/api/works/${work.id}`;
  const chapterPath = `${root}/chapters/${chapter.id}`;
  const addEntity = async (data) => {
    const result = await call(`${root}/canon/entities`, "POST", data);
    assert.equal(result.status, 201);
    return result.body.item;
  };
  const mira = await addEntity({ name: "Mira", type: "character" });
  const kael = await addEntity({ name: "Kael", type: "character" });
  const rule = await addEntity({ type: "rule", name: "Bells", summary: "A bell rings every evening." });
  async function addFact(values) {
    const { body: { work: current } } = await call(root);
    const response = await call(`${root}/facts`, "POST", {
      baseRevision: current.structureRevision,
      canonRevision: current.canonRevision,
      fact: { predicate: values.label, value: values.label, ...values }
    });
    assert.equal(response.status, 200);
    return response.body.work.canon.facts.find(fact => fact.predicate === values.label).id;
  }
  const miraBelief = await addFact({ label: "Mira suspects a leak", scope: "belief", knowerId: mira.id, storyFrom: 1 });
  const kaelBelief = await addFact({ label: "Kael expects an arrest", scope: "belief", knowerId: kael.id, storyFrom: 1 });
  const futureTime = await addFact({ label: "War breaks out later", storyFrom: 10 });
  const futureChapter = await addFact({ label: "The reader learns this later", readerOrder: 1 });
  const first = "Mira waited at the ferry.\n";
  const content = `${first}Kael counted the coins.`;
  const saved = await call(chapterPath, "PATCH", { baseRevision: chapter.revision, content });
  assert.equal(saved.status, 200);
  const early = { id: "scene_early", title: "Mira watches", povId: mira.id, storyTime: 3, start: 0, end: first.length };
  const late = { id: "scene_late", title: "Kael waits", povId: kael.id, storyTime: 15, start: first.length, end: content.length };
  async function saveScenes(scenes) {
    const { body: { work: current } } = await call(root);
    const response = await call(`${chapterPath}/scenes`, "PATCH", { baseRevision: saved.body.chapter.revision, structureRevision: current.structureRevision, scenes });
    assert.equal(response.status, 200);
  }
  await saveScenes([early, late]);

  async function enqueue(requestId, data) {
    return call("/api/tasks", "POST", { requestId, workId: work.id, chapterId: chapter.id, baseRevision: saved.body.chapter.revision, mode: "custom", instruction: "A small gesture", ...data });
  }
  async function finished(response) {
    assert.equal(response.status, 202);
    let task = response.body.task;
    while (!["completed", "failed"].includes(task.status)) {
      await new Promise(resolve => setTimeout(resolve, 10));
      task = (await call(`/api/tasks/${task.id}`)).body.task;
    }
    assert.equal(task.status, "completed", task.message);
    return task.result.generation;
  }

  const range = { index: 4, length: 0 };
  const inferred = await finished(await enqueue("inferred-scene", { range }));
  const explicit = await finished(await enqueue("classic-scene", { range, sceneId: early.id }));
  assert.equal(inferred.sceneId, early.id);
  assert.equal(explicit.sceneId, early.id);
  assert.deepEqual(inferred.context.canonFactIds, explicit.context.canonFactIds);
  for (const id of [`derived:entity:${rule.id}`, miraBelief]) assert.ok(inferred.context.canonFactIds.includes(id), id);
  for (const id of [kaelBelief, futureTime, futureChapter]) assert.ok(!inferred.context.canonFactIds.includes(id), id);

  const crossing = { index: first.length - 2, length: 4 };
  const ambiguous = await enqueue("ambiguous-scene", { range: crossing });
  assert.equal(ambiguous.status, 409);
  assert.equal(ambiguous.body.error.code, "SCENE_CONTEXT_AMBIGUOUS");
  const confirmed = await finished(await enqueue("confirmed-chapter", { range: crossing, chapterWide: true }));
  assert.equal(confirmed.sceneId, "");
  assert.ok(!confirmed.context.canonFactIds.includes(miraBelief));
  assert.ok(!confirmed.context.canonFactIds.includes(kaelBelief));

  await saveScenes([{ ...early, needsRelocation: true }, late]);
  const stale = await enqueue("stale-scene-anchor", { range });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "SCENE_NEEDS_RELOCATION");
});
