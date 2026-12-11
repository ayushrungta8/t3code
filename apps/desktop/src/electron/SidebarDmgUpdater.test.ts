// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the native streaming download without a Mac.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { readSidebarOffer, SidebarDmgUpdater } from "./SidebarDmgUpdater.ts";

const current = "0.1.15-fork.1";
const version = "0.1.16-fork.1";
const dmg = "T3-Code-" + version + "-arm64.dmg";
const bytes = "test DMG fixture";
const base = "https://github.com/ayushrungta8/t3code/releases/download/ayush-v" + version;
const release = {
  draft: false,
  prerelease: false,
  tag_name: "ayush-v" + version,
  body: "Changes in this release",
  assets: [dmg, "SHA256SUMS.txt", "SHA256SUMS.txt.sig"].map((name) => ({
    name,
    state: "uploaded",
    browser_download_url: base + "/" + name,
    size: bytes.length,
  })),
};

afterEach(() => vi.unstubAllGlobals());

describe("Sidebar DMG updates", () => {
  it("offers a newer stable release from the fork only with its signed Apple Silicon DMG manifest", () => {
    expect(readSidebarOffer(release, current)?.version).toBe(version);
    expect(readSidebarOffer(release, version)).toBeUndefined();
    expect(readSidebarOffer(release, "0.2.0-fork.1")).toBeUndefined();
    expect(readSidebarOffer(release, "0.1.15")).toBeUndefined();
    expect(readSidebarOffer({ ...release, prerelease: true }, current)).toBeUndefined();
    expect(readSidebarOffer({ ...release, draft: true }, current)).toBeUndefined();
    expect(readSidebarOffer({ ...release, tag_name: "v0.1.16" }, current)).toBeUndefined();
    expect(
      readSidebarOffer({ ...release, assets: release.assets.slice(0, 1) }, current),
    ).toBeUndefined();
  });

  it.each(["verified", "wrong checksum", "wrong signature"])(
    "accepts only an authentic, intact update (%s)",
    async (result) => {
      const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
      const hash =
        result !== "wrong checksum"
          ? NodeCrypto.createHash("sha256").update(bytes).digest("hex")
          : "0".repeat(64);
      const manifest = hash + "  " + dmg + "\n";
      const signature = NodeCrypto.sign(null, Buffer.from(manifest), privateKey);
      if (result === "wrong signature") signature[0] = (signature[0] ?? 0) ^ 1;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url === "https://api.github.com/repos/ayushrungta8/t3code/releases/latest") {
            return Response.json(release);
          }
          if (url === base + "/SHA256SUMS.txt") return new Response(manifest);
          if (url === base + "/SHA256SUMS.txt.sig") return new Response(new Uint8Array(signature));
          if (url === base + "/" + dmg) return new Response(bytes);
          throw new Error("Unexpected URL: " + url);
        }),
      );
      const updater = new SidebarDmgUpdater(current, publicKey);
      const downloaded = vi.fn<(info: { downloadedFile: string }) => void>();
      updater.on("update-downloaded", downloaded);
      await updater.checkForUpdates();
      if (result !== "verified") {
        await expect(updater.downloadUpdate()).rejects.toThrow(
          result === "wrong signature" ? "release signature" : "published checksum",
        );
        expect(downloaded).not.toHaveBeenCalled();
        return;
      }
      await updater.downloadUpdate();
      expect(downloaded).toHaveBeenCalledOnce();
      const path = downloaded.mock.calls[0]?.[0].downloadedFile;
      if (!path) throw new Error("No downloaded DMG path");
      try {
        expect(await NodeFSP.readFile(path, "utf8")).toBe(bytes);
      } finally {
        await NodeFSP.rm(NodePath.dirname(path), { recursive: true, force: true });
      }
    },
  );
});
