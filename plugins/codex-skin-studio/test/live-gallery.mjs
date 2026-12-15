import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, "../runtime/scripts/server.mjs");
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "codex-skin-live-"));
const PORT = 19471;
const CDP_PORT = 19336;
const env = {
  ...process.env,
  CODEX_SKIN_STUDIO_STATE: STATE,
  CODEX_SKIN_STUDIO_THEME_ROOT: path.join(STATE, "themes"),
  CODEX_SKIN_STUDIO_PORT: String(PORT),
  CODEX_SKIN_STUDIO_CDP_PORT: String(CDP_PORT),
};

const child = spawn(process.execPath, [SERVER], {
  cwd: path.dirname(SERVER),
  env,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let logs = "";
child.stdout.on("data", (chunk) => {
  logs += chunk;
});
child.stderr.on("data", (chunk) => {
  logs += chunk;
});

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/health`);
      if (response.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Server did not start:\n${logs}`);
}

async function api(urlPath, options) {
  const response = await fetch(`http://127.0.0.1:${PORT}${urlPath}`, options);
  const payload = await response.json();
  assert.equal(response.ok, true, payload.message || JSON.stringify(payload));
  return payload;
}

try {
  await waitForServer();
  const gallery = await api("/api/gallery?limit=3&offset=0&q=jade");
  assert.ok(Array.isArray(gallery.items));
  assert.ok(gallery.total >= 1);
  const selected = gallery.items.find((item) => item.compatible);
  assert.ok(selected, "Expected at least one compatible gallery item");

  const thumbnail = await fetch(`http://127.0.0.1:${PORT}${selected.thumb}`);
  assert.equal(thumbnail.ok, true);

  const applied = await api("/api/gallery/apply", {
    method: "POST",
    headers: { "content-type": "application/json", origin: `http://127.0.0.1:${PORT}` },
    body: JSON.stringify({
      id: selected.id,
      themeId: selected.themeId,
      slug: selected.slug,
      name: selected.name,
    }),
  });
  assert.equal(applied.needsRestart, true);

  const state = await api("/api/state");
  assert.ok(state.themes.some((theme) => theme.name === selected.name));
  const preview = await fetch(`http://127.0.0.1:${PORT}${state.themes.find((theme) => theme.name === selected.name).image}`);
  assert.equal(preview.ok, true);
  const payloadCheck = spawnSync(
    process.execPath,
    [
      path.resolve(HERE, "../runtime/scripts/injector.mjs"),
      "--check-payload",
      "--theme-dir",
      path.join(STATE, "active-theme"),
    ],
    { encoding: "utf8", env }
  );
  assert.equal(payloadCheck.status, 0, payloadCheck.stderr || payloadCheck.stdout);
  assert.equal(JSON.parse(payloadCheck.stdout).pass, true);
  console.log(JSON.stringify({
    pass: true,
    galleryTotal: gallery.total,
    imported: selected.name,
    savedThemeCount: state.themes.length,
  }, null, 2));
} finally {
  const manager = JSON.parse(fs.readFileSync(path.join(STATE, "manager.json"), "utf8"));
  await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-studio-token": manager.token,
    },
    body: "{}",
  }).catch(() => {});
  await sleep(300);
  child.kill();
  fs.rmSync(STATE, { recursive: true, force: true });
}
