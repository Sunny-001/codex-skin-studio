import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const RUNTIME_ROOT = path.resolve(HERE, "..");
export const PLUGIN_ROOT = path.resolve(RUNTIME_ROOT, "..");
export const ASSETS_ROOT = path.join(RUNTIME_ROOT, "assets");
export const STATE_ROOT = path.resolve(
  process.env.CODEX_SKIN_STUDIO_STATE ||
    path.join(
      process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.cwd(), "AppData", "Local"),
      "CodexSkinStudio"
    )
);
export const SETTINGS_PATH = path.join(STATE_ROOT, "settings.json");
export const MANAGER_STATE_PATH = path.join(STATE_ROOT, "manager.json");
export const NATIVE_FLAG_PATH = path.join(STATE_ROOT, "native-mode");
export const OPEN_MANAGER_FLAG_PATH = path.join(STATE_ROOT, "open-manager-next");
export const ACTIVE_THEME_DIR = path.join(STATE_ROOT, "active-theme");

export function ensureStateRoot() {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
}

export function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, filePath);
}

export function readPluginVersion() {
  const manifest = readJson(path.join(PLUGIN_ROOT, ".codex-plugin", "plugin.json"), {});
  return typeof manifest.version === "string" && manifest.version ? manifest.version : "0.0.0";
}

function parsePort(value, fallback, label) {
  const port = Number(value ?? fallback);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${label} must be an integer from 1024 to 65535.`);
  }
  return port;
}

function readSettingsFile() {
  const raw = readJson(SETTINGS_PATH, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw;
}

export function getSettings() {
  ensureStateRoot();
  const stored = readSettingsFile();
  const themeRoot = path.resolve(
    process.env.CODEX_SKIN_STUDIO_THEME_ROOT ||
      (typeof stored.themeRoot === "string" && stored.themeRoot.trim() ? stored.themeRoot : "") ||
      path.join(STATE_ROOT, "themes")
  );
  const port = parsePort(
    process.env.CODEX_SKIN_STUDIO_PORT ?? stored.port,
    9470,
    "Manager port"
  );
  const cdpPort = parsePort(
    process.env.CODEX_SKIN_STUDIO_CDP_PORT ?? stored.cdpPort,
    9335,
    "CDP port"
  );
  const galleryApi = String(
    process.env.CODEX_SKIN_STUDIO_GALLERY_API ||
      stored.galleryApi ||
      "https://api.dreamskin.cc"
  ).replace(/\/+$/, "");
  let parsedGallery;
  try {
    parsedGallery = new URL(galleryApi);
  } catch {
    throw new Error("Gallery API must be a valid HTTPS URL.");
  }
  if (parsedGallery.protocol !== "https:") {
    throw new Error("Gallery API must use HTTPS.");
  }
  return { themeRoot, port, cdpPort, galleryApi };
}

export function getPaths() {
  const settings = getSettings();
  return {
    stateRoot: STATE_ROOT,
    themeRoot: settings.themeRoot,
    activeTheme: ACTIVE_THEME_DIR,
    settings,
    injector: path.join(RUNTIME_ROOT, "scripts", "injector.mjs"),
    launcherSource: path.join(ASSETS_ROOT, "launcher.js"),
    ui: path.join(ASSETS_ROOT, "ui.html"),
    codexControl: path.join(RUNTIME_ROOT, "scripts", "codex-control.ps1"),
    openScript: path.join(RUNTIME_ROOT, "scripts", "open.mjs"),
  };
}

export function clearNativeMode() {
  try {
    fs.rmSync(NATIVE_FLAG_PATH, { force: true });
  } catch {}
}

export function enterNativeMode() {
  ensureStateRoot();
  fs.writeFileSync(NATIVE_FLAG_PATH, `${new Date().toISOString()}\n`, "utf8");
}

export function isNativeMode() {
  return fs.existsSync(NATIVE_FLAG_PATH);
}

export function requestOpenManager() {
  ensureStateRoot();
  fs.writeFileSync(OPEN_MANAGER_FLAG_PATH, `${new Date().toISOString()}\n`, "utf8");
}

export function consumeOpenManagerRequest() {
  try {
    fs.rmSync(OPEN_MANAGER_FLAG_PATH, { force: true });
    return true;
  } catch {
    return false;
  }
}
