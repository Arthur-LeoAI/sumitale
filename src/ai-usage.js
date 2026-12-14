"use strict";

const { createId, nowIso } = require("./domain");
const { appError } = require("./errors");

const DEFAULT_DAILY_TOKEN_LIMIT = 200000;
const SHANGHAI_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });
const dayOf = (date = new Date()) => SHANGHAI_DAY.format(date);
const dailyLimit = async (store) => (await store.readDocument("settings", "dailyTokenLimit")) ?? DEFAULT_DAILY_TOKEN_LIMIT;
const tokenCount = (value) => Number.isSafeInteger(value) && value >= 0;

function summarizeDay(day, entries) {
  return entries.reduce((total, entry) => {
    // The old JSON path wrote a bare zero for HTTP failures without usage.
    const legacyEstimatedZero = !entry.requestId && entry.status === "failed" && entry.totalTokens === 0
      && !tokenCount(entry.inputTokens) && !tokenCount(entry.outputTokens);
    if (tokenCount(entry.totalTokens) && !legacyEstimatedZero) total.settledTokens += entry.totalTokens;
    else {
      if (tokenCount(entry.reserved)) total.reservedTokens += entry.reserved;
      total.unknownCalls++;
    }
    return total;
  }, { day, settledTokens: 0, reservedTokens: 0, unknownCalls: 0 });
}

function recordedDay(entry) {
  if (typeof entry.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.day)) {
    const parsed = new Date(`${entry.day}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === entry.day) return entry.day;
  }
  if (typeof entry.createdAt !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(entry.createdAt)) return "";
  const date = new Date(entry.createdAt);
  return Number.isNaN(date.getTime()) ? "" : dayOf(date);
}

async function reserveAiUsage(store, { unit, model, reserved, requestId, workId = "", taskId = "", stage = "other" }) {
  const limit = await dailyLimit(store);
  const id = createId("usage");
  let started;
  await store.transactRecords("usage", records => {
    started = Date.now();
    const day = dayOf(new Date(started));
    if (requestId && records.some(record => record.requestId === requestId)) throw appError("AI_REQUEST_ALREADY_HANDLED");
    // Image estimates retain a separate guard until their cost can be counted
    // in the provider's image units. They do not consume the text allowance.
    const today = summarizeDay(day, records.filter(record => recordedDay(record) === day && (record.unit ?? "text") === unit));
    if (today.settledTokens + today.reservedTokens + reserved > limit) throw appError("AI_DAILY_LIMIT_REACHED");
    records.push({ id, requestId: requestId || id, day, unit, workId, taskId, stage, model, reserved, status: "pending", createdAt: nowIso() });
  });

  return async values => store.transactRecords("usage", records => {
    const entry = records.find(record => record.id === id);
    if (entry?.status === "pending") Object.assign(entry, values, { durationMs: Date.now() - started });
  });
}

async function readAiUsage(store, workId) {
  const [records, dailyTokenLimit] = await Promise.all([store.readRecords("usage"), dailyLimit(store)]);
  const entries = records.filter(record => !workId || record.workId === workId);
  const textEntries = entries.filter(record => record.unit !== "image");
  const byDay = new Map();
  for (const entry of textEntries) {
    const date = recordedDay(entry);
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(entry);
  }
  const day = dayOf();
  const today = summarizeDay(day, byDay.get(day) ?? []);
  const history = [...byDay].filter(([date]) => date && date !== day).sort(([a], [b]) => b.localeCompare(a))
    .map(([date, items]) => summarizeDay(date, items));
  const unassigned = summarizeDay("", byDay.get("") ?? []);
  const allText = summarizeDay(day, textEntries);
  return { entries, dailyTokenLimit, today, history, unassigned, totalTokens: allText.settledTokens, unknownCalls: allText.unknownCalls };
}

module.exports = { DEFAULT_DAILY_TOKEN_LIMIT, reserveAiUsage, readAiUsage };
