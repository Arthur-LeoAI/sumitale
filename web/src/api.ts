import type { TFunction } from "i18next";
import type { Theme } from "./theme";
import type { UiLocale } from "./i18n";

// Errors from the server arrive as { error: { code, message, params } }.
// The UI shows t(`errors.${code}`); `message` is only an English fallback.
export class ApiError extends Error {
  readonly code: string;
  readonly params: Record<string, unknown>;
  readonly status: number;

  constructor(status: number, code: string, message: string, params: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

export function signInUrl(next = "/app/", locale = document.documentElement.lang) {
  return `/account/?${new URLSearchParams({ next, locale })}`;
}

export async function requestResponse(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init.headers } });
  } catch (cause) {
    throw new ApiError(0, "NETWORK_UNREACHABLE", cause instanceof Error ? cause.message : "Network error");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = body?.error ?? {};
    if (response.status === 401 && error.code === "AUTH_REQUIRED") {
      window.location.assign(signInUrl(window.location.pathname + window.location.search + window.location.hash));
    }
    throw new ApiError(response.status, error.code ?? "INTERNAL_ERROR", error.message ?? `HTTP ${response.status}`, error.params ?? {});
  }
  return response;
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await requestResponse(path, init);
  return await response.json().catch(() => ({})) as T;
}

export function errorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    return t(`errors.${error.code}`, { ...error.params, defaultValue: error.message });
  }
  return t("errors.INTERNAL_ERROR");
}

export interface Preferences {
  uiLocale: UiLocale;
  theme: Theme;
  /** When the first-run welcome was finished or skipped; null before. */
  welcomedAt: string | null;
  updatedAt: string | null;
}

export interface Session {
  user: { id: string; kind: string; displayName: string };
  brand: { codename: string };
  preferences: Preferences;
}

// The language a story is written in; independent of the interface language.
export type StoryLanguage = "en" | "zh-CN";
export type StoryFocus = "shape" | "write";

export interface WorkSummary {
  id: string;
  title: string;
  language: StoryLanguage;
  focus: StoryFocus;
  genre: string;
  premise: string;
  /** Free-text story material, keyed by field (see ARTIFACT_FIELDS). */
  storyBible: Record<string, string>;
  updatedAt: string;
  lastEditedChapter: { id: string; title: string; number: number } | null;
  stats: { wordCount: number; wordUnit: "words" | "characters"; chapterCount: number };
}

export interface NewWork {
  premise: string;
  language: StoryLanguage;
  focus: StoryFocus;
}

export const api = {
  session: () => request<Session>("/api/session"),
  updatePreferences: (patch: Partial<Pick<Preferences, "uiLocale" | "theme">> & { welcomed?: true }) =>
    request<{ preferences: Preferences }>("/api/me/preferences", { method: "PATCH", body: JSON.stringify(patch) }),
  listWorks: () => request<{ works: WorkSummary[] }>("/api/works"),
  createWork: (work: NewWork, resumeId?: string) => request<{ work: { id: string } }>("/api/works", { method: "POST", body: JSON.stringify({ ...work, resumeId }) })
};
