const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const source = path.join(root, "src");
const output = path.join(root, "dist");

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Build inputs must not contain symbolic links.");
    return entry.isDirectory() ? files(name) : [name];
  });
}

function decode(value) {
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return { $timestamp: new Date(value.timestampValue).toISOString() };
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decode);
  if ("mapValue" in value) return fields(value.mapValue.fields || {});
  throw new Error("Unrecognized Firestore field type in initial data.");
}
function fields(value) { return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decode(child)])); }

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
const manifest = readJson("package.json"), lock = readJson("package-lock.json");
assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies, "Runtime lockfile differs from package.json");
assert.deepEqual(lock.packages[""].devDependencies, manifest.devDependencies, "Development lockfile differs from package.json");
const initial = readJson("data/firestore-manual-data.json"), imported = new Set();
for (const name of ["01-base.commit.json", "02-services.commit.json", "03-scenarios.commit.json"]) {
  for (const write of readJson(`data/${name}`).writes) {
    assert.deepEqual(write.currentDocument, { exists: false }, "Initial import must never overwrite existing data");
    const prefix = "projects/vulbank/databases/(default)/documents/";
    assert.ok(write.update.name.startsWith(prefix), "Unexpected import project or database");
    const reference = write.update.name.slice(prefix.length), [collection, id] = reference.split("/");
    assert.equal(reference.split("/").length, 2, "Unexpected nested document");
    assert.ok(!imported.has(reference), `Duplicate initial document: ${reference}`);
    imported.add(reference);
    assert.deepEqual(fields(write.update.fields), initial.collections[collection]?.[id], `Initial data differs: ${reference}`);
  }
}
assert.equal(imported.size, Object.values(initial.collections).reduce((count, documents) => count + Object.keys(documents).length, 0));
const users = initial.collections.users;
for (const [id, account] of Object.entries(initial.collections.accounts)) {
  assert.match(id, /^\d{10}$/);
  assert.equal(account.accountId, id); assert.equal(account.accountNumber, id);
  assert.equal(users[account.ownerId]?.role, "customer");
  assert.ok(Number.isSafeInteger(account.balance) && account.balance >= 0);
}
for (const [phone, index] of Object.entries(initial.collections.customerPhones)) {
  assert.equal(users[index.uid]?.phone, phone);
  assert.equal(initial.collections.accounts[index.accountId]?.ownerId, index.uid);
}
for (const name of files(source).filter((name) => name.endsWith(".js"))) {
  execFileSync(process.execPath, ["--check", name], { stdio: "pipe" });
  const text = fs.readFileSync(name, "utf8");
  for (const match of text.matchAll(/require\(["'](\.[^"']+)["']\)/g)) {
    require.resolve(path.resolve(path.dirname(name), match[1]));
  }
}
// Only the generated output of this backend may be replaced, never an arbitrary path.
assert.equal(path.dirname(output), root);
assert.equal(path.basename(output), "dist");
if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing linked build output.");
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output);
fs.cpSync(source, path.join(output, "src"), { recursive: true });
for (const name of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(root, name), path.join(output, name));
console.log(JSON.stringify({ event: "production_build_created", sourceFiles: files(source).length,
  initialDocumentsValidated: imported.size, output: "dist", includesDependencies: false }));
