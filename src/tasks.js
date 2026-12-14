"use strict";
const { AsyncLocalStorage } = require("node:async_hooks");
const { isDeepStrictEqual } = require("node:util");
const { createId } = require("./domain");
const { appError, toErrorResponse } = require("./errors");

const taskContext = new AsyncLocalStorage();
const terminal = new Set(["completed", "failed", "cancelled", "interrupted"]);
const LEASE_MS = 30_000;
const POLL_MS = 1000;

function taskError(error) {
  const { status, body } = toErrorResponse(error);
  return { message: body.error.message, errorCode: body.error.code, errorParams: body.error.params, errorStatus: status };
}

function publicTask(task) {
  if (!task) return task;
  const { lease, ...data } = task;
  return data;
}

function inProgress(task) {
  return task.status !== "queued" && !terminal.has(task.status);
}

function interruption(task, time) {
  if (!inProgress(task)) return "";
  if (!task.lease?.token || !Number.isFinite(task.lease.expiresAt)) return "TASK_INTERRUPTED_BY_RESTART";
  return task.lease.expiresAt <= time ? "TASK_LEASE_EXPIRED" : "";
}

function setTask(task, values, time) {
  Object.assign(task, values, { updatedAt: new Date(time).toISOString() });
  if (terminal.has(task.status)) delete task.lease;
}

function markInterrupted(task, time) {
  const code = interruption(task, time);
  if (code) setTask(task, { status: "interrupted", ...taskError(appError(code)) }, time);
}

function readyToClaim(tasks, time) {
  return tasks.some(task => task.status === "queued") && !tasks.some(task => inProgress(task) && !interruption(task, time));
}

function ownsTask(record, claimed, time) {
  return Boolean(record && inProgress(record) && record.lease?.token === claimed.lease.token && record.lease.expiresAt > time);
}

function createTaskService(store, execute, { now = Date.now, leaseMs = LEASE_MS, pollMs = POLL_MS } = {}) {
  let running = false;
  let wakeRequested = false;
  const controllers = new Map();

  async function readQueue() {
    let records = await store.readRecords("tasks");
    const time = now();
    if (records.some(task => interruption(task, time))) {
      records = await store.transactRecords("tasks", tasks => {
        const currentTime = now();
        for (const task of tasks) markInterrupted(task, currentTime);
        return tasks;
      });
    }
    if (readyToClaim(records, now())) wake();
    return records;
  }

  async function claim() {
    if (!readyToClaim(await store.readRecords("tasks"), now())) return null;
    return store.transactRecords("tasks", tasks => {
      const time = now();
      for (const task of tasks) markInterrupted(task, time);
      if (!readyToClaim(tasks, time)) return null;
      const next = tasks.find(task => task.status === "queued");
      setTask(next, { status: "generating", lease: { token: createId("lease"), expiresAt: time + leaseMs } }, time);
      return next;
    });
  }

  async function updateOwned(claimed, values) {
    return store.transactRecords("tasks", tasks => {
      const record = tasks.find(task => task.id === claimed.id);
      const time = now();
      if (record) markInterrupted(record, time);
      if (!ownsTask(record, claimed, time)) return { record, saved: false };
      if (values) setTask(record, values, time);
      if (record.lease) record.lease.expiresAt = time + leaseMs;
      return { record, saved: true };
    });
  }

  async function run(claimed) {
    const controller = new AbortController();
    controllers.set(claimed.id, controller);
    let expiresAt = claimed.lease.expiresAt;
    let done = false;
    let timer;

    function taskFailure(record) {
      const code = record?.status === "cancelled" ? "TASK_CANCELLED" : "TASK_LEASE_EXPIRED";
      const error = appError(code);
      controller.abort(error);
      return error;
    }

    function observe() {
      timer = setTimeout(async () => {
        try {
          const record = (await store.readRecords("tasks")).find(task => task.id === claimed.id);
          if (done) return;
          const time = now();
          if (ownsTask(record, claimed, time) && record.lease.expiresAt - time > leaseMs / 2) {
            expiresAt = Math.max(expiresAt, record.lease.expiresAt);
            return;
          }
          // A progress update may already have renewed the lease since the read.
          const renewed = await updateOwned(claimed);
          if (renewed.saved) expiresAt = Math.max(expiresAt, renewed.record.lease.expiresAt);
          else if (!done) taskFailure(renewed.record);
        } catch {
          if (!done && now() >= expiresAt) taskFailure();
        } finally {
          if (!done && !controller.signal.aborted) observe();
        }
      }, pollMs).unref();
    }

    const context = {
      taskId: claimed.id, workId: claimed.workId, stage: "generation", signal: controller.signal,
      async update(values) {
        controller.signal.throwIfAborted();
        const change = await updateOwned(claimed, values);
        if (!change.saved) throw taskFailure(change.record);
        expiresAt = Math.max(expiresAt, change.record.lease.expiresAt);
        return publicTask(change.record);
      },
      guard: {
        id: claimed.id,
        check(record) {
          controller.signal.throwIfAborted();
          if (!ownsTask(record, claimed, now())) throw taskFailure(record);
        }
      }
    };
    observe();
    try {
      const result = await taskContext.run(context, () => execute(claimed.input));
      controller.signal.throwIfAborted();
      await updateOwned(claimed, { status: "completed", result });
    } catch (error) {
      if (!controller.signal.aborted) await updateOwned(claimed, { status: "failed", ...taskError(error) });
    } finally {
      done = true;
      clearTimeout(timer);
      controllers.delete(claimed.id);
    }
  }

  async function pump() {
    running = true;
    try {
      do {
        wakeRequested = false;
        const next = await claim();
        if (next) {
          await run(next);
          wakeRequested = true;
        }
      } while (wakeRequested);
    } catch (error) {
      console.warn("The background task queue could not be updated.", error.code || error.name);
    } finally {
      running = false;
    }
  }

  function wake() {
    wakeRequested = true;
    if (!running) void pump();
  }

  async function init() {
    await readQueue();
  }

  async function create(input) {
    if (typeof input.requestId !== "string" || !input.requestId || input.requestId.length > 120) throw appError("REQUEST_ID_REQUIRED");
    const task = await store.transactRecords("tasks", tasks => {
      const time = now();
      for (const record of tasks) markInterrupted(record, time);
      const prior = tasks.find(record => record.requestId === input.requestId);
      if (prior) {
        if (!isDeepStrictEqual(prior.input, input)) throw appError("REQUEST_ID_REUSED");
        return prior;
      }
      const timestamp = new Date(time).toISOString();
      const queued = { id: createId("task"), requestId: input.requestId, workId: input.workId, chapterId: input.chapterId, status: "queued", input, createdAt: timestamp, updatedAt: timestamp, draft: "" };
      tasks.push(queued);
      return queued;
    });
    wake();
    return publicTask(task);
  }

  async function cancel(id) {
    const task = await store.transactRecords("tasks", tasks => {
      const record = tasks.find(candidate => candidate.id === id);
      if (!record) return record;
      const time = now();
      markInterrupted(record, time);
      if (!terminal.has(record.status)) setTask(record, { status: "cancelled", ...taskError(appError("TASK_CANCELLED")) }, time);
      return record;
    });
    if (task?.status === "cancelled") controllers.get(id)?.abort(appError("TASK_CANCELLED"));
    wake();
    return publicTask(task);
  }

  async function get(id) {
    const records = await readQueue();
    return publicTask(records.find(task => task.id === id));
  }

  async function list(workId) {
    const records = await readQueue();
    return records.filter(task => !workId || task.workId === workId).slice(-100).reverse().map(publicTask);
  }

  async function wait(id) {
    while (true) {
      const task = await get(id);
      if (!task) throw appError("TASK_NOT_FOUND");
      if (terminal.has(task.status)) {
        if (task.status !== "completed") throw appError(task.errorCode || "TASK_NOT_COMPLETED", task.errorParams, { status: task.errorStatus || 409 });
        return task.result;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  return { init, create, get, list, cancel, wait };
}

module.exports = { createTaskService, taskContext };
