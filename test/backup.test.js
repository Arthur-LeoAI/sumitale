const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "motai-backup-"));
const dataFile = path.join(directory, "db.json");
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="18"><rect width="12" height="18" fill="#123456"/></svg>';

fs.writeFileSync(dataFile, JSON.stringify({
  works: [
    {
      id: "work_backup",
      title: "备份中的小说",
      cover: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
      chapters: [{ id: "chapter_backup", title: "第一章", content: "恢复前的正文", status: "draft" }]
    }
  ]
}), "utf8");

process.env.DATA_FILE = dataFile;
process.env.ENV_FILE = path.join(directory, ".env.local");
process.env.MOTAI_TEST_AI = "1";

const { createAppServer } = require("../server");
const server = createAppServer();
let baseUrl = "";

test.before(async () => {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fsp.rm(directory, { recursive: true, force: true });
});

async function request(pathname, options = {}) {
  options = await require("./versioned-request").versionedOptions(baseUrl, pathname, options);
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers }
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function isolatedLibrary(t, seed) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "sumitale-backup-roundtrip-"));
  const dataFile = path.join(directory, "db.json");
  if (seed) await fsp.writeFile(dataFile, JSON.stringify(seed));
  // The data directory is resolved when server.js is loaded, so each restore
  // runs in its own server process with its own attachments and history.
  const server = spawn(process.execPath, ["-e", `
    const app = require(${JSON.stringify(require.resolve("../server"))}).createAppServer();
    app.listen(0, "127.0.0.1", () => process.send(app.address().port));
  `], {
    env: { ...process.env, NOVEL_STUDIO_STORAGE: "json", SUMITALE_AUTH_MODE: "", PREVIEW_PASSWORD: "", RENDER: "", DATA_FILE: dataFile, ENV_FILE: path.join(directory, ".env.local") },
    stdio: ["ignore", "inherit", "inherit", "ipc"]
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await fsp.rm(directory, { recursive: true, force: true });
  });
  const [port] = await Promise.race([
    once(server, "message"),
    once(server, "exit").then(([code]) => { throw new Error(`Backup test server exited before listening (${code})`); })
  ]);
  const get = (pathname, options) => fetch(`http://127.0.0.1:${port}${pathname}`, options);
  const json = async (pathname, method = "GET", body, status = 200) => {
    const response = await get(pathname, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await response.json();
    assert.equal(response.status, status, `${method} ${pathname}: ${payload.error?.message ?? ""}`);
    return payload;
  };
  return { directory, get, json };
}

test("cover, embedded illustration and named revision survive two restores into empty libraries", async (t) => {
  const workId = "work_roundtrip";
  const chapterId = "chapter_roundtrip";
  const workPath = `/api/works/${workId}`;
  const chapterPath = `${workPath}/chapters/${chapterId}`;
  const source = await isolatedLibrary(t, { works: [{
    id: workId,
    title: "The lighthouse",
    cover: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
    chapters: [{ id: chapterId, title: "The storm", content: "An unillustrated opening.", status: "draft" }]
  }] });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3HwAAAABJRU5ErkJggg==", "base64");
  const { markdown } = await source.json(`${chapterPath}/images/upload`, "POST", {
    caption: "The lighthouse", image: `data:image/png;base64,${png.toString("base64")}`
  }, 201);
  const illustration = /\((\/data\/covers\/[^)]+)\)/.exec(markdown)?.[1];
  assert.ok(illustration);
  const write = async (baseRevision, text) => (await source.json(chapterPath, "PATCH", {
    baseRevision,
    richContent: { ops: [{ insert: `${text}\n` }, { insert: { image: illustration } }, { insert: "\n" }] }
  })).chapter;

  const { work } = await source.json(workPath);
  const archived = await write(work.chapters[0].revision, "An archived view of the lighthouse.");
  await source.json(`${chapterPath}/revisions`, "POST", { baseRevision: archived.revision, name: "Illustrated draft" });
  await write(archived.revision, "The latest view of the lighthouse.");
  let backup = await source.json("/api/backup");
  assert.equal(Object.keys(backup.covers).length, 2);

  async function checkIllustratedChapter(destination, chapter, text) {
    const restoredImage = chapter.richContent.ops.find(({ insert }) => typeof insert === "object")?.insert.image;
    assert.ok(restoredImage, "the restored Delta still embeds the image");
    assert.ok(chapter.content.includes(text), "the correct version of the prose is present");
    assert.ok(chapter.content.includes(restoredImage), "Markdown and Delta reference the same image");
    const response = await destination.get(restoredImage);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }

  for (let round = 1; round <= 2; round++) {
    const destination = await isolatedLibrary(t);
    assert.deepEqual((await destination.json("/api/works")).works, []);
    await destination.json("/api/backup/restore", "POST", backup);
    const restored = (await destination.json(workPath)).work;
    const cover = await destination.get(restored.cover);
    assert.equal(cover.status, 200);
    assert.equal(await cover.text(), svg);
    const chapter = restored.chapters[0];
    await checkIllustratedChapter(destination, chapter, "The latest view of the lighthouse.");
    const revision = chapter.revisions.find((item) => item.name === "Illustrated draft");
    assert.ok(revision);
    const history = await destination.json(`${chapterPath}/revisions/${revision.id}`);
    await checkIllustratedChapter(destination, history.chapter, "An archived view of the lighthouse.");

    backup = await destination.json("/api/backup");
    assert.equal(Object.keys(backup.covers).length, 2, `round ${round} can package both images again`);
    assert.ok(backup.history[revision.id]);
  }
});

test("a missing history file is reported and the readable draft can still be recovered", async (t) => {
  const source = await isolatedLibrary(t);
  const { work } = await source.json("/api/works", "POST", { title: "Readable manuscript" }, 201);
  const chapterId = work.chapters[0].id;
  const workPath = `/api/works/${work.id}`;
  const chapterPath = `${workPath}/chapters/${chapterId}`;
  const { chapter: first } = await source.json(chapterPath, "PATCH", {
    baseRevision: work.chapters[0].revision, content: "An earlier readable draft."
  });
  const { chapter: versioned } = await source.json(`${chapterPath}/revisions`, "POST", {
    baseRevision: first.revision, name: "Readable version"
  });
  const readableVersion = versioned.revisions.find(({ name }) => name === "Readable version");
  assert.ok(readableVersion);
  const goodBackup = await source.json("/api/backup");

  const latestProse = "The latest readable draft, before restoring an earlier backup.";
  const { chapter: latest } = await source.json(chapterPath, "PATCH", { baseRevision: first.revision, content: latestProse });
  const { chapter: damaged } = await source.json(`${chapterPath}/revisions`, "POST", {
    baseRevision: latest.revision, name: "Lost version"
  });
  const lostVersion = damaged.revisions.find(({ name }) => name === "Lost version");
  assert.ok(lostVersion);
  await fsp.unlink(path.join(source.directory, "history", `${lostVersion.id}.json`));

  const strict = await source.json("/api/backup", "GET", undefined, 409);
  assert.equal(strict.error.code, "BACKUP_FILES_UNAVAILABLE");
  assert.deepEqual(strict.error.params.historyIds, [lostVersion.id]);
  assert.deepEqual(strict.error.params.imageNames, []);
  const partial = await source.json("/api/backup?allowMissing=1");
  assert.deepEqual(partial.missing.historyIds, [lostVersion.id]);
  assert.equal(partial.database.works[0].chapters[0].content, latestProse);

  const restored = await source.json("/api/backup/restore", "POST", goodBackup);
  assert.deepEqual(restored.previousBackupMissing.historyIds, [lostVersion.id]);
  const rollback = JSON.parse(await fsp.readFile(path.join(source.directory, "backups", restored.previousBackup), "utf8"));
  assert.deepEqual(rollback.missing.historyIds, [lostVersion.id]);
  assert.deepEqual(await source.json(`/api/backup/files/${encodeURIComponent(restored.previousBackup)}`), rollback);
  const recovered = await isolatedLibrary(t);
  await recovered.json("/api/backup/restore", "POST", rollback);
  const { work: recoveredWork } = await recovered.json(workPath);
  const [chapter] = recoveredWork.chapters;
  assert.equal(chapter.content, latestProse);
  assert.ok(chapter.revisions.every(({ name }) => name !== "Lost version"));
  const recoveredVersion = chapter.revisions.find(({ name }) => name === "Readable version");
  assert.ok(recoveredVersion);
  const history = await recovered.json(`${chapterPath}/revisions/${recoveredVersion.id}`);
  assert.equal(history.chapter.content, "An earlier readable draft.");
});

test("完整备份包含作品和本地封面，恢复前会留下回退快照", async () => {
  const original = await request("/api/works");
  const work = original.payload.works[0];
  const chapter = (await request(`/api/works/${work.id}`)).payload.work.chapters[0];
  const illustration = await request(`/api/works/${work.id}/chapters/${chapter.id}/images/upload`, {
    method: "POST",
    body: JSON.stringify({
      caption: "备份插图",
      image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL3HwAAAABJRU5ErkJggg=="
    })
  });
  assert.equal(illustration.response.status, 201);
  await request(`/api/works/${work.id}/chapters/${chapter.id}`, {
    method: "PATCH",
    body: JSON.stringify({ content: illustration.payload.markdown })
  });

  const backupResponse = await fetch(`${baseUrl}/api/backup`);
  assert.equal(backupResponse.status, 200);
  assert.match(backupResponse.headers.get("content-disposition"), /-backup-\d{14}\.json/i);
  const backup = await backupResponse.json();
  assert.equal(backup.format, `${require("../shared/brand.json").codename}-backup`);
  assert.equal(backup.version, 1);
  assert.equal(backup.database.works.length, 1);
  assert.equal(Object.keys(backup.covers).length, 2);
  assert.equal(JSON.stringify(backup).includes("OPENAI_API_KEY"), false);

  const created = await request("/api/works", {
    method: "POST",
    body: JSON.stringify({ title: "临时作品" })
  });
  assert.equal(created.response.status, 201);

  const restored = await request("/api/backup/restore", {
    method: "POST",
    body: JSON.stringify(backup)
  });
  assert.equal(restored.response.status, 200);
  assert.equal(restored.payload.workCount, 1);
  assert.equal(restored.payload.coverCount, 2);
  assert.match(restored.payload.previousBackup, /before-restore-\d{14}-[a-zA-Z0-9]+\.backup\.json$/);

  const listed = await request("/api/works");
  assert.deepEqual(listed.payload.works.map((work) => work.title), ["备份中的小说"]);
  assert.match(listed.payload.works[0].cover, /^\/data\/covers\/restore-/);
  const restoredWork = await request(`/api/works/${listed.payload.works[0].id}`);
  assert.match(restoredWork.payload.work.chapters[0].content, /\/data\/covers\/restore-/);
  const repackaged = await request("/api/backup");
  assert.equal(repackaged.response.status, 200);
  assert.equal(Object.keys(repackaged.payload.covers).length, 2, "the restored Markdown illustration is included in the next backup");
  const backups = await fsp.readdir(path.join(directory, "backups"));
  assert.ok(backups.length >= 1);
  assert.ok(backups.some((name) => name.startsWith(`${require("../shared/brand.json").codename}-before-restore-`)));
});

test("无效备份不会替换当前作品库", async () => {
  const before = await request("/api/works");
  const failed = await request("/api/backup/restore", {
    method: "POST",
    body: JSON.stringify({ format: "other", version: 1, database: { works: [] } })
  });

  assert.equal(failed.response.status, 400);
  const after = await request("/api/works");
  assert.deepEqual(after.payload.works, before.payload.works);
});

test("backups made before the rename still restore", async () => {
  const fresh = await request("/api/backup");
  const legacy = { ...fresh.payload, format: "motai-backup" };
  const restored = await request("/api/backup/restore", { method: "POST", body: JSON.stringify(legacy) });
  assert.equal(restored.response.status, 200);
});
