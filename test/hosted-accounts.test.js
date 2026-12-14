const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { startPostgres } = require("./pglite-server");

const root = mkdtempSync(path.join(tmpdir(), "sumitale-accounts-"));
process.env.NOVEL_STUDIO_STORAGE = "postgres";
process.env.ENV_FILE = path.join(root, ".env");
process.env.DATA_FILE = path.join(root, "db.json");
process.env.SUPABASE_URL = "https://auth.sumitale.test";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
process.env.SUMITALE_ADMIN_USER_ID = "c57a2961-99ec-4bbe-9651-10709ddd145e";
process.env.PUBLIC_SITE_URL = "https://sumitale.test";

const { createAppServer } = require("../server");

async function listen(server) {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  if (server.listening) await new Promise((done) => server.close(done));
}

test("hosted email sessions, private libraries, and a server-provisioned administrator", async (t) => {
  const db = await startPostgres();
  process.env.DATABASE_URL = db.url;
  const legacy = createAppServer();
  const local = await listen(legacy);
  process.env.SUMITALE_AUTH_MODE = "supabase";
  const hosted = createAppServer();
  const base = await listen(hosted);
  t.after(async () => {
    await close(hosted);
    await close(legacy);
    await db.stop();
    rmSync(root, { recursive: true, force: true });
  });

  const send = fetch;
  const identities = {
    "writer@example.com": "368870ee-fd13-4ec9-87c8-5306f5cfb926",
    "owner@example.com": "c57a2961-99ec-4bbe-9651-10709ddd145e"
  };
  t.mock.method(global, "fetch", async (url, options) => {
    if (new URL(url).hostname !== "auth.sumitale.test") return send(url, options);
    const input = JSON.parse(options.body);
    if (new URL(url).pathname.endsWith("/signup")) {
      assert.equal(input.code_challenge_method, "s256");
      assert.equal(new URL(url).searchParams.get("redirect_to"), "https://sumitale.test/auth/callback");
      return Response.json({}, { status: 200 });
    }
    const email = input.auth_code === "provider-confirmation" ? "writer@example.com" : input.email;
    if (!identities[email] || (!input.auth_code && input.password !== "test-password")) return Response.json({}, { status: 400 });
    return Response.json({ user: { id: identities[email], email, email_confirmed_at: "2026-01-01T00:00:00Z" } });
  });

  function call(route, { origin = base, method = "GET", cookie, body, callerOrigin } = {}) {
    return send(origin + route, { redirect: "manual", method,
      headers: { ...(cookie && { cookie }), ...(callerOrigin && { origin: callerOrigin }), ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }) });
  }

  const existing = await call("/api/works", { origin: local, method: "POST", body: { title: "Existing owner manuscript" } });
  assert.equal(existing.status, 201);
  const { work: oldWork } = await existing.json();
  const front = await call("/");
  assert.equal(front.status, 302);
  assert.equal(front.headers.get("location"), "/app/");
  assert.equal(front.headers.get("www-authenticate"), null);
  const guest = await call("/api/session");
  assert.equal(guest.status, 200);
  assert.equal((await guest.json()).user.kind, "guest");
  const privateRoute = await call(`/app/works/${oldWork.id}/write`);
  assert.equal(privateRoute.status, 302);
  assert.equal(new URL(privateRoute.headers.get("location"), base).searchParams.get("next"), `/app/works/${oldWork.id}/write`);
  const form = await call("/account/");
  assert.match(await form.text(), /登录 Sumitale/);
  assert.equal((await call("/api/works")).status, 401);
  assert.equal((await call("/api/works", { method: "POST", body: { title: "Guest manuscript" } })).status, 401);
  assert.equal((await call("/api/backup")).status, 401);
  assert.equal((await call("/data/covers/owner-cover.webp")).status, 401);
  assert.equal((await call("/locales/en.json")).status, 200);
  const resetWithoutProof = await call("/api/auth/reset", { method: "POST", body: { password: "replacement-test-password" } });
  assert.equal(resetWithoutProof.status, 400);
  assert.equal((await resetWithoutProof.json()).error.code, "ACCOUNT_RECOVERY_EXPIRED");

  const next = "/app/?resume=1";
  const registration = await call("/api/auth/register", { method: "POST", body: { email: "writer@example.com", password: "test-password", next } });
  assert.equal(registration.status, 200);
  const confirmationCookies = registration.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const verified = await call("/auth/callback?code=provider-confirmation", { cookie: confirmationCookies });
  assert.equal(verified.status, 303);
  assert.equal(verified.headers.get("location"), next);
  const writer = verified.headers.getSetCookie()[0].split(";")[0];
  assert.match(verified.headers.getSetCookie()[0], /HttpOnly.*Secure/);
  assert.deepEqual((await (await call("/api/works", { cookie: writer })).json()).works, []);
  assert.equal((await call(`/api/works/${oldWork.id}`, { cookie: writer })).status, 404);
  const draft = { title: "Writer's private manuscript", resumeId: randomUUID() };
  const saves = await Promise.all([0, 1].map(() => call("/api/works", { method: "POST", cookie: writer, body: draft })));
  assert.deepEqual(saves.map((result) => result.status).sort(), [200, 201]);
  const [{ work: writerWork }, { work: replayed }] = await Promise.all(saves.map((result) => result.json()));
  assert.equal(writerWork.id, replayed.id);
  assert.equal((await (await call("/api/works", { cookie: writer })).json()).works.length, 1);
  assert.equal((await call("/api/ai/config", { method: "POST", cookie: writer, body: {} })).status, 404);
  assert.equal((await call("/api/auth/admin/accounts", { cookie: writer })).status, 403);
  assert.equal((await call("/api/auth/logout", { method: "POST", cookie: writer, callerOrigin: "https://outside.test" })).status, 403);

  const login = await call("/api/auth/login", { method: "POST", body: { email: "owner@example.com", password: "test-password", next: "//outside.test/redirect" } });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).redirectTo, "/app/");
  const owner = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await call(`/api/auth/admin/accounts/${identities['owner@example.com']}`, { method: "PATCH", cookie: owner, body: { suspended: true } })).status, 403);
  assert.equal((await call(`/api/works/${oldWork.id}`, { cookie: owner })).status, 200);
  assert.equal((await call(`/api/works/${writerWork.id}`, { cookie: owner })).status, 404);
  const backup = await call("/api/backup", { cookie: owner });
  const serialized = JSON.stringify(await backup.json());
  assert.match(serialized, /Existing owner manuscript/);
  assert.doesNotMatch(serialized, /Writer's private manuscript/);

  const writerBackup = await call("/api/backup", { cookie: writer });
  assert.equal(writerBackup.status, 200);
  const restored = await call("/api/backup/restore", { method: "POST", cookie: writer, body: await writerBackup.json() });
  assert.equal(restored.status, 200);
  const { previousBackup } = await restored.json();
  const rollbackUrl = `/api/backup/files/${encodeURIComponent(previousBackup)}`;
  const rollback = await call(rollbackUrl, { cookie: writer });
  assert.equal(rollback.status, 200);
  assert.deepEqual((await rollback.json()).database.works.map((work) => work.id), [writerWork.id]);
  assert.equal((await call(rollbackUrl, { cookie: owner })).status, 404);
  assert.equal((await call(rollbackUrl)).status, 401);

  assert.equal((await (await call("/api/auth/admin/accounts", { cookie: owner })).json()).accounts.length, 2);
  assert.equal((await call(`/api/auth/admin/accounts/${identities['writer@example.com']}`, { method: "PATCH", cookie: owner, body: { suspended: true } })).status, 200);
  assert.equal((await call("/api/works", { cookie: writer })).status, 401);
  assert.equal((await call("/api/auth/logout", { method: "POST", cookie: owner })).status, 200);
  assert.equal((await call("/api/works", { cookie: owner })).status, 401);
});
