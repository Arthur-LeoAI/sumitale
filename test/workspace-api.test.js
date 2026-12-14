const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motai-beta-"));
process.env.DATA_FILE = path.join(dir, "db.json"); process.env.ENV_FILE = path.join(dir, ".env"); process.env.MOTAI_TEST_AI = "1";
const { createAppServer } = require("../server"); const server = createAppServer(); let base;
const { createDocx } = require("../src/manuscript-import");
test.before(async () => { await new Promise(r => server.listen(0,"127.0.0.1",r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(async () => { await new Promise(r => server.close(r)); await fsp.rm(dir,{recursive:true,force:true}); });
async function req(url, method="GET", data) { const response = await fetch(base+url,{method,headers:{"Content-Type":"application/json"},...(data ? {body:JSON.stringify(data)}:{})}); return {status:response.status,...await response.json()}; }

test("the mock continuation follows the sample language and leaves scene metadata out of the prose", async () => {
  for (const language of ["en", "zh-CN"]) {
    const { work, status } = await req("/api/works/samples", "POST", { language });
    assert.equal(status, 201);
    const chapter = work.chapters[0];
    const started = await req("/api/tasks", "POST", {
      requestId: `demo-continuation-${language}`,
      workId: work.id,
      chapterId: chapter.id,
      baseRevision: chapter.revision,
      mode: "continue",
      range: { index: chapter.richContent.ops[0].insert.length - 1, length: 0 }
    });
    assert.equal(started.status, 202);
    let task;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      ({ task } = await req(`/api/tasks/${started.task.id}`));
      if (["completed", "failed"].includes(task.status)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(task.status, "completed", task.message);
    assert.equal(task.result.generation.provider, "test");
    assert.equal(task.result.generation.sceneId, chapter.scenes[0].id);
    assert.doesNotMatch(task.result.text, /场景要求|作品写作偏好|needsRelocation|\{"id"/);
    if (language === "en") {
      assert.match(task.result.text, /Mira Tallow/);
      assert.doesNotMatch(task.result.text, /\p{Script=Han}/u);
    } else assert.match(task.result.text, /\p{Script=Han}/u);
  }
});
test("stale chapter metadata and legacy full saves cannot overwrite a newer title or plan", async () => {
  const { work } = await req("/api/works", "POST", { title: "Chapter versions" });
  const [chapter] = work.chapters;
  const path = `/api/works/${work.id}/chapters/${chapter.id}`;
  const renamed = await req(path, "PATCH", { baseRevision: chapter.revision, title: "New title", planning: { goal: "New goal" } });
  assert.equal(renamed.status, 200);
  const staleCard = await req(path, "PATCH", { baseRevision: chapter.revision, title: chapter.title, planning: { goal: "Old goal" } });
  assert.equal(staleCard.status, 409);
  const staleManuscript = await req(path, "PATCH", { baseRevision: chapter.revision, title: chapter.title, content: "New prose" });
  assert.equal(staleManuscript.status, 409);
  const saved = await req(path, "PATCH", { baseRevision: renamed.chapter.revision, content: "New prose" });
  assert.equal(saved.status, 200);
  assert.equal(saved.chapter.title, "New title");
  assert.equal(saved.chapter.planning.goal, "New goal");
  assert.equal(saved.chapter.content, "New prose");
});

test("version conflict, immutable restore, partial merge, history backup and recycle", async () => {
  const {work} = await req('/api/works','POST',{title:'修订测试'}); const c=work.chapters[0], root=`/api/works/${work.id}/chapters/${c.id}`;
  assert.equal((await req(root,'PATCH',{content:'missing'})).status,428);
  const saved=await req(root,'PATCH',{baseRevision:c.revision,richContent:{ops:[{insert:'原稿',attributes:{bold:true}},{insert:'\n'}]}});
  assert.equal(saved.status,200); assert.equal(saved.chapter.revision,c.revision+1);
  assert.equal((await req(root,'PATCH',{baseRevision:c.revision,content:'stale'})).status,409);
  const manual=await req(`${root}/revisions`,'POST',{baseRevision:saved.chapter.revision,name:'命名稿'}); assert.equal(manual.status,200);
  const changed=await req(root,'PATCH',{baseRevision:saved.chapter.revision,content:'新版正文'}); assert.equal(changed.status,200);
  const list=await req(`${root}/revisions`); const target=list.revisions.find(r=>r.name==='命名稿'); assert.ok(target);
  const restored=await req(`${root}/revisions/${target.id}/restore`,'POST',{baseRevision:changed.chapter.revision}); assert.equal(restored.status,200); assert.equal(restored.chapter.richContent.ops[0].attributes.bold,true);
  const task=(await req('/api/tasks','POST',{requestId:'beta-generation',workId:work.id,chapterId:c.id,baseRevision:restored.chapter.revision,mode:'continue',range:{index:2,length:0}})).task;
  let current; do { current=(await req(`/api/tasks/${task.id}`)).task; if(current.status!=='completed') await new Promise(r=>setTimeout(r,20)); } while(!['completed','failed'].includes(current.status));
  assert.equal(current.status,'completed',current.message); const record=current.result.generation;
  const merge=await req(`${root}/generations/${record.id}/merge`,'POST',{baseRevision:restored.chapter.revision,hunkIds:[record.hunks[0].id]}); assert.equal(merge.status,200);
  assert.equal(merge.chapter.richContent.ops[0].attributes.bold,true);
  let reviewed;
  do { reviewed=(await req(`/api/tasks/${merge.reviewTask.id}`)).task; if(!['completed','failed'].includes(reviewed.status)) await new Promise(r=>setTimeout(r,20)); } while(!['completed','failed'].includes(reviewed.status));
  assert.equal(reviewed.status,'completed',reviewed.message);
  const next = await req('/api/tasks','POST',{requestId:'after-review',workId:work.id,chapterId:c.id,baseRevision:merge.chapter.revision,baseChapterUpdatedAt:'obsolete-display-time',mode:'continue'});
  let nextTask;
  do { nextTask=(await req(`/api/tasks/${next.task.id}`)).task; if(!['completed','failed'].includes(nextTask.status)) await new Promise(r=>setTimeout(r,20)); } while(!['completed','failed'].includes(nextTask.status));
  assert.equal(nextTask.status,'completed',nextTask.message);
  assert.equal((await req(`${root}/generations/${record.id}/merge`,'POST',{baseRevision:restored.chapter.revision,hunkIds:[record.hunks[0].id]})).status,409);
  const backup=await req('/api/backup'); assert.ok(Object.keys(backup.history).length>=3);
  const deleted=await req(root,'DELETE',{baseRevision:merge.chapter.revision}); assert.equal(deleted.work.chapters.length,0);
  const recovered=await req(`/api/works/${work.id}/trash/${c.id}/restore`,'POST',{baseRevision:deleted.work.structureRevision}); assert.equal(recovered.work.chapters[0].id,c.id); assert.equal(recovered.work.deletedChapters.length,0);
  assert.equal((await req('/api/backup/restore','POST',backup)).status,200);
  const after=(await req(`/api/works/${work.id}`)).work;
  const history=await req(`${root}/revisions/${after.chapters[0].revisions[0].id}`); assert.equal(history.status,200);
});
test("scene planning preserves text and rejects stale structure", async()=>{
 const {work}=await req('/api/works','POST',{title:'场景'}), c=work.chapters[0], root=`/api/works/${work.id}/chapters/${c.id}/scenes`;
 const saved=await req(root,'PATCH',{baseRevision:c.revision,structureRevision:work.structureRevision,scenes:[{title:'第一场',start:0,end:0,storyTime:3,mustNot:'不得飞行'}]});
 assert.equal(saved.status,200); assert.equal(saved.chapter.content,''); assert.ok(saved.chapter.scenes[0].id);
 assert.equal((await req(root,'PATCH',{baseRevision:c.revision,structureRevision:work.structureRevision,scenes:[]})).status,409);
});

test("DOCX confirmation preserves trusted formatting after title changes", async () => {
 const buffer = await createDocx({title:'格式导入', chapters:[{title:'第一章 原标题', richContent:{ops:[{insert:'加粗正文',attributes:{bold:true}},{insert:'\n'}]},content:'加粗正文'}]});
 const parsed = await req('/api/imports','POST',{fileName:'sample.docx',base64:buffer.toString('base64')});
 assert.equal(parsed.status,200);
 const chapters = parsed.preview.chapters.map((c,sourceIndex)=>({sourceIndex,title:'修改后的标题',content:c.content,richContent:{ops:[{insert:'不可信内容\n'}]}}));
 const imported = await req(`/api/imports/${parsed.preview.id}/confirm`,'POST',{chapters});
 assert.equal(imported.status,201);
 assert.ok(imported.work.chapters.some(c=>c.richContent.ops.some(op=>op.attributes?.bold)));
 assert.ok(imported.work.chapters.every(c=>!c.content.includes('不可信内容')));
 const repeated = await req(`/api/imports/${parsed.preview.id}/confirm`,'POST',{chapters});
 assert.equal(repeated.work.id, imported.work.id);
});
