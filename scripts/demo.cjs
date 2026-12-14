// Keep the demonstration library across restarts, separate from the author's
// library. Pass only demo settings so hosted credentials cannot follow us.
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const directory = path.join(root, "tmp", "demo");
console.log("Sumitale · 本地演示 / Local demo · AI 使用内置样例 / Simulated AI");
console.log(directory);
const result = spawnSync(process.execPath, ["server.js"], {
  cwd: root,
  stdio: "inherit",
  env: {
    PORT: "5188",
    NOVEL_STUDIO_TEST_AI: "1",
    DATA_FILE: path.join(directory, "db.json"),
    ENV_FILE: path.join(directory, ".env.local")
  }
});
if (result.error) throw result.error;
process.exitCode = result.status ?? (result.signal === "SIGINT" ? 0 : 1);
