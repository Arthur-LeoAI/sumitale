const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const listen = async server => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const close = async server => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
const usage = { input_tokens: 18, output_tokens: 5, total_tokens: 23 };
let providerCalls = 0;
let respond;
let appUrl;
let app;
let provider;
let directory;
const writeEvent = (response, type, value) => response.write(`event: ${type}\r\ndata: ${JSON.stringify({ type, ...value })}\r\n\r\n`);

test.before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-chat-usage-"));
  process.env.DATA_FILE = path.join(directory, "db.json");
  process.env.ENV_FILE = path.join(directory, ".env");
  process.env.AI_PROVIDER = "openai";
  process.env.OPENAI_API_KEY = "local-fixture-key";
  delete process.env.MOTAI_TEST_AI;
  delete process.env.NOVEL_STUDIO_TEST_AI;
  provider = http.createServer(async (request, response) => {
    assert.ok(["/v1/responses", "/v1/chat/completions"].includes(request.url));
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    providerCalls++;
    response.writeHead(200, { "Content-Type": body.stream ? "text/event-stream" : "application/json" });
    respond(response, body);
  });
  process.env.OPENAI_BASE_URL = `${await listen(provider)}/v1`;
  app = require("../server").createAppServer();
  appUrl = await listen(app);
});

test.after(async () => {
  await Promise.all([close(app), close(provider)]);
  await fs.rm(directory, { recursive: true, force: true });
});

async function call(pathname, body, signal) {
  return fetch(appUrl + pathname, body === undefined ? { signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal
  });
}

async function story() {
  const { work } = await (await call("/api/works", { title: "The night ferry" })).json();
  const workPath = `/api/works/${work.id}`;
  const { activeChatId } = await (await call(`${workPath}/chats`)).json();
  return {
    work,
    chat: () => call(`${workPath}/chats`).then(response => response.json()).then(data => data.chats[0]),
    meter: () => call(`/api/usage?workId=${work.id}`).then(response => response.json()),
    send: (body, signal) => call(`${workPath}/chats/${activeChatId}/messages/stream`, body, signal)
  };
}

async function events(response) {
  assert.equal(response.status, 200);
  return (await response.text()).trim().split("\n\n").map(block => {
    const [label, data] = block.split("\n");
    return { type: label.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

function completed(response) {
  writeEvent(response, "response.output_text.delta", { delta: "The ferry crossed at dusk." });
  writeEvent(response, "response.completed", { response: { status: "completed", id: "local-complete", model: "local-model", usage } });
  response.end();
}

test("a completed stream creates one settled entry and bills it on the Shanghai day it started", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-05T15:59:58Z") });
  const { meter, send } = await story();
  const before = providerCalls;
  respond = response => {
    t.mock.timers.tick(4000);
    completed(response);
  };
  const received = await events(await send({ content: "What happens at dusk?", requestId: randomUUID() }));
  assert.deepEqual(received.map(event => event.type), ["meta", "delta", "done"]);
  assert.equal(providerCalls - before, 1);
  const ledger = await meter();
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].day, "2026-03-05");
  assert.equal(ledger.entries[0].responseId, "local-complete");
  assert.equal(ledger.entries[0].totalTokens, 23);
  assert.deepEqual(ledger.today, { day: "2026-03-06", settledTokens: 0, reservedTokens: 0, unknownCalls: 0 });
  assert.deepEqual(ledger.history, [{ day: "2026-03-05", settledTokens: 23, reservedTokens: 0, unknownCalls: 0 }]);
});

test("failed and truncated 200 streams preserve partial replies and unknown usage", async () => {
  for (const ending of ["response.failed", "response.incomplete", null]) {
    const { chat, meter, send } = await story();
    respond = response => {
      writeEvent(response, "response.output_text.delta", { delta: "An unfinished thought" });
      if (ending) writeEvent(response, ending, { response: { status: ending.split(".")[1] } });
      response.end();
    };
    const received = await events(await send({ content: "What happens next?", requestId: randomUUID() }));
    assert.deepEqual(received.map(event => event.type), ["meta", "delta", "error"]);
    assert.equal(received.at(-1).data.partialMessage.content, "An unfinished thought");
    assert.equal((await chat()).messages.at(-1).status, "interrupted");
    const ledger = await meter();
    assert.equal(ledger.entries.length, 1);
    assert.equal(ledger.entries[0].totalTokens, undefined);
    assert.equal(ledger.today.unknownCalls, 1);
    assert.ok(ledger.today.reservedTokens > 0);
  }
});

test("a duplicate in flight makes no second provider call; retrying the saved turn works", async () => {
  const { chat, meter, send } = await story();
  let upstream;
  let ready;
  const waiting = new Promise(resolve => { ready = resolve; });
  respond = response => { upstream = response; ready(); };
  const requestId = randomUUID();
  const before = providerCalls;
  const original = send({ content: "Answer just once.", requestId });
  try {
    await waiting;
    const duplicate = await send({ content: "Answer just once.", requestId });
    assert.equal(duplicate.status, 409);
    assert.equal(providerCalls - before, 1);
    const anotherTurn = await send({ content: "Another window writes at the same time.", requestId: randomUUID() });
    assert.equal(anotherTurn.status, 409);
    upstream.end();
    const first = await events(await original);
    assert.equal(first.at(-1).type, "error");
    const savedId = first[0].data.userMessageId;
    respond = completed;
    const retry = await events(await send({ retryOf: savedId, requestId: randomUUID() }));
    assert.equal(retry.at(-1).type, "done");
    assert.equal((await chat()).messages.filter(message => message.role === "user").length, 1);
    assert.equal((await meter()).entries.length, 2);
  } finally {
    upstream?.end();
  }
});

test("stopping a stream keeps deltas and never settles the charge at zero without evidence", async () => {
  const { chat, meter, send } = await story();
  const controller = new AbortController();
  respond = response => writeEvent(response, "response.output_text.delta", { delta: "Stopped but still here" });
  const response = await send({ content: "Start a reply.", requestId: randomUUID() }, controller.signal);
  const reader = response.body.getReader();
  let output = "";
  try {
    while (!output.includes("Stopped but still here")) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      output += new TextDecoder().decode(value);
    }
  } finally {
    controller.abort();
  }
  let stored;
  for (let attempt = 0; attempt < 30; attempt++) {
    stored = (await chat()).messages.at(-1);
    if (stored?.role === "assistant") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(stored.content, "Stopped but still here");
  assert.equal(stored.status, "interrupted");
  const ledger = await meter();
  assert.equal(ledger.entries[0].totalTokens, undefined);
  assert.ok(ledger.today.reservedTokens > 0);
});

test("the Chat Completions terminal event settles usage, while a length stop leaves readable text", async () => {
  process.env.AI_PROVIDER = "deepseek";
  process.env.DEEPSEEK_API_KEY = "local-fixture-key";
  try {
    for (const finish_reason of ["stop", "length"]) {
      const { chat, meter, send } = await story();
      respond = (response, body) => {
        assert.deepEqual(body.stream_options, { include_usage: true });
        writeEvent(response, "message", { id: "local-chat", choices: [{ delta: { content: "Some ink remained." }, finish_reason }] });
        writeEvent(response, "message", { id: "local-chat", choices: [], usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } });
        response.end("data: [DONE]\r\n\r\n");
      };
      const received = await events(await send({ content: "Describe the ink.", requestId: randomUUID() }));
      assert.equal(received.at(-1).type, finish_reason === "stop" ? "done" : "error");
      assert.equal((await chat()).messages.at(-1).content, "Some ink remained.");
      const ledger = await meter();
      assert.equal(ledger.entries[0].responseId, "local-chat");
      assert.equal(ledger.today.settledTokens, 14);
      assert.equal(ledger.today.reservedTokens, 0);
    }
  } finally {
    process.env.AI_PROVIDER = "openai";
    delete process.env.DEEPSEEK_API_KEY;
  }
});

test("ordinary and streamed replies reserve the same budget and cannot reuse a request ID", async () => {
  const { createJsonStore } = require("../src/storage");
  const store = createJsonStore(process.env.DATA_FILE);
  await store.transactRecords("usage", records => { records.length = 0; });
  const { meter, send, work } = await story();
  const write = { workId: work.id, chapterId: work.chapters[0].id, mode: "title", requestId: randomUUID() };
  respond = response => response.end(JSON.stringify({ id: "local-title", output_text: "Ink at Dusk", usage }));
  const before = providerCalls;
  const title = await call("/api/ai/write", write);
  assert.equal(title.status, 200);
  assert.equal(providerCalls - before, 1);
  const duplicate = await call("/api/ai/write", write);
  assert.equal(duplicate.status, 409);
  assert.equal(providerCalls - before, 1);
  let ledger = await meter();
  assert.equal(ledger.today.settledTokens, 23);

  // The text estimate fits by itself. The ordinary call consumed enough of the
  // shared allowance that the streamed request cannot start.
  respond = completed;
  const reported = await events(await send({ content: "Measure this next call.", requestId: randomUUID() }));
  assert.equal(reported.at(-1).type, "done");
  ledger = await meter();
  const streamReserve = ledger.entries.find(entry => entry.stage === "conversation").reserved;
  const next = await story();
  await store.transactDocument("settings", "dailyTokenLimit", () => streamReserve + 23);
  const limited = await events(await next.send({ content: "Measure this next call.", requestId: randomUUID() }));
  assert.equal(limited.at(-1).data.code, "AI_DAILY_LIMIT_REACHED");
  assert.equal(providerCalls - before, 2);
  await store.transactDocument("settings", "dailyTokenLimit", () => 200000);
});

test("the account quota prevents any provider call", async () => {
  const { send, meter, work } = await story();
  const { createJsonStore } = require("../src/storage");
  const store = createJsonStore(process.env.DATA_FILE);
  await store.transactDocument("settings", "dailyTokenLimit", () => 1);
  const before = providerCalls;
  respond = completed;
  const received = await events(await send({ content: "Does this fit the limit?", requestId: randomUUID() }));
  assert.equal(received.at(-1).data.code, "AI_DAILY_LIMIT_REACHED");
  assert.equal(providerCalls, before);
  const ledger = await meter();
  assert.equal(ledger.entries.filter(entry => entry.workId === work.id).length, 0);
  assert.equal(ledger.dailyTokenLimit, 1);
});
