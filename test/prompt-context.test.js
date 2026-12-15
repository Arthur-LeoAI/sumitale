const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAiPrompt, buildImagePrompt, buildStoryBiblePrompt } = require("../server");
const { selectTemporalFacts } = require("../src/temporal");

const work = {
  title: "超神学院之我是葛小伦",
  genre: "同人",
  premise: "卢小鱼魂穿葛小伦，绑定系统后加入雄兵连，在卡尔与虚空压力下改写地球命运。",
  tags: ["系统", "雄兵连"],
  boldness: 60,
  storyBible: {
    worldview: "超神学院、雄兵连、饕餮入侵与天使恶魔博弈同时压向地球。",
    characters: "卢小鱼承担葛小伦身份；蕾娜负责训练；卡尔是远期敌人。",
    factions: "雄兵连、超神学院、饕餮、天使与冥河。",
    conflict: "主角必须在系统任务和原作命运之间选择。",
    continuityNotes: "当前仍在雄兵连征召前，不能提前获得反虚空完全体。",
    chapterPlan: [
      "第1章｜我叫葛小伦｜剧情目标：确认魂穿与系统激活｜成长点：体质觉醒｜爽点：首次感受银河之力｜冲突：身份错位｜结尾钩子：三天内接触超神学院",
      "第2章｜雄兵连征召｜剧情目标：进入超神学院｜成长点：暗能量感知｜爽点：训练表现超预期｜冲突：杜卡奥起疑｜结尾钩子：饕餮警报"
    ].join("\n")
  }
};

const chapter = {
  title: "第一章 我叫葛小伦",
  status: "draft",
  content: "卢小鱼从车祸后的黑暗中醒来。"
};

test("AI 写作提示词每次注入设定库、当前章纲和连续性提醒", () => {
  const prompt = buildAiPrompt({ mode: "continue", work, chapter, instruction: "写开头" });
  for (const fragment of ["世界观", "人物", "雄兵连", "卡尔", "当前应推进的章节规划", "第1章｜我叫葛小伦", "连续性提醒", "不能提前获得反虚空完全体", "写开头"]) {
    assert.match(prompt, new RegExp(fragment));
  }
  assert.match(prompt, /只输出小说正文/);
});

test("a blank chapter uses the saved spine, chapter card and hard constraints without an instruction", () => {
  const canonFacts = selectTemporalFacts([
    { category: "world_rule", predicate: "港口法则", value: "白钟不能鸣响", strength: "hard" }
  ], { readerOrder: 0 });
  const prompt = buildAiPrompt({
    mode: "continue",
    work: { premise: "阿岚在雾港寻找失踪的弟弟。", spine: { oneDay: "货船带回弟弟的信", finally: "阿岚解开潮汐密码" } },
    chapter: {
      title: "第一章",
      planning: { goal: "阿岚在北门拆信", conflict: "哨兵检查货物", hook: "纸上出现蓝色指纹" },
      scenes: [{ title: "北门", status: "planned", must: "铜钥匙", mustNot: "打开禁室" }]
    },
    continuityContext: { canonFacts, chapterMemories: [] }
  });
  for (const fragment of ["货船带回弟弟的信", "阿岚解开潮汐密码", "阿岚在北门拆信", "哨兵检查货物", "纸上出现蓝色指纹", "必须出现：铜钥匙", "不得出现：打开禁室", "[hard] 港口法则：白钟不能鸣响", "当前章节为空时"]) {
    assert.ok(prompt.includes(fragment), fragment);
  }
  assert.equal(canonFacts[0].temporalUncertain, false);
});

test("设定库和封面提示词保留题材、主线与章节推进信息", () => {
  const biblePrompt = buildStoryBiblePrompt(work);
  const imagePrompt = buildImagePrompt(work, "银河战士站在巨峡号甲板，星空战场");

  for (const fragment of ["葛小伦", "卢小鱼", "系统", "雄兵连", "卡尔", "虚空", "10-12章详细章纲"]) {
    assert.match(biblePrompt, new RegExp(fragment));
  }
  for (const fragment of ["世界观", "人物", "势力/组织", "主线冲突", "巨峡号甲板"]) {
    assert.match(imagePrompt, new RegExp(fragment));
  }
});

test("失忆重逢题材的设定提示词要求明确人物和箭头关系", () => {
  const romanceWork = {
    title: "再一次，喜欢你",
    genre: "原创",
    premise: "男主因事故失忆，遗忘了与女主相爱的数年。女主只说两人以前认识，直到他重新爱上她后开始想起真相。",
    tags: ["都市", "纯爱", "失忆", "重逢"]
  };
  const prompt = buildStoryBiblePrompt(romanceWork);
  for (const fragment of ["都市失忆重逢情感策略", "自然、易记", "甲 -> 乙", "不要硬塞系统", "重大事件"]) {
    assert.match(prompt, new RegExp(fragment.replace(/[()]/g, "\\$&")));
  }
});

test("telling a scene plainly: the writer's account binds the events, only the telling may change", () => {
  const account = "她进了酒馆，看到 Kael，两人吵起来，她泼了他一杯酒走了。";
  const prompt = buildAiPrompt({ mode: "scene", work, chapter, instruction: account });
  assert.match(prompt, /作者对这场戏的讲述（必须忠实）：/);
  assert.ok(prompt.includes(account));
  for (const fragment of ["每个事件都要写到", "最后一个事件写完就结束", "不得添加讲述之外的任何新信息", "罪名或指控", "对白只能说出讲述里已有的意思", "可以补充的只有讲法"]) {
    assert.ok(prompt.includes(fragment), fragment);
  }
  // The length is worked out from the account; the general length and hook rules are left out.
  assert.match(prompt, /篇幅：约 250 到 600 个汉字/);
  assert.doesNotMatch(prompt, /默认生成约1800到2200个中文字符/);
  assert.doesNotMatch(prompt, /正文要写足场景推进、动作、对话、心理和结尾钩子/);
  const long = "她".repeat(200);
  assert.match(buildAiPrompt({ mode: "scene", work, chapter, instruction: long }), /篇幅：约 800 到 1600 个汉字/);
  assert.match(buildAiPrompt({ mode: "scene", work: { ...work, language: "en" }, chapter, instruction: "He lets her go and tells her not to come back." }), /篇幅：约 120 到 300 个英文单词/);
  // Other modes keep their own wording and none of the scene rules.
  const continued = buildAiPrompt({ mode: "continue", work, chapter, instruction: "写开头" });
  assert.match(continued, /作者补充指令：/);
  assert.doesNotMatch(continued, /不得添加讲述之外的任何新信息/);
  assert.match(continued, /默认生成约1800到2200个中文字符/);
  // An English story is told to answer in English.
  assert.match(buildAiPrompt({ mode: "scene", work: { ...work, language: "en" }, chapter, instruction: "He lets her go." }), /Output language: English/);
});

test("空章可用任意组合的已有资料直接写正文，不要求补齐其他设定", () => {
  const materials = [["outline", "渡船要去找失落的岛"], ["characters", "陶微只会用手语"], ["keyEvents", "一面镜子浮出河面"]];
  for (let mask = 0; mask < 8; mask++) {
    const storyBible = Object.fromEntries(materials.filter((_, i) => mask & (1 << i)));
    const prompt = buildAiPrompt({
      mode: "continue", work: { title: "水纹", storyBible }, chapter: { title: "第一章" },
      continuityContext: { canonFacts: [], chapterMemories: [] }
    });
    for (const [key, value] of materials) assert.equal(prompt.includes(value), key in storyBible);
    assert.equal(prompt.includes("设定库摘要："), Boolean(mask));
    assert.doesNotMatch(prompt, /暂无|未匹配|世界观|势力\/组织|结构化连续性约束|章节备注|一句话梗概|本章章卡/);
    assert.match(prompt, /直接写本章开场正文/);
  }
});

test("独立人物卡和本章事件可用于空章，后续事件不提前进入正文", () => {
  const { continuityFacts } = require("../src/canon-model");
  const chapter = { id: "c1", title: "第一章" };
  const entity = { id: "p", type: "character", name: "岑禾", summary: "修复旧琴" };
  const event = { id: "e", title: "琴弦断裂", chapterId: "c1" };
  const future = { id: "f", title: "失主归来", chapterId: "c2" };
  for (const [entities, events] of [[[entity], []], [[], [event]], [[entity], [event]]]) {
    const work = { chapters: [chapter, { id: "c2" }], canon: { entities, events: [...events, future] } };
    const canonFacts = selectTemporalFacts(continuityFacts(work, chapter.id), { readerOrder: 0 });
    const prompt = buildAiPrompt({
      work, chapter, authorInstruction: "", instruction: "场景要求：修琴计划",
      continuityContext: { canonFacts, chapterMemories: [] }
    });
    assert.equal(prompt.includes("修复旧琴"), Boolean(entities.length));
    assert.equal(prompt.includes("琴弦断裂"), Boolean(events.length));
    assert.doesNotMatch(prompt, /失主归来|最近章节记忆|设定库摘要|可以先给简短方案/);
    assert.match(prompt, /只输出小说正文/);
  }
});
