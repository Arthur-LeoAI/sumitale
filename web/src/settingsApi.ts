import { request, requestResponse } from "./api";

export interface ProviderStatus {
  provider: string;
  label: string;
  hasApiKey: boolean;
  available?: boolean;
  model?: string;
  message?: string;
  code?: string;
  params?: Record<string, unknown>;
  checkedAt?: string;
}

export interface AiConfig {
  provider: string;
  providerLabel: string;
  model: string;
  configured: boolean;
  /** "test" when the server runs with the built-in test AI. */
  statusProvider: string;
  providerStatuses: ProviderStatus[];
}

export interface ModelChoice {
  provider: string;
  providerLabel: string;
  id: string;
}

export interface ConnectionResult {
  ok: boolean;
  provider: string;
  model: string;
  code?: string;
  params?: Record<string, unknown>;
  message?: string;
}

interface UsageDay {
  day: string;
  settledTokens: number;
  reservedTokens: number;
  unknownCalls: number;
}

export interface Usage {
  dailyTokenLimit: number;
  today: UsageDay;
  history: UsageDay[];
  unassigned: UsageDay;
}

export interface TaskSummary {
  id: string;
  workId: string;
  status: string;
  createdAt: string;
  errorCode?: string;
  errorParams?: Record<string, unknown>;
  message?: string;
  draft?: string;
  result?: { text?: string };
  input?: { mode?: string; kind?: string };
}

export interface BackupStatus {
  intervalHours: number;
  retention: number;
  count: number;
  lastBackup: { name: string; createdAt: string } | null;
}

export interface MissingBackupFiles {
  historyIds: string[];
  imageNames: string[];
}

const post = (data: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(data) });

export const settingsApi = {
  config: () => request<{ config: AiConfig }>("/api/ai/config"),
  models: () => request<{ models: ModelChoice[]; errors: Array<{ provider: string; errorCode?: string; errorParams?: Record<string, unknown> }> }>("/api/ai/models"),
  /** Chooses the writing model. API keys are never sent from here; the server's environment holds them. */
  chooseModel: (provider: string, model: string) => request<{ config: AiConfig }>("/api/ai/config", post({ provider, model })),
  test: (provider?: string) => request<ConnectionResult>("/api/ai/test", post(provider ? { provider } : {})),
  usage: () => request<Usage>("/api/usage"),
  tasks: () => request<{ tasks: TaskSummary[] }>("/api/tasks"),
  backupStatus: () => request<{ automatic: BackupStatus }>("/api/backup/status"),
  backupFile: (name: string) => `/api/backup/files/${encodeURIComponent(name)}`,
  downloadBackup: (allowMissing: boolean) => requestResponse(allowMissing ? "/api/backup?allowMissing=1" : "/api/backup"),
  restore: (backup: unknown) => request<{ ok: boolean; previousBackup: string; previousBackupMissing?: MissingBackupFiles }>("/api/backup/restore", post(backup))
};
