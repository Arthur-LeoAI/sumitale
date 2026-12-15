const { countWords } = require("./domain");

// Only act on a single, unambiguous budget for the new passage.
function proseBudget(mode, instruction, language) {
  if (!["continue", "custom", "expand", "scene"].includes(mode)) return null;
  const text = String(instruction || "");
  const english = language === "en";
  const pattern = english
    ? /\b(about|around|roughly|approximately|at most|up to|no more than|write|continue for)\s+(\d{1,6})\s+words?\b/gi
    : /(大约|约|最多|不超过|至多|控制在|写|生成|篇幅)\s*(\d{1,6})\s*个?(?:汉字|字符|字)/g;
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) return null;
  const [match, prefix, digits] = matches[0];
  const target = Number(digits);
  if (!target || /至少|不少于|每段|各写|每章|at least|per paragraph/i.test(text)) return null;
  const strict = /最多|不超过|至多|at most|up to|no more than/i.test(prefix);
  const max = strict ? target : Math.ceil(target * 1.2);
  return { target, max, english, match };
}

function lengthHint({ target, max, english }) {
  return english
    ? `Write one passage targeting ${target} words, at most ${max}. Finish on a complete sentence. Check length before answering.`
    : `本次新增正文目标 ${target} 字，最多 ${max} 字。优先写清本次要求的行动和结果，完整收句，输出前核对篇幅。`;
}

function lengthWarning(budget, text) {
  if (!budget) return "";
  const { english, max, match } = budget;
  const actual = countWords(text, english ? "en" : "zh-CN");
  if (actual <= max) return "";
  return english
    ? `Requested ${match}, generated ${actual} words. The full draft is preserved.`
    : `要求${match}，实际生成 ${actual} 字。已保留完整草稿。`;
}

module.exports = { proseBudget, lengthHint, lengthWarning };
