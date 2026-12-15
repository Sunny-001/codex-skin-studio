import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, "../runtime/scripts/server.mjs");
const { getBrowserIdentity } = await import("../runtime/scripts/injector-client.mjs");
const cdpPort = Number(process.env.CODEX_SKIN_TEST_CDP_PORT || 9335);
const identity = await getBrowserIdentity(cdpPort);
if (!identity) {
  console.log(JSON.stringify({ pass: true, skipped: true, reason: "No verified loopback CDP endpoint." }));
  process.exit(0);
}

const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "codex-skin-cdp-"));
fs.writeFileSync(path.join(STATE, "native-mode"), "test\n", "utf8");
const PORT = 19473;
const env = {
  ...process.env,
  CODEX_SKIN_STUDIO_STATE: STATE,
  CODEX_SKIN_STUDIO_THEME_ROOT: path.join(STATE, "themes"),
  CODEX_SKIN_STUDIO_PORT: String(PORT),
  CODEX_SKIN_STUDIO_CDP_PORT: String(cdpPort),
};
const child = spawn(process.execPath, [SERVER], {
  cwd: path.dirname(SERVER),
  env,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

try {
  let state = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      if (response.ok) {
        state = await response.json();
        break;
      }
    } catch {}
    await sleep(200);
  }
  assert.ok(state, "Manager did not start");
  assert.equal(state.live, true);
  assert.equal(state.nativeMode, true);
  console.log(JSON.stringify({ pass: true, live: state.live, nativeMode: state.nativeMode }));
} finally {
  const manager = JSON.parse(fs.readFileSync(path.join(STATE, "manager.json"), "utf8"));
  await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-studio-token": manager.token },
    body: "{}",
  }).catch(() => {});
  await sleep(300);
  child.kill();
  fs.rmSync(STATE, { recursive: true, force: true });
}
