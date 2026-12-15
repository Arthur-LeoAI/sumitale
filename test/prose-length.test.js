const test = require("node:test");
const assert = require("node:assert/strict");
const { proseBudget, lengthWarning } = require("../src/prose-length");

test("approximate and explicit passage limits use manuscript units", () => {
  const budget = proseBudget("continue", "承接上章，约100字。", "zh-CN");
  assert.equal(lengthWarning(budget, "文 ".repeat(120)), "");
  assert.match(lengthWarning(budget, "文".repeat(334)), /334/);
  assert.equal(proseBudget("scene", "不超过 100 字").max, 100);
  assert.equal(proseBudget("continue", "续写100字").max, 120);
  const words = proseBudget("custom", "At most 3 words", "en");
  assert.equal(lengthWarning(words, "Only three words."), "");
  assert.match(lengthWarning(words, "This is too long."), /4 words/);
});

test("do not reinterpret a minimum, per-section target or multiple budgets", () => {
  for (const instruction of ["至少写100字", "每段约100字", "约100字，再写约200字", "写100到200字", "只写正文"]) {
    assert.equal(proseBudget("continue", instruction), null);
  }
  assert.equal(proseBudget("title", "约10字"), null);
});
