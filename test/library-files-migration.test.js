const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const run = promisify(execFile);

test("library file migration can be retried and preserves account paths and existing files", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-library-files-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source");
  const target = path.join(directory, "target");
  const cover = "covers/cover.png";
  const history = "accounts/account-a/history/revision_example.json";
  await fs.mkdir(path.join(source, "covers"), { recursive: true });
  await fs.mkdir(path.dirname(path.join(source, history)), { recursive: true });
  await fs.mkdir(target);
  await fs.writeFile(path.join(source, cover), "cover bytes");
  await fs.writeFile(path.join(source, history), "history bytes");
  await fs.writeFile(path.join(source, "db.json"), "database belongs to the storage backend");
  const migrate = () => run(process.execPath, [path.join(__dirname, "../scripts/migrate-library-files.cjs"), source, target]);

  const first = JSON.parse((await migrate()).stdout);
  assert.equal(first.copied, 2);
  assert.equal(first.unchanged, 0);
  const second = JSON.parse((await migrate()).stdout);
  assert.equal(second.copied, 0);
  assert.equal(second.unchanged, 2);
  assert.deepEqual(second.files, first.files);
  assert.equal(await fs.readFile(path.join(target, history), "utf8"), "history bytes");
  await assert.rejects(fs.access(path.join(target, "db.json")), { code: "ENOENT" });

  await fs.writeFile(path.join(target, cover), "a different cover");
  await assert.rejects(migrate(), /Destination has different content/);
  assert.equal(await fs.readFile(path.join(target, cover), "utf8"), "a different cover");
});
