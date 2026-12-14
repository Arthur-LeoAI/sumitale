import type { NewWork, StoryLanguage } from "./api";
import { storageKey } from "./brand";
import { isUiLocale } from "./i18n";

const LEGACY_HOME_ACTION = storageKey("pending-home-action");
const PENDING_HOME_ACTION = `${LEGACY_HOME_ACTION}:`;
const LEGACY_RESUME_ID = storageKey("pending-home-migration");
const RESUME_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_AGE = 60 * 60 * 1000;

export type HomeAction = { type: "create"; draft: NewWork }
  | { type: "sample"; language: StoryLanguage }
  | { type: "import" };

type HomeContinuation = { id: string; action: HomeAction };

function pruneHomeActions(storage: Storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (!key?.startsWith(PENDING_HOME_ACTION)) continue;
    let expiresAt: unknown;
    try { expiresAt = JSON.parse(storage.getItem(key) ?? "null")?.expiresAt; } catch { /* Invalid record. */ }
    if (typeof expiresAt !== "number" || expiresAt <= Date.now()) storage.removeItem(key);
  }
}

export function rememberHomeAction(action: HomeAction): string {
  const id = crypto.randomUUID();
  const key = PENDING_HOME_ACTION + id;
  const record = JSON.stringify({ action, expiresAt: Date.now() + MAX_AGE });
  try {
    pruneHomeActions(localStorage);
    localStorage.setItem(key, record);
  } catch {
    try { sessionStorage.setItem(key, record); } catch { /* The same-tab fallback is optional. */ }
  }
  return id;
}

function parseHomeAction(action: unknown): HomeAction | null {
  if (!action || typeof action !== "object") return null;
  const { type, draft, language } = action as { type?: string; draft?: Partial<NewWork>; language?: string };
  if (type === "import") return { type };
  if (type === "sample" && isUiLocale(language)) return { type, language };
  if (type === "create" && typeof draft?.premise === "string" && isUiLocale(draft.language) && (draft.focus === "write" || draft.focus === "shape")) {
    return { type, draft: { premise: draft.premise.slice(0, 500), language: draft.language, focus: draft.focus } };
  }
  return null;
}

export function readHomeAction(id: string | null): HomeContinuation | null {
  try { pruneHomeActions(localStorage); } catch { /* Storage is optional. */ }
  if (id === "1") {
    // A confirmation email sent before the upgrade still returns to resume=1.
    try {
      const action = parseHomeAction(JSON.parse(sessionStorage.getItem(LEGACY_HOME_ACTION) ?? "null"));
      if (!action) return null;
      const legacyId = sessionStorage.getItem(LEGACY_RESUME_ID);
      const id = legacyId && RESUME_ID.test(legacyId) ? legacyId : crypto.randomUUID();
      sessionStorage.setItem(LEGACY_RESUME_ID, id);
      return { id, action };
    } catch { return null; }
  }
  if (!id || !RESUME_ID.test(id)) return null;
  const key = PENDING_HOME_ACTION + id;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key); } catch { /* Try same-tab storage below. */ }
  try {
    raw ??= sessionStorage.getItem(key);
    const record = raw && JSON.parse(raw);
    if (typeof record?.expiresAt !== "number" || record.expiresAt <= Date.now()) return null;
    const action = parseHomeAction(record.action);
    if (action) return { id, action };
  } catch { /* Missing, disabled or invalid browser storage. */ }
  return null;
}

export function forgetHomeAction(id: string) {
  if (!RESUME_ID.test(id)) return;
  const key = PENDING_HOME_ACTION + id;
  try { localStorage.removeItem(key); } catch { /* Storage is optional. */ }
  try {
    sessionStorage.removeItem(key);
    if (sessionStorage.getItem(LEGACY_RESUME_ID) === id) {
      sessionStorage.removeItem(LEGACY_HOME_ACTION);
      sessionStorage.removeItem(LEGACY_RESUME_ID);
    }
  } catch { /* Storage is optional. */ }
}
