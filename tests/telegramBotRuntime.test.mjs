import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import XLSX from "xlsx";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const botScript = path.join(root, "server", "telegramBot.mjs");

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function readRequestJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

async function waitFor(check, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for Telegram bot test condition.");
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1500))
  ]);
  if (!stopped && child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

test("Telegram retries a failed pending reply before checkpointing its update", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yd-glass-telegram-"));
  const botDir = path.join(tempDir, "bot");
  const workbookPath = path.join(tempDir, "orders.xlsx");
  const statePath = path.join(tempDir, "telegram-state.json");
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(path.join(botDir, ".env"), "BOT_TOKEN=test-token\n", "utf8");

  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.json_to_sheet([{ "رقم الإذن": "470633", "رقم الطلب": "GO-001542" }]);
  XLSX.utils.book_append_sheet(workbook, sheet, "الادخال");
  fs.writeFileSync(workbookPath, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));

  const offsets = [];
  let sendAttempts = 0;
  const update = {
    update_id: 100,
    message: {
      message_id: 1,
      chat: { id: 42, type: "supergroup" },
      message_thread_id: 7,
      text: "470633"
    }
  };
  const server = http.createServer(async (request, response) => {
    const body = await readRequestJson(request);
    const method = String(request.url || "").split("/").pop();
    if (method === "deleteWebhook") return json(response, 200, { ok: true, result: true });
    if (method === "getUpdates") {
      const offset = Number(body.offset || 0);
      offsets.push(offset);
      if (offset <= update.update_id) return json(response, 200, { ok: true, result: [update] });
      return setTimeout(() => json(response, 200, { ok: true, result: [] }), 100);
    }
    if (method === "sendMessage") {
      sendAttempts += 1;
      if (sendAttempts === 1) return json(response, 500, { ok: false, description: "temporary send failure" });
      return json(response, 200, { ok: true, result: { message_id: sendAttempts } });
    }
    return json(response, 404, { ok: false, description: "unknown method" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  let child = null;
  let logs = "";

  t.after(async () => {
    await stopChild(child);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  child = spawn(process.execPath, [botScript], {
    cwd: root,
    env: {
      ...process.env,
      GLASS_ORDERS_BOT_DIR: botDir,
      GLASS_ORDERS_BOT_STATE_PATH: statePath,
      GLASS_ORDERS_WORKBOOK_PATH: workbookPath,
      EXCEL_FILE: workbookPath,
      SHEET_NAME: "الادخال",
      TELEGRAM_TOPIC_ID: "7",
      TELEGRAM_API_BASE_URL: `http://127.0.0.1:${port}`,
      GLASS_ORDERS_BOT_RETRY_BASE_MS: "100",
      VITE_SUPABASE_URL: "",
      SUPABASE_URL: "",
      VITE_SUPABASE_ANON_KEY: "",
      SUPABASE_ANON_KEY: "",
      TELEGRAM_SUPABASE_ACCESS_TOKEN: "",
      TELEGRAM_SUPABASE_REFRESH_TOKEN: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });

  await waitFor(() => {
    if (sendAttempts < 2 || !fs.existsSync(statePath)) return false;
    try {
      return JSON.parse(fs.readFileSync(statePath, "utf8")).lastProcessedUpdateId === update.update_id;
    } catch {
      return false;
    }
  });

  assert.equal(sendAttempts, 2, logs);
  assert.deepEqual(offsets.slice(0, 2), [0, 0], logs);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.lastProcessedUpdateId, update.update_id, logs);
});
