const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path');
const { setTimeout: delay } = require("node:timers/promises");
const {createJsonStore}=require('../src/storage'); const {createTaskService, taskContext}=require('../src/tasks');
const { createAccountStore } = require("../src/account-store");
const { createPostgresStore, poolFromEnvironment } = require("../src/postgres-store");
const { startPostgres } = require("./pglite-server");

async function taskStore(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sumitale-task-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createJsonStore(path.join(dir, "db.json"));
  await store.write({ schemaVersion: 5, works: [], tasks: [], usage: [] });
  return store;
}

test("another instance may read a live task without interrupting its owner", { timeout: 5000 }, async (t) => {
  const store = await taskStore(t);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(finish.resolve);
  const writer = createTaskService(store, async () => {
    entered.resolve();
    await finish.promise;
    return { text: "The keeper lit the lamp." };
  });
  const task = await writer.create({ requestId: "live-owner", workId: "story" });
  await entered.promise;
  const reader = createTaskService(store, async () => assert.fail("the reader cannot execute a claimed task"));
  assert.equal((await reader.get(task.id)).status, "generating");
  assert.equal((await reader.list("story"))[0].status, "generating");
  finish.resolve();
  assert.deepEqual(await reader.wait(task.id), { text: "The keeper lit the lamp." });
});

test("two workers atomically claim a duplicate request only once", { timeout: 5000 }, async (t) => {
  const store = await taskStore(t);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(finish.resolve);
  const executed = [];
  function worker(name) {
    return createTaskService(store, async () => {
      executed.push(name);
      entered.resolve();
      await finish.promise;
      return { text: "One provider response" };
    });
  }
  const first = worker("first");
  const second = worker("second");
  await Promise.all([first.init(), second.init()]);
  const input = { requestId: "same-request", workId: "story" };
  const [submitted, duplicate] = await Promise.all([first.create(input), second.create(input)]);
  assert.equal(duplicate.id, submitted.id);
  await entered.promise;
  await assert.rejects(second.create({ ...input, workId: "other" }), { code: "REQUEST_ID_REUSED" });
  finish.resolve();
  assert.deepEqual(await second.wait(submitted.id), { text: "One provider response" });
  assert.equal(executed.length, 1);
});

test("an expired claim interrupts the in-flight task and the next queued request can run", { timeout: 5000 }, async (t) => {
  const store = await taskStore(t);
  let time = Date.now();
  const options = { now: () => time, leaseMs: 2000, pollMs: 50 };
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(finish.resolve);
  const stalled = createTaskService(store, async () => {
    const operation = taskContext.getStore();
    await operation.update({ status: "checking", draft: "Draft before interruption" });
    entered.resolve();
    await finish.promise;
    return { text: "A late result must not replace the interruption" };
  }, options);
  const first = await stalled.create({ requestId: "expired-claim", workId: "story" });
  await entered.promise;
  const queued = await stalled.create({ requestId: "queued-after-claim", workId: "story" });
  time += 2100;
  const taken = [];
  const available = createTaskService(store, async (input) => {
    taken.push(input.requestId);
    return { text: "The queued request ran" };
  }, options);
  const interrupted = await available.get(first.id);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.errorCode, "TASK_LEASE_EXPIRED");
  assert.equal(interrupted.draft, "Draft before interruption");
  assert.deepEqual(await available.wait(queued.id), { text: "The queued request ran" });
  assert.deepEqual(taken, ["queued-after-claim"]);
  finish.resolve();
  await delay(50);
  assert.equal((await available.get(first.id)).result, undefined);
  assert.equal((await available.get(first.id)).status, "interrupted");
});

test("the worker renews ownership during a long wait for a provider response", { timeout: 5000 }, async (t) => {
  const store = await taskStore(t);
  let time = Date.now();
  const options = { now: () => time, leaseMs: 2000, pollMs: 10 };
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(finish.resolve);
  const writer = createTaskService(store, async () => {
    entered.resolve();
    await finish.promise;
    return { text: "The provider eventually finished" };
  }, options);
  const task = await writer.create({ requestId: "healthy-ownership", workId: "story" });
  await entered.promise;
  const expiry = async () => (await store.readRecords("tasks"))[0].lease?.expiresAt;
  const initialExpiry = await expiry();
  time += 1500;
  while (await expiry() === initialExpiry) await delay(10, undefined, { signal: t.signal });
  assert.ok(await expiry() > initialExpiry);
  time += 600;
  const reader = createTaskService(store, async () => assert.fail("the owner is still live"), options);
  const visible = await reader.get(task.id);
  assert.equal(visible.status, "generating");
  assert.equal(Object.hasOwn(visible, "lease"), false);
  finish.resolve();
  assert.deepEqual(await reader.wait(task.id), { text: "The provider eventually finished" });
});

test("cancelling on a different instance signals the worker and keeps its draft", { timeout: 5000 }, async (t) => {
  const store = await taskStore(t);
  const entered = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.after(finish.resolve);
  const worker = createTaskService(store, async () => {
    const operation = taskContext.getStore();
    operation.signal.addEventListener("abort", aborted.resolve, { once: true });
    await operation.update({ status: "checking", draft: "The partially written opening" });
    entered.resolve();
    await finish.promise;
    return { text: "Too late" };
  }, { pollMs: 10 });
  const task = await worker.create({ requestId: "remote-cancel", workId: "story" });
  await entered.promise;
  const other = createTaskService(store, async () => assert.fail("a cancelled task cannot be run"));
  assert.equal((await other.cancel(task.id)).status, "cancelled");
  await aborted.promise;
  finish.resolve();
  await delay(50);
  const saved = await other.get(task.id);
  assert.equal(saved.draft, "The partially written opening");
  assert.equal(saved.status, "cancelled");
  assert.equal(saved.result, undefined);
});

test("independent hosted clients share task ownership and fence cancelled story writes", { timeout: 30_000 }, async (t) => {
  const pgServer = await startPostgres();
  const firstPool = poolFromEnvironment({ DATABASE_URL: pgServer.url });
  const secondPool = poolFromEnvironment({ DATABASE_URL: pgServer.url });
  const database = createPostgresStore({ createPool: () => firstPool });
  const finish = Promise.withResolvers();
  t.after(async () => {
    finish.resolve();
    await Promise.all([database.close(), secondPool.end()]);
    await pgServer.stop();
  });
  await database.ready();
  const accounts = createAccountStore(async () => firstPool);
  const id = "58bc3fc8-2ac0-43f5-9f2d-c07bfd81031f";
  await accounts.createSession({ id, email: "writer@example.test" });
  const firstStore = accounts.workspace(id);
  const secondStore = createAccountStore(async () => secondPool).workspace(id);
  await firstStore.write({ schemaVersion: 6, works: [{ id: "story", ownerId: id, title: "Author's story", chapters: [] }] });
  const entered = Promise.withResolvers();
  const rejected = Promise.withResolvers();
  const first = createTaskService(firstStore, async () => {
    const operation = taskContext.getStore();
    entered.resolve();
    await finish.promise;
    try {
      await firstStore.transactWork("story", (work) => { work.title = "Late output"; }, operation.guard);
    } catch (error) {
      rejected.resolve(error.code);
      throw error;
    }
    rejected.resolve("saved");
  // Hold back lease polling so the rejection must come from the write guard.
  }, { pollMs: 60_000 });
  const second = createTaskService(secondStore, async () => assert.fail("the other client cannot execute the same task"));
  const input = { requestId: "hosted-request", workId: "story" };
  const task = await first.create(input);
  await entered.promise;
  assert.equal((await second.create(input)).id, task.id);
  assert.equal((await second.get(task.id)).status, "generating");
  assert.equal((await second.cancel(task.id)).status, "cancelled");
  finish.resolve();
  assert.equal(await rejected.promise, "TASK_CANCELLED");
  assert.equal((await firstStore.getWork("story")).title, "Author's story");
  assert.equal((await second.get(task.id)).status, "cancelled");
});

test('single queue, idempotence, cancellation and restart recovery',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'motai-task-')); t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const store=createJsonStore(path.join(dir,'db.json')); await store.write({schemaVersion:5,works:[],tasks:[],usage:[]});
 let release, started; const running=new Promise(r=>started=r); const gate=new Promise(r=>release=r);
 const service=createTaskService(store,async()=>{started();await gate;return {text:'late'};});
 const a=await service.create({requestId:'one',workId:'w'}); await running;
 assert.equal((await service.create({requestId:'one',workId:'w'})).id,a.id);
 await assert.rejects(service.create({requestId:'one',workId:'other'}),{status:409});
 const b=await service.create({requestId:'two',workId:'w'}); assert.equal((await service.get(b.id)).status,'queued');
 await service.cancel(a.id); await service.cancel(b.id); release(); await new Promise(r=>setTimeout(r,30));
 assert.equal((await service.get(a.id)).status,'cancelled'); assert.equal((await service.get(a.id)).result,undefined);
 await store.transact(db=>db.tasks.push({id:'old',status:'generating'})); const restarted=createTaskService(store,async()=>{}); await restarted.init(); assert.equal((await restarted.get('old')).status,'interrupted');
});
