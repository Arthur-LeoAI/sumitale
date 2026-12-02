import type { NewWork, StoryLanguage } from "./api";
import { storageKey } from "./brand";
import { isUiLocale } from "./i18n";

const PENDING_HOME_ACTION = storageKey("pending-home-action");

export type HomeAction = { type: "create"; draft: NewWork }
  | { type: "sample"; language: StoryLanguage }
  | { type: "import" };

export function rememberHomeAction(action: HomeAction) {
  try { sessionStorage.setItem(PENDING_HOME_ACTION, JSON.stringify(action)); } catch { /* Storage is optional. */ }
}

export function readHomeAction(consume = false): HomeAction | null {
  try {
    const raw = sessionStorage.getItem(PENDING_HOME_ACTION);
    if (consume) sessionStorage.removeItem(PENDING_HOME_ACTION);
    const action = raw && JSON.parse(raw);
    if (!action) return null;
    if (action.type === "import") return { type: "import" };
    if (action.type === "sample" && isUiLocale(action.language)) return { type: "sample", language: action.language };
    const draft = action.draft;
    if (action.type === "create" && typeof draft?.premise === "string" && isUiLocale(draft.language) && ["write", "shape"].includes(draft.focus)) {
      return { type: "create", draft: { premise: draft.premise.slice(0, 500), language: draft.language, focus: draft.focus } };
    }
  } catch { /* Missing, disabled or invalid browser storage. */ }
  return null;
}
