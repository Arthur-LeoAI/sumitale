const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

test("an exported library near the image limit can be restored by the same server", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-backup-limit-"));
  process.env.DATA_FILE = path.join(directory, "db.json");
  process.env.ENV_FILE = path.join(directory, ".env");
  const cover = "/data/covers/cover-large.png";
  const illustration = "/data/covers/illustration-large.png";
  await fs.mkdir(path.join(directory, "covers"));
  for (const [url, marker] of [[cover, 1], [illustration, 2]]) {
    await fs.writeFile(path.join(directory, "covers", path.basename(url)), Buffer.alloc(19 * 1024 * 1024, marker));
  }
  await fs.writeFile(process.env.DATA_FILE, JSON.stringify({ works: [{
    id: "work_large", title: "Large backup", cover,
    chapters: [{ id: "chapter_large", title: "First", content: `![Illustration](${illustration})` }]
  }] }));

  const { createAppServer } = require("../server");
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/backup`;
    const exported = await fetch(url);
    assert.equal(exported.status, 200);
    const file = Buffer.from(await exported.arrayBuffer());
    assert.ok(file.length > 50 * 1024 * 1024);
    const restored = await fetch(`${url}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: file });
    assert.equal(restored.status, 200, await restored.text());
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
