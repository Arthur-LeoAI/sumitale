const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const { startPostgres } = require("./pglite-server");

test("ordinary hosted accounts cannot read, exhaust or restore each other's usage", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-hosted-usage-"));
  const db = await startPostgres();
  process.env.NOVEL_STUDIO_STORAGE = "postgres";
  process.env.DATABASE_URL = db.url;
  process.env.DATA_FILE = path.join(directory, "db.json");
  process.env.ENV_FILE = path.join(directory, ".env");
  process.env.SUMITALE_AUTH_MODE = "supabase";
  process.env.SUPABASE_URL = "https://auth.sumitale.test";
  process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  process.env.PUBLIC_SITE_URL = "https://sumitale.test";
  process.env.AI_PROVIDER = "openai";
  process.env.OPENAI_BASE_URL = "https://model.sumitale.test/v1";
  process.env.OPENAI_API_KEY = "fixture-key";
  delete process.env.MOTAI_TEST_AI;
  delete process.env.NOVEL_STUDIO_TEST_AI;

  const { createAppServer } = require("../server");
  const { createAccountStore } = require("../src/account-store");
  const pool = new Pool({ connectionString: db.url });
  const accountStore = createAccountStore(() => pool);
  const app = createAppServer();
  await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  t.after(async () => {
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
    await pool.end();
    await db.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const send = fetch;
  const alice = { id: randomUUID(), email: "alice@example.com" };
  const bob = { id: randomUUID(), email: "bob@example.com" };
  let upstreamCalls = 0;
  t.mock.method(global, "fetch", async (url, options) => {
    const { hostname } = new URL(url);
    if (hostname === "auth.sumitale.test") {
      const { email } = JSON.parse(options.body);
      const user = [alice, bob].find(account => account.email === email);
      return Response.json({ user: { ...user, email_confirmed_at: "2026-01-01T00:00:00Z" } });
    }
    assert.equal(hostname, "model.sumitale.test", "never call a real provider");
    upstreamCalls++;
    const usage = upstreamCalls === 2 ? {} : { input_tokens: 17, output_tokens: 6, total_tokens: 23 };
    const frames = [
      { type: "response.output_text.delta", delta: "It was still dark." },
      { type: "response.completed", response: { status: "completed", id: `reply-${upstreamCalls}`, usage } }
    ];
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
  });

  async function call(route, { cookie, body } = {}) {
    return send(base + route, {
      method: body === undefined ? "GET" : "POST", redirect: "manual",
      headers: { ...(cookie && { cookie }), ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) })
    });
  }

  async function client(user) {
    const login = await call("/api/auth/login", { body: { email: user.email, password: "fixture-password" } });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const created = await call("/api/works", { cookie, body: { title: `Fixture ${user.email}` } });
    assert.equal(created.status, 201);
    const { work } = await created.json();
    const { activeChatId } = await (await call(`/api/works/${work.id}/chats`, { cookie })).json();
    return {
      work,
      cookie,
      send: (requestId) => call(`/api/works/${work.id}/chats/${activeChatId}/messages/stream`, { cookie, body: { content: "Keep the scene going.", requestId } }),
      usage: async (id) => (await call(`/api/usage${id ? `?workId=${id}` : ""}`, { cookie })).json()
    };
  }

  const a = await client(alice);
  const b = await client(bob);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-08T15:59:50Z") });
  const requestId = randomUUID();
  assert.match(await (await a.send(requestId)).text(), /event: done/);
  assert.match(await (await b.send(requestId)).text(), /event: done/);
  assert.equal(upstreamCalls, 2);

  const aStore = accountStore.workspace(alice.id);
  await aStore.transactRecords("usage", records => records.push(
    { id: "legacy-known-date", createdAt: "2026-01-08T15:59:45Z", totalTokens: 4 },
    { id: "legacy-http-zero", createdAt: "2026-01-08T15:59:45Z", status: "failed", totalTokens: 0, reserved: 9 },
    { id: "legacy-unassigned", createdAt: "invalid", reserved: 3 }
  ));
  await aStore.transactDocument("settings", "dailyTokenLimit", () => 1);
  const aLedger = await a.usage();
  const bLedger = await b.usage();
  assert.deepEqual(aLedger.today, { day: "2026-01-08", settledTokens: 27, reservedTokens: 9, unknownCalls: 1 });
  assert.equal(aLedger.unknownCalls, 2);
  assert.deepEqual(aLedger.unassigned, { day: "", settledTokens: 0, reservedTokens: 3, unknownCalls: 1 });
  assert.equal(bLedger.entries[0].totalTokens, undefined);
  assert.equal(bLedger.today.unknownCalls, 1);
  assert.ok(bLedger.today.reservedTokens > 0);
  assert.deepEqual((await b.usage(a.work.id)).entries, []);
  assert.equal((await call(`/api/works/${a.work.id}`, { cookie: b.cookie })).status, 404);

  t.mock.timers.tick(20_000);
  const sameDayBlocked = await a.send(randomUUID());
  assert.match(await sameDayBlocked.text(), /AI_DAILY_LIMIT_REACHED/);
  assert.equal(upstreamCalls, 2);
  assert.match(await (await b.send(randomUUID())).text(), /event: done/);
  assert.equal(upstreamCalls, 3);
  assert.equal((await b.usage()).today.day, "2026-01-09");
  assert.equal((await b.usage()).history[0].reservedTokens, bLedger.today.reservedTokens);

  const backupResponse = await call("/api/backup", { cookie: a.cookie });
  assert.equal(backupResponse.status, 200);
  const backup = await backupResponse.json();
  assert.deepEqual(backup.database.usage, []);
  assert.deepEqual(backup.database.receipts, []);
  assert.equal(backup.database.settings.dailyTokenLimit, undefined);
  backup.database.usage = [{ id: "fabricated", day: "2026-01-09", totalTokens: 1 }];
  backup.database.settings.dailyTokenLimit = 5000000;

  const writeFile = fs.writeFile;
  const rename = fs.rename;
  let releaseSnapshot;
  let reachedSnapshot;
  const reached = new Promise(resolve => { reachedSnapshot = resolve; });
  const waitForSettlement = new Promise(resolve => { releaseSnapshot = resolve; });
  let gated = false;
  async function waitBeforePublishing(file) {
    if (!gated && typeof file === "string" && file.includes("-before-restore-")) {
      gated = true;
      reachedSnapshot();
      await waitForSettlement;
    }
  }
  t.mock.method(fs, "writeFile", async (file, ...args) => {
    await waitBeforePublishing(file);
    return writeFile(file, ...args);
  });
  t.mock.method(fs, "rename", async (file, target) => {
    await waitBeforePublishing(target);
    return rename(file, target);
  });
  const overlappingRestore = call("/api/backup/restore", { cookie: a.cookie, body: backup });
  await Promise.race([reached, overlappingRestore.then(() => assert.fail("Restore completed before reaching its safety snapshot"))]);
  try {
    await aStore.transactRecords("usage", records => records.push({ id: "concurrent-settlement", day: "2026-01-09", totalTokens: 31 }));
  } finally {
    releaseSnapshot();
  }
  const conflicted = await overlappingRestore;
  assert.equal(conflicted.status, 409);
  assert.equal((await conflicted.json()).error.code, "STORE_REVISION_CONFLICT");

  const restored = await call("/api/backup/restore", { cookie: a.cookie, body: backup });
  assert.equal(restored.status, 200, await restored.text());
  const after = await a.usage();
  assert.equal(after.dailyTokenLimit, 1);
  assert.equal(after.history[0].settledTokens, 27);
  assert.equal(after.today.settledTokens, 31);
  assert.equal(after.unknownCalls, 2);
  assert.ok(after.entries.every(entry => entry.id !== "fabricated"));
  assert.equal((await a.send(requestId)).status, 409);
  assert.equal(upstreamCalls, 3);
});
