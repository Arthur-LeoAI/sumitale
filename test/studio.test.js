const test = require("node:test");
const assert = require("node:assert/strict");

const {
  applyArtifactProposal,
  autoChatTitle,
  createArtifactProposal,
  createChatRecord,
  createMessage,
  ensureAiWorkspace,
  normalizeAiWorkspace,
  normalizeRichContent,
  plainTextToRichContent,
  revertArtifactProposal,
  richContentToMarkdown,
  selectChatContext
} = require("../src/studio");
const { emptyStoryBible } = require("../src/domain");

test("AI workspace normalization remains additive for old works", () => {
  const work = {};
  const workspace = ensureAiWorkspace(work, { createChat: true });
  assert.equal(workspace.chats.length, 1);
  assert.equal(workspace.activeChatId, workspace.chats[0].id);
  assert.deepEqual(normalizeAiWorkspace(null).proposals, []);

  const chat = createChatRecord();
  chat.messages.push(createMessage("user", "一个关于深海列车的故事"));
  assert.equal(autoChatTitle("  一个关于深海列车的故事。  "), "一个关于深海列车的故事");
  assert.equal(selectChatContext(chat, 8)[0].content, "于深海列车的故事");
});

test("artifact proposals support partial apply and one-step revert", () => {
  const work = { storyBible: { ...emptyStoryBible(), outline: "旧大纲", chapterPlan: "旧章纲" } };
  const proposal = createArtifactProposal(work, "chat_1", "outline", {
    outline: "新大纲",
    chapterPlan: "新章纲"
  });

  assert.throws(
    () => applyArtifactProposal(work, proposal, []),
    (error) => error.status === 400 && error.code === "PROPOSAL_NOTHING_SELECTED"
  );
  assert.equal(proposal.status, "pending");

  const applied = applyArtifactProposal(work, proposal, ["outline"]);
  assert.deepEqual(applied, ["outline"]);
  assert.equal(work.storyBible.outline, "新大纲");
  assert.equal(work.storyBible.chapterPlan, "旧章纲");
  assert.equal(proposal.status, "applied");

  revertArtifactProposal(work, proposal);
  assert.equal(work.storyBible.outline, "旧大纲");
  assert.equal(proposal.status, "reverted");
});

test("applying a stale proposal reports edited fields before changing any selection", () => {
  const work = { storyBible: { outline: "Old outline", chapterPlan: "Old plan" } };
  const proposal = createArtifactProposal(work, "chat_1", "outline", { outline: "Proposed outline", chapterPlan: "Proposed plan" });
  work.storyBible.outline = "Author's outline";
  assert.throws(() => applyArtifactProposal(work, proposal), (error) => {
    assert.equal(error.code, "PROPOSAL_FIELD_CONFLICT");
    assert.deepEqual(error.params.fields, ["outline"]);
    return true;
  });
  assert.deepEqual(work.storyBible, { outline: "Author's outline", chapterPlan: "Old plan" });
  assert.equal(proposal.status, "pending");
  applyArtifactProposal(work, proposal, ["chapterPlan"]);
  assert.equal(work.storyBible.chapterPlan, "Proposed plan");
});

test("undo can select unaffected fields and keep the later proposal", () => {
  const work = { storyBible: { outline: "Old outline", chapterPlan: "Old plan" } };
  const first = createArtifactProposal(work, "chat_1", "outline", { outline: "First outline", chapterPlan: "First plan" });
  applyArtifactProposal(work, first);
  const second = createArtifactProposal(work, "chat_1", "outline", { outline: "Second outline" });
  applyArtifactProposal(work, second);

  assert.throws(() => revertArtifactProposal(work, first), (error) => {
    assert.equal(error.code, "PROPOSAL_FIELD_CONFLICT");
    assert.deepEqual(error.params.fields, ["outline"]);
    return true;
  });
  assert.equal(work.storyBible.chapterPlan, "First plan");
  revertArtifactProposal(work, first, ["chapterPlan"]);
  assert.equal(work.storyBible.outline, "Second outline");
  assert.equal(work.storyBible.chapterPlan, "Old plan");
  assert.deepEqual(first.previousValues, { outline: "Old outline" });
  assert.equal(first.status, "applied");
});

test("a later proposal may keep the same text and still owns that field", () => {
  const work = { rowVersion: 1, storyBible: { outline: "Old outline" }, aiWorkspace: { proposals: [] } };
  for (let revision = 1; revision <= 2; revision++) {
    const proposal = createArtifactProposal(work, "chat_1", "outline", { outline: "Same outline" });
    work.aiWorkspace.proposals.unshift(proposal);
    work.rowVersion = revision;
    applyArtifactProposal(work, proposal);
  }
  const [later, earlier] = normalizeAiWorkspace(work.aiWorkspace).proposals;
  work.aiWorkspace.proposals = [later, earlier];
  assert.throws(() => revertArtifactProposal(work, earlier), { code: "PROPOSAL_FIELD_CONFLICT" });
  assert.equal(work.storyBible.outline, "Same outline");
  revertArtifactProposal(work, later);
  revertArtifactProposal(work, earlier);
  assert.equal(work.storyBible.outline, "Old outline");
});

test("Quill Delta normalization keeps basic formatting and derives Markdown", () => {
  const richContent = normalizeRichContent({
    ops: [
      { insert: "标题" },
      { insert: "\n", attributes: { header: 2, color: "red" } },
      { insert: "重要", attributes: { bold: true } },
      { insert: "段落\n" },
      { insert: "列表项" },
      { insert: "\n", attributes: { list: "bullet" } }
    ]
  });

  assert.equal(richContent.version, 1);
  assert.equal(Object.hasOwn(richContent.ops[1].attributes, "color"), false);
  assert.equal(richContentToMarkdown(richContent), "## 标题\n**重要**段落\n- 列表项");
  assert.deepEqual(plainTextToRichContent("正文").ops, [{ insert: "正文\n" }]);
});
