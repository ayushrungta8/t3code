// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Stages and installs a macOS application bundle.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

const repository = "ayushrungta8/t3code";
const bundleId = "com.t3tools.t3code";
const versionPattern = /^(\d+)\.(\d+)\.(\d+)-fork\.(\d+)$/;
const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const updateKey = NodeCrypto.createPublicKey({
  key: Buffer.from("MCowBQYDK2VwAyEAgj3CZ8QjFaIf44UaPUyKzSNFj997eQwQx/NUDgTZIo4=", "base64"),
  format: "der",
  type: "spki",
});

export function isSidebarDmgBuild(platform: NodeJS.Platform, arch: string, version: string) {
  return platform === "darwin" && arch === "arm64" && versionPattern.test(version);
}

interface Offer {
  version: string;
  releaseNotes: string;
  releaseDate: string;
  dmg: string;
  size: number;
}

export function readSidebarOffer(value: unknown, installed: string): Offer | undefined {
  const current = versionPattern.exec(installed);
  if (!current || !value || typeof value !== "object") return;
  const release = value as Record<string, unknown>;
  if (release.draft !== false || release.prerelease !== false) return;
  if (typeof release.tag_name !== "string" || !release.tag_name.startsWith("ayush-v")) return;
  const version = release.tag_name.slice("ayush-v".length);
  const next = versionPattern.exec(version);
  if (!next || !Array.isArray(release.assets)) return;
  const difference = next
    .slice(1)
    .reduce((order, part, index) => order || Number(part) - Number(current[index + 1]), 0);
  if (difference <= 0) return;
  const dmg = "T3-Code-" + version + "-arm64.dmg";
  const findAsset = (name: string) =>
    releaseAssets.find(
      (asset) =>
        asset?.name === name &&
        asset.state === "uploaded" &&
        asset.browser_download_url ===
          "https://github.com/" +
            repository +
            "/releases/download/" +
            release.tag_name +
            "/" +
            name,
    );
  const releaseAssets = release.assets as Array<{
    name: string;
    state: string;
    browser_download_url: string;
    size: number;
  }>;
  const installer = findAsset(dmg);
  if (
    !installer ||
    !Number.isSafeInteger(installer.size) ||
    installer.size <= 0 ||
    !findAsset("SHA256SUMS.txt") ||
    !findAsset("SHA256SUMS.txt.sig")
  )
    return;

  return {
    version,
    dmg,
    size: installer.size,
    releaseNotes: typeof release.body === "string" ? release.body : "",
    releaseDate: typeof release.published_at === "string" ? release.published_at : "",
  };
}

async function fetchReleaseFile(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!response.ok) throw new Error("GitHub release request failed (" + response.status + ")");
  return response;
}

async function downloadDmg(
  offer: Offer,
  destination: string,
  progress: (percent: number) => void,
  key: NodeCrypto.KeyObject,
) {
  const base =
    "https://github.com/" + repository + "/releases/download/ayush-v" + offer.version + "/";
  const [manifest, signature] = await Promise.all(
    ["SHA256SUMS.txt", "SHA256SUMS.txt.sig"].map(async (name) =>
      Buffer.from(await (await fetchReleaseFile(base + name)).arrayBuffer()),
    ),
  );
  if (
    !manifest ||
    !signature ||
    manifest.length > 4096 ||
    signature.length !== 64 ||
    !NodeCrypto.verify(null, manifest, key, signature)
  ) {
    throw new Error("The Sidebar release signature is invalid.");
  }
  const matches = manifest
    .toString("utf8")
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = /^([a-f0-9]{64}) [ *](.+)$/i.exec(line);
      return match && match[2] === offer.dmg ? [match[1]?.toLowerCase()] : [];
    });
  if (matches.length !== 1) throw new Error("The Sidebar DMG checksum is missing or ambiguous.");

  const response = await fetchReleaseFile(base + offer.dmg);
  if (!response.body) throw new Error("GitHub returned an empty DMG.");
  const hash = NodeCrypto.createHash("sha256");
  let received = 0;
  const reader = response.body.getReader();
  const stream = NodeStream.Readable.from(
    (async function* () {
      try {
        for (;;) {
          const result = await reader.read();
          if (result.done) return;
          yield result.value;
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    })(),
  );
  await NodeStreamPromises.pipeline(
    stream,
    async function* (chunks) {
      for await (const chunk of chunks) {
        received += chunk.length;
        if (received > offer.size)
          throw new Error("The Sidebar DMG exceeded its release asset size.");
        hash.update(chunk);
        progress(Math.min(99, (100 * received) / offer.size));
        yield chunk;
      }
    },
    NodeFS.createWriteStream(destination, { flags: "wx", mode: 0o600 }),
  );
  if (received !== offer.size || hash.digest("hex") !== matches[0]) {
    throw new Error("The Sidebar DMG did not match its published checksum.");
  }
  progress(100);
}

async function readInfo(app: string, key: string) {
  const { stdout } = await exec("/usr/libexec/PlistBuddy", [
    "-c",
    "Print " + key,
    NodePath.join(app, "Contents", "Info.plist"),
  ]);
  return stdout.trim();
}

// The helper stays outside both bundles and runs after Electron's normal shutdown.
const replaceAfterQuit = [
  "set -eu",
  "pid=$1; app=$2; stage=$3",
  "for ((i=0; i<120; i++)); do",
  '  if ! kill -0 "$pid" 2>/dev/null; then break; fi',
  "  sleep 1",
  "done",
  'if kill -0 "$pid" 2>/dev/null; then /bin/rm -rf "$stage"; exit 1; fi',
  'if ! /bin/mv "$app" "$stage/previous.app"; then',
  '  /usr/bin/open "$app" || true',
  '  /bin/rm -rf "$stage"',
  "  exit 1",
  "fi",
  'if /bin/mv "$stage/replacement.app" "$app"; then',
  '  if /usr/bin/open "$app"; then /bin/rm -rf "$stage"; exit 0; fi',
  '  /bin/mv "$app" "$stage/replacement.app"',
  "fi",
  '/bin/mv "$stage/previous.app" "$app"',
  '/usr/bin/open "$app" || true',
  '/bin/rm -rf "$stage"',
].join("\n");

export class SidebarDmgUpdater extends NodeEvents.EventEmitter {
  channel = "latest";
  private offer: Offer | undefined;
  private downloaded: { offer: Offer; path: string } | undefined;

  private readonly installedVersion: string;
  private readonly signingKey: NodeCrypto.KeyObject;

  constructor(installedVersion: string, signingKey = updateKey) {
    super();
    this.installedVersion = installedVersion;
    this.signingKey = signingKey;
  }

  async checkForUpdates() {
    this.emit("checking-for-update");
    this.offer = undefined;
    if (this.channel === "latest") {
      const response = await fetchReleaseFile(
        "https://api.github.com/repos/" + repository + "/releases/latest",
      );
      this.offer = readSidebarOffer(await response.json(), this.installedVersion);
    }
    if (this.offer) this.emit("update-available", this.offer);
    else this.emit("update-not-available");
  }

  async downloadUpdate() {
    const offer = this.offer;
    if (!offer) throw new Error("No Sidebar release is available.");
    if (this.downloaded?.offer.version === offer.version) {
      this.emit("update-downloaded", { ...offer, downloadedFile: this.downloaded.path });
      return;
    }
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-sidebar-update-"));
    const path = NodePath.join(directory, offer.dmg);
    try {
      await downloadDmg(
        offer,
        path,
        (percent) => this.emit("download-progress", { percent }),
        this.signingKey,
      );
      if (this.downloaded)
        await NodeFSP.rm(NodePath.dirname(this.downloaded.path), { recursive: true, force: true });
      this.downloaded = { offer, path };
      this.emit("update-downloaded", { ...offer, downloadedFile: path });
    } catch (error) {
      await NodeFSP.rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async prepareInstall() {
    const downloaded = this.downloaded;
    if (
      !downloaded ||
      downloaded.offer.version !== this.offer?.version ||
      this.channel !== "latest"
    ) {
      throw new Error("Download the offered Sidebar release before installing it.");
    }
    const app = await NodeFSP.realpath(
      NodePath.dirname(NodePath.dirname(NodePath.dirname(process.execPath))),
    );
    if (!app.endsWith(".app") || (await readInfo(app, "CFBundleIdentifier")) !== bundleId) {
      throw new Error("Could not locate the installed T3 Code app bundle.");
    }
    const mount = NodePath.join(NodePath.dirname(downloaded.path), "mounted");
    await NodeFSP.mkdir(mount, { recursive: true });
    const stage = await NodeFSP.mkdtemp(
      NodePath.join(NodePath.dirname(app), ".t3-sidebar-update-"),
    );
    const stagedApp = NodePath.join(stage, "replacement.app");
    try {
      await exec("/usr/bin/hdiutil", [
        "attach",
        "-readonly",
        "-nobrowse",
        "-mountpoint",
        mount,
        downloaded.path,
      ]);
      try {
        const bundles = (await NodeFSP.readdir(mount, { withFileTypes: true })).filter(
          (entry) => entry.isDirectory() && entry.name.endsWith(".app"),
        );
        if (bundles.length !== 1 || !bundles[0])
          throw new Error("The Sidebar DMG must contain one app.");
        await exec("/usr/bin/ditto", [NodePath.join(mount, bundles[0].name), stagedApp]);
      } finally {
        await exec("/usr/bin/hdiutil", ["detach", mount]);
      }
      if (
        (await readInfo(stagedApp, "CFBundleIdentifier")) !== bundleId ||
        (await readInfo(stagedApp, "CFBundleShortVersionString")) !== downloaded.offer.version
      ) {
        throw new Error("The downloaded app identifier or version did not match the release.");
      }
      const executable = await readInfo(stagedApp, "CFBundleExecutable");
      if (!executable || NodePath.basename(executable) !== executable) {
        throw new Error("The Sidebar update has an invalid executable name.");
      }
      const binary = NodePath.join(stagedApp, "Contents", "MacOS", executable);
      const { stdout } = await exec("/usr/bin/lipo", ["-archs", binary]);
      if (stdout.trim() !== "arm64") throw new Error("The Sidebar update is not Apple Silicon.");
      await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", stagedApp]);
      const helper = NodeChildProcess.spawn(
        "/bin/bash",
        ["-p", "-c", replaceAfterQuit, "t3-sidebar-update", String(process.pid), app, stage],
        { detached: true, stdio: "ignore" },
      );
      await new Promise<void>((resolve, reject) => {
        helper.once("error", reject);
        helper.once("spawn", resolve);
      });
      helper.unref();
      await NodeFSP.rm(NodePath.dirname(downloaded.path), { recursive: true, force: true }).catch(
        () => {},
      );
      this.downloaded = undefined;
    } catch (error) {
      await NodeFSP.rm(stage, { recursive: true, force: true });
      throw error;
    }
  }
}
