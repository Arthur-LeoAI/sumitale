const { createHash, randomBytes } = require("node:crypto");
const { SESSION_SECONDS } = require("./account-store");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const PROVIDER_CODE = /^[A-Za-z0-9_-]{1,256}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const localeCode = (value) => ["en", "zh-CN"].includes(value) ? value : null;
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

const accountPagePath = (next, locale) => `/account/?${new URLSearchParams({
  next: workspaceReturnPath(next), ...(localeCode(locale) && { locale })
})}`;

function createHostedAuth({ store, env, readBody, sendJson, sendError }) {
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
  const localeName = secure ? "__Host-sumitale-auth-locale" : "sumitale-auth-locale";
  const recoveryVerifierName = secure ? "__Host-sumitale-recover" : "sumitale-recover";
  const recoveryCodeName = secure ? "__Host-sumitale-reset" : "sumitale-reset";
  const recoveryReturnName = secure ? "__Host-sumitale-recovery-return" : "sumitale-recovery-return";
  const adminUserId = env.SUMITALE_ADMIN_USER_ID?.trim().toLowerCase() || null;
  if (adminUserId && !UUID.test(adminUserId)) throw new Error("SUMITALE_ADMIN_USER_ID must be a Supabase user UUID");

  function cookie(name, token, seconds) {
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
  }

  async function upstream(route, body, { method = "POST", accessToken } = {}) {
    try {
      const response = await fetch(new URL(`/auth/v1${route}`, supabase), {
        method,
        headers: { apikey: key, "Content-Type": "application/json", ...(accessToken && { Authorization: `Bearer ${accessToken}` }) },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(12000)
      });
      return { status: response.status, data: await response.json().catch(() => ({})) };
    } catch {
      return { status: 503, data: {} };
    }
  }

  function redirect(res, location, cookies) {
    res.writeHead(303, { "Set-Cookie": cookies.filter(Boolean), Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.end();
  }

  function recoveryProof(req) {
    const verifier = cookieToken(req, recoveryVerifierName);
    const code = cookieValue(req, recoveryCodeName);
    return verifier && PROVIDER_CODE.test(code ?? "") ? { auth_code: code, code_verifier: verifier } : null;
  }

  function returnPath(req, name) {
    try { return workspaceReturnPath(decodeURIComponent(cookieValue(req, name) || "")); }
    catch { return "/app/"; }
  }

  function sessionToken(req) { return cookieToken(req, cookieName); }
  async function authenticate(req) {
    const account = await store.findSession(sessionToken(req));
    return account && { ...account, admin: account.id === adminUserId };
  }
  function isCrossOrigin(req, url) {
    return req.headers["sec-fetch-site"] === "cross-site" || (req.headers.origin && req.headers.origin !== (siteUrl?.origin || url.origin));
  }

  async function openSession(req, res, user, options) {
    if (!UUID.test(user?.id || "") || !user?.email_confirmed_at || typeof user.email !== "string") return false;
    const token = await store.createSession(user, options);
    if (!token) return false;
    await store.deleteSession(sessionToken(req));
    res.setHeader("Set-Cookie", cookie(cookieName, token, SESSION_SECONDS));
    return true;
  }

  async function callback(req, res, url) {
    const code = url.searchParams.get("code");
    const locale = cookieValue(req, localeName);
    if (url.searchParams.get("flow") === "recovery") {
      const ready = cookieToken(req, recoveryVerifierName) && PROVIDER_CODE.test(code ?? "") && !url.searchParams.has("error");
      const page = accountPagePath(returnPath(req, recoveryReturnName), locale);
      return redirect(res, `${page}&${ready ? "reset=1" : "recovery=failed"}`, [cookie(recoveryCodeName, ready ? code : "", ready ? 300 : 0)]);
    }
    const verifier = cookieToken(req, verifierName);
    const next = returnPath(req, returnName);
    const validCode = PROVIDER_CODE.test(code ?? "") && !url.searchParams.has("error");
    let location = `${accountPagePath(next, locale)}&${validCode ? "verified=1" : "confirmation=failed"}`;
    if (validCode && verifier) {
      const { status, data } = await upstream("/token?grant_type=pkce", { auth_code: code, code_verifier: verifier });
      if (status === 200 && await openSession(req, res, data.user)) location = next;
    }
    const cookies = [res.getHeader("Set-Cookie"), cookie(verifierName, "", 0), cookie(returnName, "", 0)].filter(Boolean);
    return redirect(res, location, cookies);
  }

  async function handle(req, res, url) {
    res.setHeader("Cache-Control", "no-store");
    const route = url.pathname.slice("/api/auth/".length);
    if (req.method === "GET" && route === "status") {
      const account = await authenticate(req);
      return sendJson(res, 200, { account, canReset: Boolean(recoveryProof(req)), redirectTo: workspaceReturnPath(url.searchParams.get("next")) });
    }
    if (req.method === "POST" && route === "reset") {
      const proof = recoveryProof(req);
      if (!proof) return sendError(res, "ACCOUNT_RECOVERY_EXPIRED");
      const form = await readBody(req, 4096);
      const password = typeof form?.password === "string" ? form.password : "";
      if (password.length < 8 || password.length > 256) return sendError(res, "ACCOUNT_PASSWORD_LENGTH");

      // Supabase consumes this code on exchange. The browser never receives an
      // access or refresh token, and cannot use the same code to reset again.
      const cleared = [recoveryVerifierName, recoveryCodeName, recoveryReturnName].map((name) => cookie(name, "", 0));
      res.setHeader("Set-Cookie", cleared);
      const { status, data } = await upstream("/token?grant_type=pkce", proof);
      if (status >= 500) return sendError(res, "ACCOUNT_SERVICE_UNAVAILABLE");
      if (status !== 200 || typeof data.access_token !== "string") return sendError(res, "ACCOUNT_RECOVERY_EXPIRED");
      const updated = await upstream("/user", { password }, { method: "PUT", accessToken: data.access_token });
      if (updated.status !== 200) return sendError(res, "ACCOUNT_RESET_FAILED");
      const signedIn = await openSession(req, res, data.user, { replaceAll: true });
      if (signedIn) res.setHeader("Set-Cookie", [res.getHeader("Set-Cookie"), ...cleared]);
      return sendJson(res, 200, { ok: true, ...(signedIn && { redirectTo: returnPath(req, recoveryReturnName) }) });
    }
    if (req.method === "POST" && ["register", "login", "recover"].includes(route)) {
      const form = await readBody(req, 4096);
      const email = typeof form?.email === "string" ? form.email.trim().toLowerCase() : "";
      const password = typeof form?.password === "string" ? form.password : "";
      const next = workspaceReturnPath(form?.next);
      const locale = localeCode(form?.locale);
      if (!EMAIL.test(email) || email.length > 254) return sendError(res, "ACCOUNT_EMAIL_INVALID");
      if (route !== "recover" && (!password || password.length > 256)) return sendError(res, "ACCOUNT_PASSWORD_LENGTH");
      if (route === "register" || route === "recover") {
        if (route === "register" && password.length < 8) return sendError(res, "ACCOUNT_PASSWORD_LENGTH");
        const verifier = randomBytes(32).toString("base64url");
        const callbackUrl = new URL("/auth/callback", siteUrl?.origin || url.origin);
        const recovering = route === "recover";
        if (recovering) callbackUrl.searchParams.set("flow", "recovery");
        const result = await upstream(`/${recovering ? "recover" : "signup"}?${new URLSearchParams({ redirect_to: callbackUrl.href })}`, {
          email, ...(!recovering && { password }), code_challenge: digest(verifier).toString("base64url"), code_challenge_method: "s256"
        });
        if (result.status >= 500) return sendError(res, "ACCOUNT_SERVICE_UNAVAILABLE");
        if (recovering) {
          // Give the same response for an unknown address and an existing account.
          res.setHeader("Set-Cookie", [
            cookie(recoveryVerifierName, verifier, 3600),
            cookie(recoveryCodeName, "", 0),
            cookie(recoveryReturnName, encodeURIComponent(next), 3600),
            ...(locale ? [cookie(localeName, locale, 3600)] : [])
          ]);
          return sendJson(res, 200, { ok: true });
        }
        if (result.status === 429) return sendError(res, "ACCOUNT_RATE_LIMITED");
        if (result.status >= 400 && !["user_already_exists", "email_exists"].includes(result.data.error_code)) return sendError(res, "ACCOUNT_REGISTRATION_FAILED");
        res.setHeader("Set-Cookie", [cookie(verifierName, verifier, 3600), cookie(returnName, encodeURIComponent(next), 3600), ...(locale ? [cookie(localeName, locale, 3600)] : [])]);
        return sendJson(res, 200, { ok: true });
      }
      const { status, data } = await upstream("/token?grant_type=password", { email, password });
      if (status === 429) return sendError(res, "ACCOUNT_RATE_LIMITED");
      if (status >= 500) return sendError(res, "ACCOUNT_SERVICE_UNAVAILABLE");
      if (status !== 200 || !await openSession(req, res, data.user)) {
        return sendError(res, "ACCOUNT_LOGIN_FAILED");
      }
      return sendJson(res, 200, { ok: true, redirectTo: next });
    }
    if (req.method === "POST" && route === "logout") {
      await store.deleteSession(sessionToken(req));
      res.setHeader("Set-Cookie", cookie(cookieName, "", 0));
      return sendJson(res, 200, { ok: true });
    }
    const account = await authenticate(req);
    if (!account) return sendError(res, "AUTH_REQUIRED");
    if (!account.admin) return sendError(res, "FORBIDDEN");
    if (req.method === "GET" && route === "admin/accounts") {
      const offset = Number(url.searchParams.get("offset")) || 0;
      if (!Number.isSafeInteger(offset) || offset < 0) return sendError(res, "BAD_REQUEST");
      return sendJson(res, 200, await store.listAccounts(offset, adminUserId));
    }
    const target = route.match(/^admin\/accounts\/([^/]+)$/)?.[1];
    if (req.method === "PATCH" && UUID.test(target || "")) {
      if (target.toLowerCase() === adminUserId) return sendError(res, "FORBIDDEN");
      const form = await readBody(req, 1024);
      if (typeof form?.suspended !== "boolean") return sendError(res, "BAD_REQUEST");
      if (!await store.setSuspended(target, form.suspended)) return sendError(res, "NOT_FOUND");
      return sendJson(res, 200, { ok: true });
    }
    return sendError(res, "ROUTE_NOT_FOUND");
  }

  return { authenticate, callback, handle, isCrossOrigin };
}

module.exports = { accountPagePath, createHostedAuth };
