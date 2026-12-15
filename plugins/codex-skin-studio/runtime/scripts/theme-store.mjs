import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ASSETS_ROOT,
  ACTIVE_THEME_DIR,
  RUNTIME_ROOT,
  STATE_ROOT,
  ensureStateRoot,
  readJson,
  writeJsonAtomic,
} from "./common.mjs";
import { readZipEntries } from "./zip.mjs";

const injectorModule = await import(pathToFileURL(path.join(RUNTIME_ROOT, "scripts", "injector.mjs")).href);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_THEME_JSON_BYTES = 64 * 1024;
const MAX_THEME_CSS_BYTES = 256 * 1024;
const SAFE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const RESERVED_KEY_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function fail(message) {
  throw new Error(message);
}

function safeRelativePath(value) {
  if (typeof value !== "string" || !value) return false;
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  const segments = normalized.split("/");
  return segments.every((segment) =>
    segment &&
    segment !== "." &&
    segment !== ".." &&
    !/[<>:"|?*\x00-\x1f]/.test(segment) &&
    !/[. ]$/.test(segment) &&
    !RESERVED_KEY_PATTERN.test(segment)
  );
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value || ""));
  if (!match) return null;
  return {
    numbers: match.slice(1, 4).map(Number),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left.numbers[index] !== right.numbers[index]) {
      return left.numbers[index] < right.numbers[index] ? -1 : 1;
    }
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    if (left.prerelease.length === right.prerelease.length) return 0;
    return left.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (/^\d+$/.test(leftPart) && /^\d+$/.test(rightPart)) {
      const difference = Number(leftPart) - Number(rightPart);
      if (difference !== 0) return difference < 0 ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}

function slugify(value) {
  const ascii = String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return ascii || `theme-${Date.now().toString(36)}`;
}

function chooseThemeKey(preferred, theme) {
  const candidates = [preferred, theme?.id, theme?.name];
  for (const candidate of candidates) {
    const value = String(candidate || "").trim();
    if (
      SAFE_KEY_PATTERN.test(value) &&
      !value.includes("..") &&
      !RESERVED_KEY_PATTERN.test(value) &&
      !/[. ]$/.test(value)
    ) {
      return value.toLowerCase();
    }
  }
  let key = slugify(theme?.id || theme?.name);
  if (RESERVED_KEY_PATTERN.test(key)) key = `theme-${key}`;
  return key;
}

function findThemeRoot(entries) {
  const paths = entries.map((entry) => entry.path);
  if (paths.includes("theme.json")) return "";
  const firstSegments = new Set(paths.map((entry) => entry.split("/")[0]));
  if (firstSegments.size !== 1) fail("主题包根目录含多个顶层目录，无法确定主题位置。");
  const prefix = `${[...firstSegments][0]}/`;
  if (!paths.every((entry) => entry.startsWith(prefix))) {
    fail("主题包文件不在同一个顶层目录中。");
  }
  const stripped = paths.map((entry) => entry.slice(prefix.length));
  if (!stripped.includes("theme.json")) fail("主题包缺少 theme.json。");
  return prefix;
}

function normalizeThemeEntries(entries) {
  const prefix = findThemeRoot(entries);
  const normalized = entries.map((entry) => ({
    path: prefix ? entry.path.slice(prefix.length) : entry.path,
    data: entry.data,
  }));
  const unique = new Set();
  for (const entry of normalized) {
    const key = entry.path.toLowerCase();
    if (unique.has(key)) fail(`主题包包含重复文件：${entry.path}`);
    unique.add(key);
  }
  return normalized;
}

function validateManifest(manifest, files, imageName, themeJson) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    fail("manifest.json 格式无效。");
  }
  if (manifest.packageVersion !== 1) fail("仅支持 packageVersion 1 的主题包。");
  if (typeof manifest.themeId === "string" && themeJson.id && manifest.themeId !== themeJson.id) {
    fail("manifest.json 的 themeId 与 theme.json 不一致。");
  }
  if (typeof manifest.minClientVersion === "string") {
    const minimum = parseVersion(manifest.minClientVersion);
    const current = parseVersion(injectorModule.SKIN_VERSION);
    if (!minimum || !current || compareVersions(current, minimum) < 0) {
      fail(`主题要求渲染器 ${manifest.minClientVersion}，当前为 ${injectorModule.SKIN_VERSION}。`);
    }
  }
  if (Array.isArray(manifest.platforms) && !manifest.platforms.includes("windows")) {
    fail("该主题包未声明支持 Windows。");
  }
  if (!Array.isArray(manifest.files) || manifest.files.length < 3 || manifest.files.length > 32) {
    fail("manifest.json 的文件列表无效。");
  }
  const declared = new Map();
  for (const file of manifest.files) {
    if (!file || typeof file !== "object" || !safeRelativePath(file.path)) {
      fail("manifest.json 包含不安全或不存在的文件路径。");
    }
    const key = file.path.toLowerCase();
    if (declared.has(key)) fail(`manifest.json 重复声明文件：${file.path}`);
    declared.set(key, file);
  }
  const required = ["theme.json", "theme.css", imageName.toLowerCase()];
  for (const name of required) {
    if (!declared.has(name)) fail(`manifest.json 缺少必需文件：${name}`);
  }
  const actual = new Map(
    [...files.entries()]
      .filter(([name]) => name.toLowerCase() !== "manifest.json")
      .map(([name, data]) => [name.toLowerCase(), data])
  );
  for (const [name, data] of actual) {
    const file = declared.get(name);
    if (!file) fail(`主题包包含 manifest.json 未声明的文件：${name}`);
    if (!Number.isSafeInteger(file.bytes) || file.bytes !== data.length) {
      fail(`manifest.json 文件大小不匹配：${name}`);
    }
    if (typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(file.sha256) ||
        file.sha256.toLowerCase() !== sha256(data)) {
      fail(`manifest.json SHA-256 不匹配：${name}`);
    }
  }
  for (const name of declared.keys()) {
    if (!actual.has(name)) fail(`manifest.json 声明的文件不存在：${name}`);
  }
}

async function validateStagedTheme(directory) {
  return injectorModule.loadTheme(directory, {
    preferencesPath: path.join(STATE_ROOT, "theme-preferences.json"),
  });
}

export function ensureThemeRoot(themeRoot) {
  fs.mkdirSync(themeRoot, { recursive: true });
  const existing = fs.readdirSync(themeRoot, { withFileTypes: true }).filter((entry) =>
    entry.isDirectory() && !entry.name.startsWith(".")
  );
  if (existing.length > 0) return;
  const starter = path.join(ASSETS_ROOT, "starter-theme");
  if (!fs.existsSync(path.join(starter, "theme.json"))) return;
  const destination = path.join(themeRoot, "studio-midnight");
  fs.cpSync(starter, destination, { recursive: true });
}

export function listThemes(themeRoot) {
  let entries = [];
  try {
    entries = fs.readdirSync(themeRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const themes = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = path.join(themeRoot, entry.name);
    const theme = readJson(path.join(directory, "theme.json"));
    if (!theme || typeof theme !== "object" || typeof theme.name !== "string") continue;
    const imageName = typeof theme.image === "string" ? path.basename(theme.image) : "";
    const imageExists = imageName && fs.existsSync(path.join(directory, imageName));
    themes.push({
      key: entry.name,
      id: typeof theme.id === "string" ? theme.id : entry.name,
      name: theme.name,
      appearance: theme.appearance || "dark",
      image: imageExists ? `/api/preview/${encodeURIComponent(entry.name)}` : null,
      colors: theme.colors || null,
    });
  }
  return themes.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}

export function getThemePreviewPath(themeRoot, key) {
  if (!SAFE_KEY_PATTERN.test(key) || key.includes("..") || key !== path.basename(key)) return null;
  const directory = path.join(themeRoot, key);
  const theme = readJson(path.join(directory, "theme.json"));
  const imageName = typeof theme?.image === "string" ? path.basename(theme.image) : "";
  if (!imageName || !safeRelativePath(imageName)) return null;
  const imagePath = path.join(directory, imageName);
  return fs.existsSync(imagePath) && fs.statSync(imagePath).isFile() ? imagePath : null;
}

export async function importThemeArchive({
  archive,
  expectedSha256 = null,
  preferredKey = null,
  themeRoot,
}) {
  if (!Buffer.isBuffer(archive) || archive.length < 1) fail("主题包为空。");
  if (expectedSha256) {
    if (!/^[a-f0-9]{64}$/i.test(expectedSha256) || sha256(archive) !== expectedSha256.toLowerCase()) {
      fail("下载的主题包 SHA-256 校验失败。");
    }
  }
  ensureThemeRoot(themeRoot);
  const entries = normalizeThemeEntries(readZipEntries(archive));
  const files = new Map(entries.map((entry) => [entry.path, entry.data]));
  for (const [name, data] of files) {
    if (!safeRelativePath(name) || name.includes("/")) {
      fail(`主题包根目录包含不允许的文件：${name}`);
    }
    if (data.length > 32 * 1024 * 1024) fail(`主题包文件过大：${name}`);
  }

  const themeBytes = files.get("theme.json");
  const cssBytes = files.get("theme.css");
  if (!themeBytes || themeBytes.length < 1 || themeBytes.length > MAX_THEME_JSON_BYTES) {
    fail("主题包缺少有效的 theme.json。");
  }
  if (!cssBytes || cssBytes.length < 1 || cssBytes.length > MAX_THEME_CSS_BYTES) {
    fail("主题包缺少有效的 theme.css。");
  }
  let themeJson;
  try {
    themeJson = JSON.parse(themeBytes.toString("utf8"));
  } catch {
    fail("theme.json 不是有效的 JSON。");
  }
  if (!themeJson || typeof themeJson !== "object" || Array.isArray(themeJson)) {
    fail("theme.json 根节点必须是对象。");
  }
  if (themeJson.schemaVersion !== 1) fail("theme.json 必须使用 schemaVersion 1。");
  const imageName = typeof themeJson.image === "string" ? path.basename(themeJson.image) : "";
  if (
    !imageName ||
    imageName !== themeJson.image ||
    !safeRelativePath(imageName) ||
    imageName.includes("/") ||
    !/\.(png|jpe?g|webp)$/i.test(imageName)
  ) {
    fail("theme.json 的 image 必须是主题根目录内的 PNG、JPEG 或 WebP 文件名。");
  }
  const imageBytes = files.get(imageName);
  if (!imageBytes || imageBytes.length < 1 || imageBytes.length > MAX_IMAGE_BYTES) {
    fail("主题包缺少有效的背景图片，或图片超过 10 MB。");
  }

  const allowedFiles = new Set(["theme.json", "theme.css", imageName, "manifest.json"]);
  for (const name of files.keys()) {
    if (!allowedFiles.has(name)) fail(`主题包包含不允许的额外文件：${name}`);
  }
  if (files.has("manifest.json")) {
    let manifest;
    try {
      manifest = JSON.parse(files.get("manifest.json").toString("utf8"));
    } catch {
      fail("manifest.json 不是有效的 JSON。");
    }
    validateManifest(manifest, files, imageName, themeJson);
  }

  const staging = path.join(themeRoot, `.import-${crypto.randomUUID()}`);
  fs.mkdirSync(staging, { recursive: false });
  try {
    for (const [name, data] of files) {
      fs.writeFileSync(path.join(staging, name), data);
    }
    const loaded = await validateStagedTheme(staging);
    const key = chooseThemeKey(preferredKey || themeJson.slug, loaded.theme);
    const destination = path.join(themeRoot, key);
    if (path.dirname(destination) !== path.resolve(themeRoot)) fail("主题目录名无效。");
    const backup = path.join(themeRoot, `.backup-${crypto.randomUUID()}`);
    let movedExisting = false;
    try {
      if (fs.existsSync(destination)) {
        fs.renameSync(destination, backup);
        movedExisting = true;
      }
      fs.renameSync(staging, destination);
    } catch (error) {
      if (movedExisting && !fs.existsSync(destination) && fs.existsSync(backup)) {
        fs.renameSync(backup, destination);
      }
      throw error;
    }
    if (movedExisting) fs.rmSync(backup, { recursive: true, force: true });
    return {
      key,
      name: loaded.theme.name,
      id: loaded.theme.id,
      appearance: loaded.theme.appearance,
    };
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
}

export async function prepareActiveTheme(themeRoot, key) {
  if (!SAFE_KEY_PATTERN.test(key) || key.includes("..") || key !== path.basename(key)) {
    fail("主题标识无效。");
  }
  const source = path.join(themeRoot, key);
  const loaded = await validateStagedTheme(source);
  const imageName = path.basename(loaded.imagePath);
  const files = ["theme.json", "theme.css", imageName];
  for (const name of files) {
    const filePath = path.join(source, name);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      fail(`主题缺少文件：${name}`);
    }
  }
  ensureStateRoot();
  const staging = path.join(STATE_ROOT, `.active-${crypto.randomUUID()}`);
  fs.mkdirSync(staging, { recursive: false });
  try {
    for (const name of files) {
      fs.copyFileSync(path.join(source, name), path.join(staging, name));
    }
    await validateStagedTheme(staging);
    const backup = path.join(STATE_ROOT, `.active-backup-${crypto.randomUUID()}`);
    let movedExisting = false;
    try {
      if (fs.existsSync(ACTIVE_THEME_DIR)) {
        fs.renameSync(ACTIVE_THEME_DIR, backup);
        movedExisting = true;
      }
      fs.renameSync(staging, ACTIVE_THEME_DIR);
    } catch (error) {
      if (movedExisting && !fs.existsSync(ACTIVE_THEME_DIR) && fs.existsSync(backup)) {
        fs.renameSync(backup, ACTIVE_THEME_DIR);
      }
      throw error;
    }
    if (movedExisting) fs.rmSync(backup, { recursive: true, force: true });
    return loaded.theme;
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function getActiveThemeName() {
  const active = readJson(path.join(ACTIVE_THEME_DIR, "theme.json"));
  return typeof active?.name === "string" ? active.name : null;
}

export function saveSettings(settings) {
  ensureStateRoot();
  writeJsonAtomic(path.join(STATE_ROOT, "settings.json"), settings);
}
