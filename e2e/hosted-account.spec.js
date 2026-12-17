const { test, expect } = require("@playwright/test");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { startPostgres } = require("../test/pglite-server");

test.describe.configure({ timeout: 60_000 });

const provider = "https://auth.sumitale.test";
const users = new Map();
const codes = new Map();
const resetProofs = new Map();
const mail = new Map();
const originalFetch = fetch;
let database;
let directory;
let server;
let appUrl;

function sendMail(body, url, flow, user) {
  expect(body.code_challenge_method).toBe("s256");
  expect(body.code_challenge).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  const callback = new URL(url.searchParams.get("redirect_to"));
  expect(callback.origin).toBe(appUrl);
  expect(callback.pathname).toBe("/auth/callback");
  expect(callback.searchParams.get("flow")).toBe(flow === "recovery" ? flow : null);
  const code = randomUUID();
  codes.set(code, { user, flow, challenge: body.code_challenge });
  callback.searchParams.set("code", code);
  mail.set(user.email, callback.href);
}

async function supabaseFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== provider) return originalFetch(input, init);
  const body = JSON.parse(init.body);
  const user = users.get(body.email);
  switch (url.pathname) {
    case "/auth/v1/signup": {
      const newUser = { id: randomUUID(), email: body.email, password: body.password };
      users.set(newUser.email, newUser);
      sendMail(body, url, "signup", newUser);
      return Response.json({});
    }
    case "/auth/v1/recover":
      if (user?.email_confirmed_at) sendMail(body, url, "recovery", user);
      return Response.json({});
    case "/auth/v1/token": {
      if (url.searchParams.get("grant_type") === "password") {
        return user?.email_confirmed_at && user.password === body.password
          ? Response.json({ user: { id: user.id, email: user.email, email_confirmed_at: user.email_confirmed_at } })
          : Response.json({}, { status: 400 });
      }
      const proof = codes.get(body.auth_code);
      const challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
      if (!proof || proof.challenge !== challenge) return Response.json({}, { status: 400 });
      codes.delete(body.auth_code);
      const account = proof.user;
      account.email_confirmed_at ||= new Date().toISOString();
      const token = randomUUID();
      if (proof.flow === "recovery") resetProofs.set(token, account);
      return Response.json({ access_token: token, user: { id: account.id, email: account.email, email_confirmed_at: account.email_confirmed_at } });
    }
    case "/auth/v1/user": {
      expect(init.method).toBe("PUT");
      const token = init.headers.Authorization?.replace(/^Bearer /, "");
      const account = resetProofs.get(token);
      if (!account) return Response.json({}, { status: 401 });
      resetProofs.delete(token);
      account.password = body.password;
      return Response.json({ id: account.id, email: account.email, email_confirmed_at: account.email_confirmed_at });
    }
    default:
      throw new Error(`Unexpected Supabase route ${url.pathname}`);
  }
}

test.beforeAll(async () => {
  database = await startPostgres();
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-hosted-browser-"));
  Object.assign(process.env, {
    DATA_FILE: path.join(directory, "db.json"),
    ENV_FILE: path.join(directory, ".env"),
    DATABASE_URL: database.url,
    NOVEL_STUDIO_STORAGE: "postgres",
    SUMITALE_AUTH_MODE: "supabase",
    SUPABASE_URL: provider,
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test"
  });
  delete process.env.PUBLIC_SITE_URL;
  delete process.env.RENDER_EXTERNAL_URL;
  delete process.env.RENDER;
  global.fetch = supabaseFetch;
  const { createAppServer } = require("../server");
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  appUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  global.fetch = originalFetch;
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  await database?.stop();
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

for (const profile of [
  { locale: "en", viewport: { width: 390, height: 844 }, language: "zh-CN", focus: "write", heading: "Sign in to Sumitale", sent: "Check your inbox", resetTitle: "Choose a new password" },
  { locale: "zh-CN", viewport: { width: 1280, height: 820 }, language: "en", focus: "shape", heading: "登录 Sumitale", sent: "请查收确认邮件", resetTitle: "设置新密码" }
]) {
  test(`hosted ${profile.locale} on ${profile.viewport.width}px resumes in a new tab and recovers the original library`, async ({ browser }) => {
    const browserLocale = profile.locale === "en" ? "zh-CN" : "en";
    const context = await browser.newContext({ locale: browserLocale, viewport: profile.viewport });
    const otherContext = await browser.newContext();
    try {
      const page = await context.newPage();
      const email = `writer-${profile.locale.toLowerCase()}@example.test`;
      const oldPassword = "original-pass";
      const newPassword = "replacement-pass";
      const premise = "在空房间里，一封来自海上的信等了十三年。";
      await page.goto(`${appUrl}/app/`);
      await page.getByTestId(`locale-option-${profile.locale}`).click();
      await expect(page.locator("html")).toHaveAttribute("lang", profile.locale);
      await page.getByTestId("premise-input").fill(premise);
      await page.getByTestId("story-focus-select").selectOption(profile.focus);
      await page.getByTestId("story-language-select").selectOption(profile.language);
      await page.getByTestId("begin-button").click();
      await expect(page.locator("#account-title")).toHaveText(profile.heading);
      await expect(page.locator("html")).toHaveAttribute("lang", profile.locale);
      const query = new URL(page.url()).searchParams;
      const resume = new URL(query.get("next"), appUrl);
      const resumeId = resume.searchParams.get("resume");
      expect(resumeId).toMatch(/^[0-9a-f-]{36}$/);
      expect(decodeURIComponent(page.url())).not.toContain(premise);

      await page.locator("#mode-switch").click();
      await page.locator("#email").fill(email);
      await page.locator("#password").fill(oldPassword);
      await page.locator("#submit").click();
      await expect(page.locator("#status")).toContainText(profile.sent);

      const confirmation = await context.newPage();
      let failedCreate = false;
      await confirmation.route("**/api/works", async (route) => {
        if (route.request().method() !== "POST" || failedCreate) return route.continue();
        failedCreate = true;
        await route.fulfill({ status: 503, json: { error: { code: "SERVICE_UNAVAILABLE" } } });
      });
      await confirmation.goto(mail.get(email));
      await expect(confirmation.getByTestId("home-error")).toBeVisible();
      await expect(confirmation.getByTestId("premise-input")).toHaveValue(premise);
      await expect(confirmation.getByTestId("story-language-select")).toHaveValue(profile.language);
      await expect(confirmation.getByTestId("story-focus-select")).toHaveValue(profile.focus);

      const section = profile.focus === "write" ? "write" : "ideate";
      await confirmation.getByTestId("begin-button").click();
      await expect(confirmation).toHaveURL(new RegExp(`/app/works/[^/]+/${section}$`));
      const workId = new URL(confirmation.url()).pathname.split("/")[3];
      const created = await context.request.get(`${appUrl}/api/works/${workId}`);
      expect((await created.json()).work).toMatchObject({ premise, language: profile.language, focus: profile.focus });
      const replay = await context.request.post(`${appUrl}/api/works`, { data: { resumeId, premise, language: profile.language, focus: profile.focus } });
      expect(replay.status()).toBe(200);
      expect((await replay.json()).work.id).toBe(workId);
      await confirmation.goto(resume.href);
      await expect(confirmation.getByTestId("work-card")).toHaveCount(1);

      await confirmation.route("**/api/works", (route) => route.fulfill({ status: 503, json: { error: { code: "SERVICE_UNAVAILABLE" } } }));
      await confirmation.reload();
      await expect(confirmation.getByTestId("library-error")).toBeVisible();
      await expect(confirmation.getByTestId("library-empty")).toHaveCount(0);
      await confirmation.unroute("**/api/works");
      await confirmation.getByTestId("library-retry").click();
      await expect(confirmation.getByTestId("work-card")).toHaveCount(1);

      const olderLogin = await otherContext.request.post(`${appUrl}/api/auth/login`, { data: { email, password: oldPassword } });
      expect(olderLogin.ok()).toBe(true);
      expect((await context.request.post(`${appUrl}/api/auth/logout`)).ok()).toBe(true);
      const recoveryNext = "/app/?from=recovery";
      await page.goto(`${appUrl}/account/?${new URLSearchParams({ locale: profile.locale, next: recoveryNext })}`);
      await expect(page.locator("#account-title")).toHaveText(profile.heading);
      await page.locator("#forgot-password").click();
      await page.locator("#email").fill(email);
      const recoveryRequest = page.waitForResponse((response) => response.url().endsWith("/api/auth/recover"));
      await page.locator("#submit").click();
      expect((await recoveryRequest).ok()).toBe(true);
      expect(mail.get(email)).toContain("flow=recovery");

      const passwordReset = await context.newPage();
      await passwordReset.goto(mail.get(email));
      await expect(passwordReset.locator("#account-title")).toHaveText(profile.resetTitle);
      expect(new URL(passwordReset.url()).searchParams.has("code")).toBe(false);
      const recoveryCookies = await context.cookies();
      expect(recoveryCookies.find((cookie) => cookie.name === "sumitale-reset")?.httpOnly).toBe(true);
      await passwordReset.locator("#password").fill(newPassword);
      await passwordReset.locator("#password-confirmation").fill(newPassword);
      await passwordReset.locator("#submit").click();
      await expect(passwordReset).toHaveURL(appUrl + recoveryNext);
      await expect(passwordReset.getByTestId("work-card")).toHaveCount(1);
      await expect(passwordReset.getByTestId("work-card")).toHaveAttribute("data-work-id", workId);
      expect((await otherContext.request.get(`${appUrl}/api/works`)).status()).toBe(401);
      expect((await otherContext.request.post(`${appUrl}/api/auth/login`, { data: { email, password: oldPassword } })).status()).toBe(401);
      expect((await otherContext.request.post(`${appUrl}/api/auth/login`, { data: { email, password: newPassword } })).ok()).toBe(true);

      const reused = await originalFetch(`${appUrl}/api/auth/reset`, { method: "POST", headers: {
        "Content-Type": "application/json", Cookie: recoveryCookies.map(({ name, value }) => `${name}=${value}`).join("; ")
      }, body: JSON.stringify({ password: oldPassword }) });
      expect(reused.status).toBe(400);
      expect((await reused.json()).error.code).toBe("ACCOUNT_RECOVERY_EXPIRED");

      if (profile.locale === "en") {
        const key = "novel-studio:pending-home-action";
        const draft = { premise: "A draft saved before the account update.", language: "en", focus: "shape" };
        await passwordReset.evaluate(({ key, draft }) => sessionStorage.setItem(key, JSON.stringify({ type: "create", draft })), { key, draft });
        await passwordReset.goto(`${appUrl}/app/?resume=1`);
        await expect(passwordReset).toHaveURL(/\/app\/works\/[^/]+\/ideate$/);
        const legacyWorkId = new URL(passwordReset.url()).pathname.split("/")[3];
        expect(legacyWorkId).not.toBe(workId);
        const resumedLegacy = await context.request.get(`${appUrl}/api/works/${legacyWorkId}`);
        expect((await resumedLegacy.json()).work).toMatchObject(draft);
        expect(await passwordReset.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
      }
    } finally {
      await otherContext.close();
      await context.close();
    }
  });
}
