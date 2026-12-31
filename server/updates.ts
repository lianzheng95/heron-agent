/**
 * Product update checks.
 *
 * Heron is local-first: an update is an installer-level operation, never a
 * silent write into the app folder. This service only *detects* releases,
 * records one notification-centre entry per version, and exposes enough
 * metadata for the desktop shell to download/verify the installer on demand.
 *
 * Compatibility rules:
 * - The check never touches user data, the SQLite database or task history.
 * - A release can declare `minSupportedVersion` / `mandatory` (manifest fields,
 *   or `<!-- minSupportedVersion: x.y.z -->` / `<!-- mandatory: true -->` in a
 *   GitHub release body); older installs are told to use the full installer.
 * - Before installing, the UI runs `/api/updates/preflight` (running tasks) and
 *   `/api/updates/backup` (one consistent SQLite backup per user profile).
 * - Database migrations stay additive/forward-only, take a pre-upgrade snapshot,
 *   and the installer keeps `workspace/<user>/` outside the program folder.
 */
import fs from "node:fs";
import path from "node:path";
import { VERSION } from "./version.js";

export interface UpdateRelease {
  version: string;
  name: string;
  notes: string;
  releaseUrl: string;
  downloadUrl?: string;
  sha256?: string;
  publishedAt?: string;
  minSupportedVersion?: string;
  mandatory?: boolean;
  assetName?: string;
  /** Byte size of the installer asset when the feed reports it. */
  assetSize?: number;
}

export type UpdateTrigger = "startup" | "daily" | "manual";

export interface UpdateSnapshot {
  currentVersion: string;
  latest?: UpdateRelease;
  available: boolean;
  compatible: boolean;
  checkedAt?: string;
  checkedBy?: UpdateTrigger;
  error?: string;
  /** The feed answered "no release published yet" (GitHub 404). Not an error. */
  noRelease: boolean;
  feedUrl: string;
  dailyAt: string;
  nextCheckAt?: string;
  lastNotifiedVersion?: string;
  /** True when the latest release is newer but requires a newer base install. */
  requiresManualInstall: boolean;
  /** When this server process started; lets the UI tell whether this launch's check ran. */
  serviceStartedAt: string;
  /** True once the check triggered by this launch has finished (successfully or not). */
  startupCheckDone: boolean;
}

interface PersistedUpdateState {
  checkedAt?: string;
  checkedBy?: UpdateTrigger;
  latest?: UpdateRelease;
  error?: string;
  noRelease?: boolean;
  notifiedVersions: string[];
  lastDailyCheck?: string;
}

export interface UpdateServiceOptions {
  currentVersion?: string;
  stateFile: string;
  feedUrl?: string;
  dailyAt?: string;
  startupDelayMs?: number;
  timeoutMs?: number;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Called once per newly discovered version, after state is persisted. */
  onUpdate?: (release: UpdateRelease, snapshot: UpdateSnapshot) => void | Promise<void>;
}

const PUBLIC_RELEASE_FEED = "https://api.github.com/repos/lianzheng95/heron-agent/releases/latest";
export const DEFAULT_UPDATE_FEED = process.env.HERON_UPDATE_FEED_URL?.trim() || PUBLIC_RELEASE_FEED;
export const DEFAULT_DAILY_AT = "09:00";

/* -------------------------------------------------------------------------- */
/* Semver                                                                     */
/* -------------------------------------------------------------------------- */

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  pre: string;
}

export function parseVersion(raw: unknown): ParsedVersion | undefined {
  const value = String(raw ?? "")
    .trim()
    .replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? "",
  };
}

/** Standard semver precedence; pre-release sorts before the same stable version. */
export function compareVersions(left: unknown, right: unknown): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return String(left).localeCompare(String(right));
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  return a.pre.localeCompare(b.pre, "en", { numeric: true });
}

export function isNewerVersion(candidate: unknown, current: unknown): boolean {
  return compareVersions(candidate, current) > 0;
}

/* -------------------------------------------------------------------------- */
/* Manifest parsing                                                           */
/* -------------------------------------------------------------------------- */

/** A custom endpoint may have credentials even in its path. Only advertise
 * the origin. The original URL is kept private for actual feed requests. */
export function publicFeedUrl(raw: string): string {
  if (raw === PUBLIC_RELEASE_FEED) return raw;
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) ? url.origin : "";
  } catch {
    return "";
  }
}

function updateErrorMessage(message: string): string {
  if (/^更新源返回 HTTP \d{3}$/.test(message) || message === "更新源返回的版本清单无法解析") return message;
  const limited = /^更新源暂时拒绝访问（HTTP (403|429)，/.exec(message);
  return limited ? "更新源暂时拒绝访问（HTTP " + limited[1] + "，可能触发了 GitHub 访问频率限制），稍后会自动重试" :
    "检查更新失败，请检查网络与更新源配置";
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Files that ride along in a release but are never something a user installs. */
const NON_INSTALLER = /(portable|\.blockmap$|\.ya?ml$|\.sig$|\.asc$|sha256|checksums?|\.txt$|\.json$|debug)/i;

const ARM64_NAME = /(arm64|aarch64)/i;
const X64_NAME = /(x64|x86_64|amd64|win64)/i;
const IA32_NAME = /(ia32|x86(?!_64)|win32)/i;

interface AssetPick {
  url: string;
  name: string;
  sha256?: string;
  size?: number;
}

/**
 * Choose the installer for *this* machine. Heron ships as an installed app
 * only: NSIS `Setup.exe` on Windows, `.dmg` on macOS, `.AppImage` on Linux.
 * Portable builds, blockmaps and updater metadata are never selected, and an
 * asset for another OS/CPU is never offered (the UI falls back to the release
 * page instead).
 */
export function pickInstallerAsset(
  assets: unknown[],
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): AssetPick | undefined {
  const candidates: Array<AssetPick & { score: number }> = [];
  for (const raw of assets) {
    const asset = record(raw);
    if (!asset) continue;
    const url = str(asset.browser_download_url ?? asset.downloadUrl ?? asset.url);
    const name = str(asset.name ?? asset.filename) || decodeURIComponent(url.split("/").pop() ?? "");
    if (!/^https?:\/\//i.test(url) || !name || NON_INSTALLER.test(name)) continue;

    let score = 0;
    if (platform === "win32") {
      if (/\.exe$/i.test(name)) score = /setup|install/i.test(name) ? 100 : 80;
      else if (/\.msi$/i.test(name)) score = 70;
    } else if (platform === "darwin") {
      if (/\.dmg$/i.test(name)) score = 100;
      else if (/\.zip$/i.test(name) && /(mac|darwin|osx)/i.test(name)) score = 60;
    } else if (platform === "linux") {
      if (/\.appimage$/i.test(name)) score = 100;
      else if (/\.deb$/i.test(name)) score = 70;
      else if (/\.tar\.gz$/i.test(name) && /linux/i.test(name)) score = 40;
    }
    if (score === 0) continue;

    // CPU architecture: names without an arch tag are the default (x64) build.
    const isArm = ARM64_NAME.test(name);
    const isX64 = X64_NAME.test(name);
    const isIa32 = IA32_NAME.test(name) && !isX64;
    if (arch === "arm64") {
      if (isArm) score += 20;
      else if (isIa32) continue;
      // x64 builds still run under emulation (Windows on ARM / Rosetta): lower priority
      else score -= 10;
    } else {
      if (isArm) continue;
      if (arch === "x64" && isIa32) continue;
    }

    const digestMatch = /^sha256:([a-f0-9]{64})$/i.exec(str(asset.digest));
    const sha256 = digestMatch?.[1] ?? (/^[a-f0-9]{64}$/i.test(str(asset.sha256)) ? str(asset.sha256) : undefined);
    const size = typeof asset.size === "number" && Number.isFinite(asset.size) ? asset.size : undefined;
    candidates.push({ url, name, sha256: sha256?.toLowerCase(), size, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best ? { url: best.url, name: best.name, sha256: best.sha256, size: best.size } : undefined;
}

/**
 * Release-body metadata for GitHub feeds, which have no custom fields. Both an
 * invisible HTML comment and a plain line work:
 *
 *   <!-- minSupportedVersion: 0.30.0 -->
 *   <!-- mandatory: true -->
 */
export function parseReleaseBodyMeta(body: string): { minSupportedVersion?: string; mandatory?: boolean } {
  const out: { minSupportedVersion?: string; mandatory?: boolean } = {};
  const min = /(?:^|\n|<!--)\s*min[-_ ]?supported[-_ ]?version\s*[:=]\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i.exec(body);
  if (min && parseVersion(min[1])) out.minSupportedVersion = min[1];
  const mandatory = /(?:^|\n|<!--)\s*mandatory\s*[:=]\s*(true|yes|1)\b/i.exec(body);
  if (mandatory) out.mandatory = true;
  return out;
}

/** Notes as shown to users: HTML comments (machine metadata) removed. */
function cleanNotes(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function humanReleaseUrl(root: Record<string, unknown>): string {
  for (const candidate of [root.html_url, root.releaseUrl, root.url]) {
    const value = str(candidate);
    if (!/^https:\/\//i.test(value)) continue;
    // The GitHub API's `url` is JSON for machines, not a page for people.
    if (/^https:\/\/api\.github\.com\//i.test(value)) continue;
    return value;
  }
  return "https://github.com/lianzheng95/heron-agent/releases";
}

/**
 * Accepts either a GitHub Releases `releases/latest` payload or a small Heron
 * manifest:
 *
 * ```json
 * { "version": "0.34.0", "notes": "...", "url": "https://...",
 *   "downloadUrl": "https://...", "sha256": "...", "minSupportedVersion": "0.30.0" }
 * ```
 */
export function parseUpdateManifest(
  raw: unknown,
  _currentVersion = VERSION,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): UpdateRelease | undefined {
  const root = record(raw);
  if (!root) return undefined;
  // Drafts never reach `releases/latest`; pre-releases do not either, but a
  // custom feed might pass one through. Stable users only get stable builds.
  if (root.draft === true) return undefined;
  const version = str(root.version ?? root.tag_name).replace(/^v/i, "");
  if (!parseVersion(version)) return undefined;
  const assets = Array.isArray(root.assets) ? root.assets : [];
  const asset = pickInstallerAsset(assets, platform, arch);
  const rawBody = str(root.body ?? root.notes ?? root.description).slice(0, 12_000);
  const bodyMeta = parseReleaseBodyMeta(rawBody);
  const notes = cleanNotes(rawBody).slice(0, 8_000);
  const downloadUrl = str(root.downloadUrl) || asset?.url;
  const sha256 = str(root.sha256) || asset?.sha256 || "";
  const minSupported = str(root.minSupportedVersion) || bodyMeta.minSupportedVersion || "";
  return {
    version,
    name: str(root.name) || `Heron ${version}`,
    notes: notes || "该版本没有附带发布说明。",
    releaseUrl: humanReleaseUrl(root),
    downloadUrl: downloadUrl || undefined,
    sha256: /^[a-f0-9]{64}$/i.test(sha256) ? sha256.toLowerCase() : undefined,
    publishedAt: str(root.published_at ?? root.publishedAt) || undefined,
    minSupportedVersion: parseVersion(minSupported) ? minSupported.replace(/^v/i, "") : undefined,
    mandatory: Boolean(root.mandatory) || Boolean(bodyMeta.mandatory),
    assetName: str(root.assetName) || asset?.name,
    assetSize: asset?.size,
  };
}

/** Only GitHub's own API may receive a GITHUB_TOKEN; never a custom feed host. */
export function isGithubApiUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname.toLowerCase() === "api.github.com";
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Daily scheduling                                                           */
/* -------------------------------------------------------------------------- */

export function parseDailyAt(raw: unknown, fallback = DEFAULT_DAILY_AT): { hour: number; minute: number; text: string } {
  const value = str(raw) || fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return parseDailyAt(fallback, DEFAULT_DAILY_AT);
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute, text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

/** Next local occurrence of HH:mm (strictly in the future). */
export function nextDailyCheckAt(now: Date, at: string): Date {
  const { hour, minute } = parseDailyAt(at);
  const next = new Date(now.getTime());
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

export function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/* -------------------------------------------------------------------------- */
/* Service                                                                    */
/* -------------------------------------------------------------------------- */

export class UpdateService {
  private readonly currentVersion: string;
  private readonly stateFile: string;
  private readonly feedUrl: string;
  private readonly dailyAt: string;
  private readonly startupDelayMs: number;
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly onUpdate?: UpdateServiceOptions["onUpdate"];
  private readonly serviceStartedAt: string;

  private state: PersistedUpdateState = { notifiedVersions: [] };
  private startupTimer?: NodeJS.Timeout;
  private dailyTimer?: NodeJS.Timeout;
  private inFlight?: Promise<UpdateSnapshot>;
  private startupCheckDone = false;

  constructor(options: UpdateServiceOptions) {
    this.currentVersion = options.currentVersion ?? VERSION;
    this.stateFile = options.stateFile;
    this.feedUrl = str(options.feedUrl) || DEFAULT_UPDATE_FEED;
    this.dailyAt = parseDailyAt(options.dailyAt ?? process.env.HERON_UPDATE_CHECK_AT).text;
    this.startupDelayMs = Math.max(0, options.startupDelayMs ?? 4_000);
    this.timeoutMs = Math.max(1_000, options.timeoutMs ?? 15_000);
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.onUpdate = options.onUpdate;
    this.serviceStartedAt = this.now().toISOString();
  }

  /** Load persisted state and arm the startup + daily checks. */
  start(): void {
    this.load();
    this.startupTimer = setTimeout(() => {
      void this.check("startup").catch(() => undefined);
    }, this.startupDelayMs);
    this.startupTimer.unref?.();
    this.armDaily();
  }

  stop(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.dailyTimer) clearTimeout(this.dailyTimer);
    this.startupTimer = undefined;
    this.dailyTimer = undefined;
  }

  /** Snapshot is cheap and safe to expose over HTTP. */
  getSnapshot(): UpdateSnapshot {
    const latest = this.state.latest;
    const available = Boolean(latest && isNewerVersion(latest.version, this.currentVersion));
    const compatible =
      !latest || !latest.minSupportedVersion || compareVersions(this.currentVersion, latest.minSupportedVersion) >= 0;
    const next = nextDailyCheckAt(this.now(), this.dailyAt);
    return {
      currentVersion: this.currentVersion,
      latest,
      available,
      compatible,
      checkedAt: this.state.checkedAt,
      checkedBy: this.state.checkedBy,
      error: this.state.error,
      noRelease: Boolean(this.state.noRelease),
      feedUrl: publicFeedUrl(this.feedUrl),
      dailyAt: this.dailyAt,
      nextCheckAt: next.toISOString(),
      lastNotifiedVersion: this.state.notifiedVersions.at(-1),
      requiresManualInstall: available && !compatible,
      serviceStartedAt: this.serviceStartedAt,
      startupCheckDone: this.startupCheckDone,
    };
  }

  async check(trigger: UpdateTrigger): Promise<UpdateSnapshot> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.runCheck(trigger).finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async runCheck(trigger: UpdateTrigger): Promise<UpdateSnapshot> {
    const checkedAt = this.now().toISOString();
    const lastDailyCheck = trigger === "daily" ? localDay(this.now()) : this.state.lastDailyCheck;
    try {
      return await this.fetchAndRecord(trigger, checkedAt, lastDailyCheck);
    } catch (error) {
      // Keep the last known release: a flaky network must not hide an update.
      this.state = {
        ...this.state,
        checkedAt,
        checkedBy: trigger,
        error: updateErrorMessage(error instanceof Error ? error.message : String(error)),
        lastDailyCheck,
      };
      this.persist();
      this.startupCheckDone = true;
      return this.getSnapshot();
    }
  }

  private async fetchAndRecord(trigger: UpdateTrigger, checkedAt: string, lastDailyCheck?: string): Promise<UpdateSnapshot> {
    const token = process.env.GITHUB_TOKEN?.trim();
    const response = await this.fetchImpl(this.feedUrl, {
      headers: {
        accept: "application/vnd.github+json, application/json",
        "user-agent": `Heron/${this.currentVersion} update-check`,
        ...(token && isGithubApiUrl(this.feedUrl) ? { authorization: `Bearer ${token}` } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.status === 404) {
      // GitHub answers `releases/latest` with 404 while a repository has no
      // published (non-draft, non-prerelease) release. That is a normal state,
      // and it also means a previously seen release was withdrawn: forget it
      // so users are not pushed towards a build the maintainer pulled.
      this.state = { ...this.state, checkedAt, checkedBy: trigger, latest: undefined, error: undefined, noRelease: true, lastDailyCheck };
      this.persist();
      this.startupCheckDone = true;
      return this.getSnapshot();
    }
    if (!response.ok) {
      throw new Error(
        response.status === 403 || response.status === 429
          ? `更新源暂时拒绝访问（HTTP ${response.status}，可能触发了 GitHub 访问频率限制），稍后会自动重试`
          : `更新源返回 HTTP ${response.status}`,
      );
    }
    const raw = (await response.json()) as unknown;
    const release = parseUpdateManifest(raw, this.currentVersion, this.platform, this.arch);
    if (!release) throw new Error("更新源返回的版本清单无法解析");
    this.state = { ...this.state, checkedAt, checkedBy: trigger, latest: release, error: undefined, noRelease: false, lastDailyCheck };
    this.persist();
    // Any finished check during this launch satisfies the launch reminder.
    this.startupCheckDone = true;
    const snapshot = this.getSnapshot();
    if (snapshot.available && !this.state.notifiedVersions.includes(release.version)) {
      this.state.notifiedVersions = [...this.state.notifiedVersions.slice(-19), release.version];
      this.persist();
      try {
        await this.onUpdate?.(release, this.getSnapshot());
      } catch {
        // A notification failure must never fail the update check.
      }
    }
    return this.getSnapshot();
  }

  private armDaily(): void {
    const next = nextDailyCheckAt(this.now(), this.dailyAt);
    const delay = Math.max(1_000, next.getTime() - this.now().getTime());
    this.dailyTimer = setTimeout(() => {
      void this.check("daily").finally(() => this.armDaily());
    }, delay);
    this.dailyTimer.unref?.();
  }

  /** Read persisted state (also called by `start()`). Safe to call repeatedly. */
  load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as Partial<PersistedUpdateState>;
      this.state = {
        checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : undefined,
        checkedBy: raw.checkedBy,
        latest: raw.latest && typeof raw.latest === "object" ? (raw.latest as UpdateRelease) : undefined,
        error: typeof raw.error === "string" ? updateErrorMessage(raw.error) : undefined,
        noRelease: raw.noRelease === true,
        notifiedVersions: Array.isArray(raw.notifiedVersions)
          ? raw.notifiedVersions.filter((value): value is string => typeof value === "string").slice(-20)
          : [],
        lastDailyCheck: typeof raw.lastDailyCheck === "string" ? raw.lastDailyCheck : undefined,
      };
    } catch {
      this.state = { notifiedVersions: [] };
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const temp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, "utf8");
      fs.renameSync(temp, this.stateFile);
    } catch {
      // Update state is advisory; a read-only profile must not break the app.
    }
  }
}
