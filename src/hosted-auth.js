const { createHash, randomBytes } = require("node:crypto");
const { SESSION_SECONDS } = require("./account-store");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const digest = (value) => createHash("sha256").update(value).digest();
const cookieValue = (req, name) => {
  const prefix = `${name}=`;
  const entry = req.headers.cookie?.split(";").map((value) => value.trim()).find((value) => value.startsWith(prefix));
  return entry?.slice(prefix.length);
};
const cookieToken = (req, name) => {
  const token = cookieValue(req, name);
  return TOKEN.test(token ?? "") ? token : null;
};

function workspaceReturnPath(value) {
  if (typeof value !== "string" || value.length > 630 || !value.startsWith("/") || /[\\\x00-\x20\x7f]/.test(value)) return "/app/";
  const origin = "https://sumitale.invalid";
  const url = URL.parse(value, origin);
  if (url?.origin !== origin || !/^\/(app|classic)(?:\/|$)/.test(url.pathname)) return "/app/";
  return url.pathname + url.search + url.hash;
}

const accountPagePath = (next) => `/account/?${new URLSearchParams({ next: workspaceReturnPath(next) })}`;

function createHostedAuth({ store, env, readBody, sendJson }) {
  const supabase = new URL(env.SUPABASE_URL);
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (supabase.protocol !== "https:" || !key?.startsWith("sb_publishable_")) {
    throw new Error("Hosted accounts require SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY");
  }
  const siteOrigin = env.PUBLIC_SITE_URL || env.RENDER_EXTERNAL_URL;
  const siteUrl = siteOrigin ? new URL(siteOrigin) : null;
  const secure = siteUrl?.protocol === "https:" || env.RENDER === "true";
  const cookieName = secure ? "__Host-sumitale" : "sumitale";
  const verifierName = secure ? "__Host-sumitale-confirm" : "sumitale-confirm";
  const returnName = secure ? "__Host-sumitale-return" : "sumitale-return";
  const adminUserId = env.SUMITALE_ADMIN_USER_ID?.trim().toLowerCase() || null;
  if (adminUserId && !UUID.test(adminUserId)) throw new Error("SUMITALE_ADMIN_USER_ID must be a Supabase user UUID");

  function cookie(name, token, seconds) {
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
  }

  async function upstream(route, body) {
    const response = await fetch(new URL(`/auth/v1${route}`, supabase), {
      method: "POST",
      headers: { apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(12000)
    });
    return { status: response.status, data: await response.json().catch(() => ({})) };
  }

  function failure(res, status, message) {
    return sendJson(res, status, { error: { message } });
  }

  function sessionToken(req) { return cookieToken(req, cookieName); }
  async function authenticate(req) {
    const account = await store.findSession(sessionToken(req));
    return account && { ...account, admin: account.id === adminUserId };
  }
  function isCrossOrigin(req, url) {
    return req.headers["sec-fetch-site"] === "cross-site" || (req.headers.origin && req.headers.origin !== (siteUrl?.origin || url.origin));
  }

  async function openSession(req, res, user) {
    if (!UUID.test(user?.id || "") || !user?.email_confirmed_at || typeof user.email !== "string") return false;
    const token = await store.createSession(user);
    if (!token) return false;
    await store.deleteSession(sessionToken(req));
    res.setHeader("Set-Cookie", cookie(cookieName, token, SESSION_SECONDS));
    return true;
  }

  async function callback(req, res, url) {
    const code = url.searchParams.get("code");
    const verifier = cookieToken(req, verifierName);
    const rawReturnPath = cookieValue(req, returnName) || "";
    let next = "/app/";
    try { next = workspaceReturnPath(decodeURIComponent(rawReturnPath)); } catch { /* Malformed cookie. */ }
    let location = `${accountPagePath(next)}&verified=1`;
    if (url.searchParams.has("error")) location = `${accountPagePath(next)}&confirmation=failed`;
    if (code && verifier) {
      try {
        const { status, data } = await upstream("/token?grant_type=pkce", { auth_code: code, code_verifier: verifier });
        if (status === 200 && await openSession(req, res, data.user)) location = next;
      } catch {
        // The email link already verified the address. The writer can sign in normally.
      }
    }
    const cookies = [res.getHeader("Set-Cookie"), cookie(verifierName, "", 0), cookie(returnName, "", 0)].filter(Boolean);
    res.writeHead(303, { "Set-Cookie": cookies, Location: location, "Cache-Control": "no-store" });
    res.end();
  }

  async function handle(req, res, url) {
    res.setHeader("Cache-Control", "no-store");
    const route = url.pathname.slice("/api/auth/".length);
    if (req.method === "GET" && route === "status") {
      const account = await authenticate(req);
      return sendJson(res, 200, { account, redirectTo: workspaceReturnPath(url.searchParams.get("next")) });
    }
    if (req.method === "POST" && (route === "register" || route === "login")) {
      const form = await readBody(req, 4096);
      const email = typeof form?.email === "string" ? form.email.trim().toLowerCase() : "";
      const password = typeof form?.password === "string" ? form.password : "";
      const next = workspaceReturnPath(form?.next);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password || password.length > 256) {
        return failure(res, 400, "请输入有效的邮箱和密码。");
      }
      if (route === "register") {
        if (password.length < 8) return failure(res, 400, "密码至少需要 8 个字符。");
        const verifier = randomBytes(32).toString("base64url");
        const callbackUrl = new URL("/auth/callback", siteUrl?.origin || url.origin);
        const result = await upstream(`/signup?${new URLSearchParams({ redirect_to: callbackUrl.href })}`, {
          email, password, code_challenge: digest(verifier).toString("base64url"), code_challenge_method: "s256"
        });
        if (result.status >= 400 && !["user_already_exists", "email_exists"].includes(result.data.error_code)) {
          return failure(res, result.status === 429 ? 429 : 400, "暂时无法注册或发送确认邮件，请稍后再试。");
        }
        res.setHeader("Set-Cookie", [cookie(verifierName, verifier, 3600), cookie(returnName, encodeURIComponent(next), 3600)]);
        return sendJson(res, 200, { ok: true });
      }
      const { status, data } = await upstream("/token?grant_type=password", { email, password });
      if (status === 429) return failure(res, 429, "尝试次数过多，请稍后再试。");
      if (status >= 500) return failure(res, 503, "登录服务暂时不可用，请稍后再试。");
      if (status !== 200 || !await openSession(req, res, data.user)) {
        return failure(res, 401, "登录失败，请核对邮箱和密码，并确认邮箱已验证。");
      }
      return sendJson(res, 200, { ok: true, redirectTo: next });
    }
    if (req.method === "POST" && route === "logout") {
      await store.deleteSession(sessionToken(req));
      res.setHeader("Set-Cookie", cookie(cookieName, "", 0));
      return sendJson(res, 200, { ok: true });
    }
    const account = await authenticate(req);
    if (!account) return failure(res, 401, "请先登录。");
    if (!account.admin) return failure(res, 403, "此操作需要管理员权限。");
    if (req.method === "GET" && route === "admin/accounts") {
      const offset = Number(url.searchParams.get("offset")) || 0;
      if (!Number.isSafeInteger(offset) || offset < 0) return failure(res, 400, "页码无效。");
      return sendJson(res, 200, await store.listAccounts(offset, adminUserId));
    }
    const target = route.match(/^admin\/accounts\/([^/]+)$/)?.[1];
    if (req.method === "PATCH" && UUID.test(target || "")) {
      if (target.toLowerCase() === adminUserId) return failure(res, 403, "管理员账号无法停用。");
      const form = await readBody(req, 1024);
      if (typeof form?.suspended !== "boolean") return failure(res, 400, "账号状态无效。");
      if (!await store.setSuspended(target, form.suspended)) return failure(res, 404, "账号不存在或无法停用。");
      return sendJson(res, 200, { ok: true });
    }
    return failure(res, 404, "接口不存在。");
  }

  return { authenticate, callback, handle, isCrossOrigin };
}

module.exports = { accountPagePath, createHostedAuth };
