import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const androidBuild = fs.readFileSync(path.join(root, "android", "app", "build.gradle"), "utf8");
const viteConfig = fs.readFileSync(path.join(root, "vite.config.js"), "utf8");

test("web and Android builds publish the same application version", () => {
  const androidVersion = androidBuild.match(/versionName\s+"([^"]+)"/);

  assert.ok(androidVersion, "Android versionName should be declared");
  assert.equal(androidVersion[1], packageJson.version);
  assert.match(androidBuild, /versionCode\s+\d+/);
  assert.match(viteConfig, /__APP_VERSION__:\s*JSON\.stringify\(packageMetadata\.version\)/);
});
