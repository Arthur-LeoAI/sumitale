const fs = require("node:fs/promises");
const { constants, createReadStream } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");

const libraryDirectories = ["covers", "history", "backups", "wallpapers"];

async function list(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function copyVerified(source, target, expectedHash) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.copyFile(source, temporary, constants.COPYFILE_EXCL);
    if (await sha256(temporary) !== expectedHash) throw new Error(`Source changed during copy: ${source}`);
    await fs.link(temporary, target);
    return true;
  } catch (error) {
    if (error.code === "EEXIST" && (await fs.lstat(target)).isFile() && await sha256(target) === expectedHash) return false;
    if (error.code === "EEXIST") throw new Error(`Destination has different content: ${target}`);
    throw error;
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

async function migrate(sourcePath, targetPath) {
  const source = await fs.realpath(sourcePath);
  const target = await fs.realpath(targetPath);
  const contains = (parent, child) => child === parent || child.startsWith(parent + path.sep);
  if (contains(source, target) || contains(target, source)) throw new Error("Use two separate library directories.");

  const accounts = (await list(path.join(source, "accounts"))).filter(entry => entry.isDirectory());
  const libraries = ["", ...accounts.map(entry => path.join("accounts", entry.name))];
  const result = { copied: 0, unchanged: 0, files: [] };
  for (const library of libraries.sort()) {
    for (const directory of libraryDirectories) {
      const relativeDirectory = path.join(library, directory);
      const entries = (await list(path.join(source, relativeDirectory))).filter(entry => entry.isFile() && !entry.name.endsWith(".tmp"));
      if (!entries.length) continue;
      const targetDirectory = path.join(target, relativeDirectory);
      await fs.mkdir(targetDirectory, { recursive: true });
      if (await fs.realpath(targetDirectory) !== targetDirectory) throw new Error(`Destination contains an alias: ${targetDirectory}`);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = path.join(relativeDirectory, entry.name);
        const from = path.join(source, relative);
        const hash = await sha256(from);
        const copied = await copyVerified(from, path.join(target, relative), hash);
        result[copied ? "copied" : "unchanged"]++;
        result.files.push({ path: relative, sha256: hash });
      }
    }
  }
  return result;
}

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  process.stderr.write("Usage: node scripts/migrate-library-files.cjs SOURCE_DIR DESTINATION_DIR\n");
  process.exitCode = 1;
} else {
  migrate(source, target).then(result => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)).catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
