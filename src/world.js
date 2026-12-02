"use strict";
const { appError } = require("./errors");

// The writer's free-form description lives on the story as `work.world`.
// Older stories may have two fragments from the original sentence template.

const WORLD_FIELDS = ["what", "here"];
const MAX_FIELD = 500;
const MAX_TEXT = 2000;

const clean = (value) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, MAX_FIELD) : "");

function normalizeWorld(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    what: clean(source.what),
    here: clean(source.here),
    ...(typeof source.text === "string" ? { text: source.text.slice(0, MAX_TEXT) } : {}),
    revision: Number.isInteger(source.revision) && source.revision > 0 ? source.revision : 0,
    updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : ""
  };
}

function worldText({ text, what, here }, language) {
  if (text !== undefined) return text;
  if (!what && !here) return "";
  if (language === "en") {
    return [what && `A world ${what}`, here && `in which ${here}`].filter(Boolean).join(", ") + ".";
  }
  return [what && `一个${what}的世界`, here && `在这里${here}`].filter(Boolean).join("，") + "。";
}

function publicWorld(work) {
  const world = normalizeWorld(work?.world);
  return { ...world, text: worldText(world, work?.language) };
}

/** Saves the description against the revision it was read at. */
function updateWorld(work, body, now) {
  const current = normalizeWorld(work.world);
  const freeForm = typeof body?.text === "string";
  if (!freeForm && (body?.text !== undefined || !body?.lines || typeof body.lines !== "object")) throw appError("BAD_REQUEST");
  // A client using the old form must reload before changing a free-form note.
  if (body.baseRevision !== current.revision || (!freeForm && current.text !== undefined)) throw appError("REVISION_CONFLICT");
  const changes = freeForm
    ? { text: body.text }
    : Object.fromEntries(WORLD_FIELDS.filter((key) => body.lines[key] !== undefined).map((key) => [key, body.lines[key]]));
  const next = normalizeWorld({ ...current, ...changes });
  next.revision = current.revision + 1;
  next.updatedAt = now;
  work.world = next;
  return next;
}

module.exports = { normalizeWorld, publicWorld, updateWorld };
