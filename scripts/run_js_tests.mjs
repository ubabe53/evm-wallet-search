import { spawnSync } from "node:child_process";

const [major, minor, patch] = process.versions.node.split(".").map(Number);
const supported =
  (major === 22 && (minor > 22 || (minor === 22 && patch >= 2))) ||
  (major === 24 && minor >= 15) ||
  major >= 26;

if (process.versions.bun || !supported) {
  console.error("JavaScript tests require Node.js 22.22.2+, 24.15.0+, or 26+; use the version in .nvmrc.");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) {
  console.error(result.error.message);
}
process.exit(result.status ?? 1);
