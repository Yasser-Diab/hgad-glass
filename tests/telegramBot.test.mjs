import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainSource = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
const preloadSource = fs.readFileSync(path.join(root, "electron", "preload.cjs"), "utf8");
const rendererSource = fs.readFileSync(path.join(root, "src", "main.jsx"), "utf8");
const botSource = fs.readFileSync(path.join(root, "server", "telegramBot.mjs"), "utf8");
const fallbackServerSource = fs.readFileSync(path.join(root, "server", "index.mjs"), "utf8");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.notEqual(start, -1, `${name} should exist`);
  const remaining = source.slice(start + 10);
  const nextMatch = /\n(?:async\s+)?function\s/.exec(remaining);
  const next = nextMatch ? start + 10 + nextMatch.index : -1;
  return source.slice(start, next === -1 ? source.length : next);
}

test("Telegram settings persist startup preferences only", () => {
  const normalizer = functionSource(mainSource, "normalizeBotSettings");
  const publicSettings = functionSource(mainSource, "publicBotSettings");
  const saver = functionSource(mainSource, "saveBotSettings");

  assert.match(normalizer, /enabled:/);
  assert.match(normalizer, /openAtLogin:/);
  assert.match(normalizer, /startHiddenAtLogin:/);
  assert.doesNotMatch(normalizer, /token|password|email|accessToken|refreshToken/i);

  assert.match(publicSettings, /hasBotToken:\s*botTokenAvailable\(\)/);
  assert.match(publicSettings, /hasSupabaseSession:\s*!!telegramSupabaseSession/);
  assert.doesNotMatch(publicSettings, /credentialSource/);
  assert.doesNotMatch(publicSettings, /\b(?:accessToken|refreshToken|botToken|password|email):/i);

  assert.match(saver, /writeJsonFile\(botSettingsPath,\s*next\)/);
  assert.doesNotMatch(saver, /token|password|email|accessToken|refreshToken|cipher/i);
  assert.doesNotMatch(mainSource, /supabasePasswordCipher/);
});

test("Telegram uses the active app session and has no dedicated login form", () => {
  const settingsStart = rendererSource.indexOf("function SettingsView");
  const settingsView = rendererSource.slice(settingsStart);

  assert.match(preloadSource, /syncTelegramBotSession:\s*\(session\)\s*=>\s*ipcRenderer\.invoke\("glass-orders:sync-telegram-session",\s*session\)/);
  assert.match(rendererSource, /client\.auth\.getSession\(\)/);
  assert.match(rendererSource, /const payload = session/);
  assert.match(rendererSource, /syncTelegramBotSession\(payload\)/);
  assert.match(settingsView, /شغّل البوت لمتابعة الطلبات والتقارير عبر Telegram/);
  assert.match(settingsView, /تشغيل البوت متاح من تطبيق Windows/);
  assert.doesNotMatch(
    settingsView,
    /Telegram Bot Token|حفظ بيانات البوت|supabaseEmail|supabasePassword|botCredentialForm|BOT_TOKEN|\.env|server\/telegramBot|جلسة Supabase|بيانات دخول مستقلة|سجل بوت Telegram|التحديثات تعمل تلقائياً|ملف التحديث المناسب/
  );

  assert.match(mainSource, /TELEGRAM_SUPABASE_ACCESS_TOKEN:\s*runSession\.accessToken/);
  assert.match(mainSource, /TELEGRAM_SUPABASE_REFRESH_TOKEN:\s*runSession\.refreshToken/);
  assert.match(mainSource, /GLASS_ORDERS_BOT_STATE_PATH:\s*botTopicStatePath/);
  assert.doesNotMatch(mainSource, /TELEGRAM_SUPABASE_EMAIL|TELEGRAM_SUPABASE_PASSWORD/);
  assert.match(botSource, /client\.auth\.setSession\(\{/);
  assert.match(botSource, /access_token:\s*supabaseAccessToken/);
  assert.match(botSource, /refresh_token:\s*supabaseRefreshToken/);
  assert.doesNotMatch(botSource, /signInWithPassword|TELEGRAM_SUPABASE_EMAIL|TELEGRAM_SUPABASE_PASSWORD/);
  assert.match(fallbackServerSource, /TELEGRAM_SUPABASE_ACCESS_TOKEN:\s*options\.accessToken/);
  assert.match(fallbackServerSource, /TELEGRAM_SUPABASE_REFRESH_TOKEN:\s*options\.refreshToken/);
});

test("Telegram refreshes its helper only when the signed-in session changes", () => {
  const syncSession = functionSource(mainSource, "syncTelegramBotSession");

  assert.match(mainSource, /function telegramSessionsMatch\(/);
  assert.match(syncSession, /const sessionChanged = !telegramSessionsMatch\(telegramSupabaseSession, normalized\)/);
  assert.match(syncSession, /Telegram bot session refreshed; restarting helper\./);
  assert.match(syncSession, /await stopTelegramBot\(\{ remember: false \}\)/);
  assert.match(syncSession, /return startTelegramBot\(\{ \.\.\.normalized, remember: false \}\)/);
});

test("packaged bot reads its token from telegram_excel_bot and stops retrying configuration failures", () => {
  assert.match(mainSource, /readBotFolderEnv\(filePath = path\.join\(botAssetsDir\(\),\s*"\.env"\)\)/);
  assert.match(mainSource, /folderEnv\.BOT_TOKEN/);
  assert.doesNotMatch(mainSource, /TELEGRAM_BOT_TOKEN:\s*runSession|TELEGRAM_BOT_TOKEN:\s*options/);
  assert.match(mainSource, /startupFailed = telegramRestartBlocked \|\| telegramBotState === "failed" \|\| code === 2/);
  assert.match(botSource, /BOT_STATUS:failed/);
  assert.match(botSource, /process\.exitCode = 2/);
  assert.match(botSource, /readEnvFile\(path\.join\(botDir,\s*"\.env"\)\)/);
  assert.match(botSource, /env\.BOT_TOKEN/);

  const packagedBotEnvResource = packageJson.build.extraResources.find((entry) => entry.from === "telegram_excel_bot/.env");
  assert.equal(packagedBotEnvResource, undefined);
  assert.ok(!packageJson.build.extraResources.some((entry) => /\.xlsm$/i.test(entry.from) || entry.filter?.some((item) => /\.xlsm$/i.test(item))));
  assert.match(mainSource,/safeStorage\.encryptString\(token\)/);
  assert.match(mainSource,/BOT_TOKEN: configuredBotToken\(\)/);
});

test("Telegram resolves relative workbook settings beside its bot assets", () => {
  const resolver = functionSource(botSource, "resolveBotAssetPath");

  assert.match(resolver, /path\.isAbsolute\(specified\) \? specified : path\.resolve\(botDir, specified\)/);
  assert.match(botSource, /env\.GLASS_ORDERS_WORKBOOK_PATH \|\| env\.EXCEL_FILE/);
  assert.match(botSource, /path\.join\(botDir, "طلب شراء زجاج\.xlsm"\)/);
});

test("Excel helpers read a filesystem buffer instead of unsupported ESM path loading", () => {
  assert.match(botSource, /XLSX\.read\(fs\.readFileSync\(workbookPath\), \{ type: "buffer", cellDates: true \}\)/);
  assert.match(fallbackServerSource, /XLSX\.read\(fs\.readFileSync\(filePath\), \{ type: "buffer", cellDates: true \}\)/);
  assert.doesNotMatch(botSource, /XLSX\.readFile\(/);
  assert.doesNotMatch(fallbackServerSource, /XLSX\.readFile\(/);
});

test("Telegram order lookups reload data and report workflow status separately from receipt progress", () => {
  const handleMessage = functionSource(botSource, "handleMessage");
  const loadSupabase = functionSource(botSource, "loadSupabase");
  const searchReply = functionSource(botSource, "searchReply");
  const totalOrderCostForRows = functionSource(botSource, "totalOrderCostForRows");

  assert.match(botSource, /async function refreshDataSourceForRequest\(\)/);
  assert.match(handleMessage, /await refreshDataSourceForRequest\(\)/);
  assert.match(loadSupabase, /hasAnyExplicitReceived/);
  assert.match(loadSupabase, /legacyReceivedRemaining/);
  assert.match(loadSupabase, /"حالة الاوردرات":\s*statusLabel\(order\.status\)/);
  assert.match(loadSupabase, /const totalOrderCost = effectiveSupplierOrderCost\(order\)/);
  assert.match(loadSupabase, /"إجمالي تكلفة الطلب": totalOrderCost/);
  assert.doesNotMatch(loadSupabase, /normalizeArabic\(order\.status\)\s*===\s*"collected"\s*\?\s*0/);
  assert.match(searchReply, /حالة الطلب:/);
  assert.match(searchReply, /حالة الاستلام:/);
  assert.match(searchReply, /إجمالي تكلفة الطلب:/);
  assert.match(searchReply, /const totalCost = totalOrderCostForRows\(matches\)/);
  assert.doesNotMatch(searchReply, /سعر الإذن:/);
  assert.match(totalOrderCostForRows, /إجمالي تكلفة الطلب/);
  assert.match(totalOrderCostForRows, /find\(\(value\) => value !== null\)/);
  assert.match(totalOrderCostForRows, /lineCosts\.reduce/);
  assert.match(botSource, /supplier_lump_sum_cost/);
  assert.match(botSource, /function effectiveSupplierOrderCost\(/);
});

test("partial Supabase configuration keeps Excel reports available", () => {
  const loadDataSource = functionSource(botSource, "loadDataSource");

  assert.match(botSource, /function hasSupabaseStatusSession\(\)/);
  assert.match(botSource, /function hasPartialSupabaseStatusSession\(\)/);
  assert.match(loadDataSource, /if \(hasSupabaseStatusSession\(\)\) return loadSupabase\(\)/);
  assert.match(loadDataSource, /if \(hasPartialSupabaseStatusSession\(\) && !warnedAboutExcelOnlyMode\)/);
  assert.match(loadDataSource, /return loadWorkbook\(\)/);
  assert.match(loadDataSource, /restore live order data/);
});

test("Telegram keeps pending messages and replies without unsolicited status controls", () => {
  const restoreState = functionSource(botSource, "restoreTopicThreadState");
  const handleMessage = functionSource(botSource, "handleMessage");
  const handleUpdate = functionSource(botSource, "handleUpdate");
  const processPendingUpdates = functionSource(botSource, "processPendingUpdates");
  const refreshDataSourceForRequest = functionSource(botSource, "refreshDataSourceForRequest");
  const main = functionSource(botSource, "main");

  assert.match(botSource, /deleteWebhook", \{ drop_pending_updates: false \}/);
  assert.match(botSource, /allowed_updates:\s*\["message"\]/);
  assert.match(botSource, /const botStatePath = env\.GLASS_ORDERS_BOT_STATE_PATH/);
  assert.match(botSource, /restoreTopicThreadState\(\);/);
  assert.match(restoreState, /fs\.readFileSync\(botStatePath, "utf8"\)/);
  assert.match(restoreState, /lastProcessedUpdateId = validUpdateId\(persisted\.lastProcessedUpdateId\)/);
  assert.match(botSource, /persistTopicThreadState\(\)/);
  assert.match(handleMessage, /await refreshDataSourceForRequest\(\)/);
  assert.doesNotMatch(handleUpdate, /catch/);
  assert.match(processPendingUpdates, /await handleUpdate\(update\);\s*checkpointProcessedUpdate\(update\);/);
  assert.match(main, /let offset = nextTelegramUpdateOffset\(\)/);
  assert.match(main, /await processPendingUpdates\(updates\);\s*offset = nextTelegramUpdateOffset\(\);/);
  assert.doesNotMatch(main, /offset = Math\.max\(offset/);
  assert.match(refreshDataSourceForRequest, /if \(dataRefreshPromise\) return dataRefreshPromise/);
  assert.match(refreshDataSourceForRequest, /BOT_DATA_CACHE_MS/);
  assert.match(botSource, /async function telegramRequest\(/);
  assert.match(botSource, /controller\.abort\(\)/);
  assert.doesNotMatch(botSource, /callback_query|inline_keyboard|reply_markup|statusButtonsForOrder|updateSupabaseOrderStatus|randomUUID/);
});
