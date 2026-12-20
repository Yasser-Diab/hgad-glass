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
  assert.match(androidBuild, /JsonSlurper\(\)\.parse\(rootProject\.file\('\.\.\/package\.json'\)\)\.version/);
  assert.match(androidBuild, /versionName\s+ydAppVersion/);
  assert.equal(packageJson.version, JSON.parse(fs.readFileSync(path.join(root,"package-lock.json"),"utf8")).version);
  assert.match(androidBuild, /versionCode\s+\d+/);
  assert.match(viteConfig, /__APP_VERSION__:\s*JSON\.stringify\(packageMetadata\.version\)/);
});
