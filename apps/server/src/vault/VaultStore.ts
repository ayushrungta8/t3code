import * as Base64 from "effect/encoding/Base64";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { XMLBuilder, XMLParser } from "fast-xml-parser";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  VaultEntryId,
  VaultError,
  type VaultEntry,
  type VaultFailureReason,
  type VaultStatus,
} from "@t3tools/contracts/vault";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";

import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProcessRunner from "../processRunner.ts";

const CLI_TIMEOUT = "20 seconds";
const CLI_COMMAND = "keepassxc-cli";
const KEY_SECRET_NAME = "vault-key";
const KEY_FILE_NAME = `${KEY_SECRET_NAME}.bin`;
const VAULT_DIR_NAME = "vault";
const VAULT_FILE_NAME = "vault.kdbx";
const PROJECTS_KEY = "T3 Projects";
const EPOCH_ISO = "1970-01-01T00:00:00Z";
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

export interface VaultEntryFields {
  readonly name: string;
  readonly username: string;
  readonly url: string;
  readonly secret: string;
  readonly notes: string;
  readonly projectIds: ReadonlyArray<ProjectId>;
}

export class VaultStore extends Context.Service<
  VaultStore,
  {
    readonly availability: () => Effect.Effect<VaultStatus["availability"], VaultError>;
    readonly list: () => Effect.Effect<ReadonlyArray<VaultEntry>, VaultError>;
    readonly findByName: (name: string) => Effect.Effect<VaultEntry, VaultError>;
    readonly create: (input: VaultEntryFields) => Effect.Effect<VaultEntry, VaultError>;
    readonly update: (
      id: VaultEntryId,
      input: VaultEntryFields,
    ) => Effect.Effect<VaultEntry, VaultError>;
    readonly remove: (id: VaultEntryId) => Effect.Effect<void, VaultError>;
    readonly saveByName: (input: {
      readonly name: string;
      readonly username?: string | undefined;
      readonly url?: string | undefined;
      readonly secret: string;
      readonly projectId: ProjectId;
    }) => Effect.Effect<VaultEntry, VaultError>;
  }
>()("t3/vault/VaultStore") {}

type XmlNode = {
  [key: string]: unknown;
  ":@"?: Record<string, string>;
};

interface XmlBuildOptions {
  readonly preserveOrder: true;
  readonly ignoreAttributes: false;
  readonly attributeNamePrefix: string;
  readonly format: false;
  readonly suppressEmptyNode: true;
  readonly processEntities: true;
  readonly cdataPropName: string;
  readonly entities?: ReadonlyArray<{ readonly regex: RegExp; readonly val: string }>;
}

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  htmlEntities: true,
  processEntities: true,
  cdataPropName: "#cdata",
});

const builderOptions: XmlBuildOptions = {
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  format: false,
  suppressEmptyNode: true,
  processEntities: true,
  cdataPropName: "#cdata",
  entities: [
    { regex: /&/g, val: "&amp;" },
    { regex: />/g, val: "&gt;" },
    { regex: /</g, val: "&lt;" },
    { regex: /'/g, val: "&apos;" },
    { regex: /"/g, val: "&quot;" },
    { regex: /\r/g, val: "&#13;" },
  ],
};
const xmlBuilder = new XMLBuilder(builderOptions);

const fail = (
  reason: VaultFailureReason,
  extra?: { readonly attemptsLeft?: number; readonly lockedUntil?: string },
) => new VaultError({ reason, ...extra });

const elementName = (node: XmlNode): string | undefined => {
  for (const key of Object.keys(node)) {
    if (key !== ":@" && !key.startsWith("#")) return key;
  }
  return undefined;
};

const childrenOf = (node: XmlNode): XmlNode[] => {
  const name = elementName(node);
  if (name === undefined) return [];
  const value = node[name];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
};

const directElements = (node: XmlNode, tag?: string): XmlNode[] => {
  const result: XmlNode[] = [];
  for (const child of childrenOf(node)) {
    const name = elementName(child);
    if (name === undefined) continue;
    if (tag === undefined || name === tag) result.push(child);
  }
  return result;
};

const directElement = (node: XmlNode, tag: string): XmlNode | undefined =>
  directElements(node, tag)[0];

const textContent = (node: XmlNode | undefined): string => {
  if (node === undefined) return "";
  const name = elementName(node);
  if (name === undefined) {
    return typeof node["#text"] === "string" ? node["#text"] : "";
  }
  const content = node[name];
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  let text = "";
  for (const child of content as XmlNode[]) {
    if (typeof child["#text"] === "string") text += child["#text"];
  }
  return text;
};

const makeText = (value: string): XmlNode => ({ "#text": value });
const makeElement = (
  tag: string,
  children: ReadonlyArray<XmlNode>,
  attrs?: Record<string, string>,
): XmlNode => ({
  [tag]: [...children],
  ...(attrs === undefined ? {} : { ":@": attrs }),
});

const parseXml = (source: string): XmlNode[] => xmlParser.parse(source) as XmlNode[];
const serializeXml = (tree: XmlNode[]): string => xmlBuilder.build(tree) as string;

const findKeePassFile = (tree: XmlNode[]): XmlNode | undefined =>
  tree.find((node) => elementName(node) === "KeePassFile");

const recycleBinUuid = (root: XmlNode): string => {
  const meta = directElement(root, "Meta");
  if (meta === undefined) return "";
  const uuid = directElement(meta, "RecycleBinUUID");
  return textContent(uuid).trim();
};

interface LocatedEntry {
  readonly uuid: string;
  readonly node: XmlNode;
  readonly container: XmlNode[];
  readonly index: number;
}

const collectEntries = (
  tree: XmlNode[],
  options: { readonly skipRecycleBin: boolean },
): LocatedEntry[] => {
  const root = findKeePassFile(tree);
  if (root === undefined) return [];
  const recycle = options.skipRecycleBin ? recycleBinUuid(root) : "";
  const rootElement = directElement(root, "Root");
  if (rootElement === undefined) return [];

  const result: LocatedEntry[] = [];
  const visitGroup = (group: XmlNode) => {
    if (options.skipRecycleBin) {
      const uuid = textContent(directElement(group, "UUID")).trim();
      if (recycle !== "" && uuid === recycle) return;
    }
    const container = childrenOf(group);
    for (let index = 0; index < container.length; index++) {
      const child = container[index];
      if (child === undefined) continue;
      const name = elementName(child);
      if (name === "Entry") {
        const uuid = textContent(directElement(child, "UUID")).trim();
        if (uuid !== "") result.push({ uuid, node: child, container, index });
      } else if (name === "Group") {
        visitGroup(child);
      }
    }
  };

  const rootChildren = childrenOf(rootElement);
  for (let index = 0; index < rootChildren.length; index++) {
    const child = rootChildren[index];
    if (child === undefined) continue;
    const name = elementName(child);
    if (name === "Group") visitGroup(child);
    else if (name === "Entry") {
      const uuid = textContent(directElement(child, "UUID")).trim();
      if (uuid !== "") result.push({ uuid, node: child, container: rootChildren, index });
    }
  }
  return result;
};

const readStringField = (entry: XmlNode, key: string): string => {
  for (const stringNode of directElements(entry, "String")) {
    const keyNode = directElement(stringNode, "Key");
    if (textContent(keyNode) !== key) continue;
    return textContent(directElement(stringNode, "Value"));
  }
  return "";
};

const parseProjectIds = (raw: string): ProjectId[] => {
  if (raw === "") return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ProjectId => typeof item === "string");
  } catch {
    return [];
  }
};

const entryUpdatedAt = (entry: XmlNode): string => {
  const times = directElement(entry, "Times");
  if (times === undefined) return EPOCH_ISO;
  const modified = textContent(directElement(times, "LastModificationTime")).trim();
  if (modified !== "") return modified;
  const created = textContent(directElement(times, "CreationTime")).trim();
  return created === "" ? EPOCH_ISO : created;
};

const extractEntry = (located: LocatedEntry): VaultEntry => ({
  id: VaultEntryId.make(located.uuid),
  name: readStringField(located.node, "Title"),
  username: readStringField(located.node, "UserName"),
  url: readStringField(located.node, "URL"),
  secret: readStringField(located.node, "Password"),
  notes: readStringField(located.node, "Notes"),
  projectIds: parseProjectIds(readStringField(located.node, PROJECTS_KEY)),
  updatedAt: entryUpdatedAt(located.node),
});

const visibleEntries = (tree: XmlNode[]): VaultEntry[] =>
  collectEntries(tree, { skipRecycleBin: true }).map(extractEntry);

const sameProjectIds = (left: ReadonlyArray<ProjectId>, right: ReadonlyArray<ProjectId>): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameEntry = (left: VaultEntry, right: VaultEntry): boolean =>
  left.id === right.id &&
  left.name === right.name &&
  left.username === right.username &&
  left.url === right.url &&
  left.secret === right.secret &&
  left.notes === right.notes &&
  left.updatedAt === right.updatedAt &&
  sameProjectIds(left.projectIds, right.projectIds);

interface EntrySnapshot {
  readonly strings: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<string>;
}

const entrySnapshot = (entry: XmlNode): EntrySnapshot => ({
  strings: directElements(entry, "String")
    .map(
      (stringNode) =>
        `${textContent(directElement(stringNode, "Key"))}\u0000${textContent(directElement(stringNode, "Value"))}`,
    )
    .sort(),
  attachments: directElements(entry, "Binary")
    .map((binaryNode) => {
      const key = textContent(directElement(binaryNode, "Key"));
      const value = directElement(binaryNode, "Value");
      const ref = value?.[":@"]?.["@_Ref"] ?? "";
      return `${key}\u0000${ref}`;
    })
    .sort(),
});

const sameStringList = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameUuidSet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean => {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size !== b.size || left.length !== right.length) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
};

const isXmlTextAllowed = (value: string): boolean => {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x9 || code === 0xa || code === 0xd) continue;
    if (code < 0x20) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
    if (code === 0xfffe || code === 0xffff) return false;
  }
  return true;
};

const normalizeText = (value: string): string => value.replace(/\r\n?/g, "\n");

const validateFields = (
  input: VaultEntryFields,
): Effect.Effect<
  {
    readonly name: string;
    readonly username: string;
    readonly url: string;
    readonly secret: string;
    readonly notes: string;
    readonly projectIds: ReadonlyArray<ProjectId>;
  },
  VaultError
> => {
  const fields = {
    name: normalizeText(input.name),
    username: normalizeText(input.username),
    url: normalizeText(input.url),
    secret: normalizeText(input.secret),
    notes: normalizeText(input.notes),
    projectIds: input.projectIds.map((value) => normalizeText(value) as ProjectId),
  };
  const values = [
    fields.name,
    fields.username,
    fields.url,
    fields.secret,
    fields.notes,
    ...fields.projectIds,
  ];
  return values.every(isXmlTextAllowed)
    ? Effect.succeed(fields)
    : Effect.fail(fail("invalid_text"));
};

const currentIso = (nowMs: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(nowMs)).replace(/\.\d{3}Z$/, "Z");

const setStringField = (
  entry: XmlNode,
  key: string,
  value: string,
  attrs?: Record<string, string>,
): void => {
  for (const stringNode of directElements(entry, "String")) {
    if (textContent(directElement(stringNode, "Key")) !== key) continue;
    const valueNode = directElement(stringNode, "Value");
    if (valueNode === undefined) {
      childrenOf(stringNode).push(makeElement("Value", [makeText(value)], attrs));
    } else {
      valueNode["Value"] = [makeText(value)];
      if (attrs !== undefined) valueNode[":@"] = { ...valueNode[":@"], ...attrs };
    }
    return;
  }
  childrenOf(entry).push(
    makeElement("String", [
      makeElement("Key", [makeText(key)]),
      makeElement("Value", [makeText(value)], attrs),
    ]),
  );
};

const makeTimes = (now: string): XmlNode =>
  makeElement("Times", [
    makeElement("LastModificationTime", [makeText(now)]),
    makeElement("CreationTime", [makeText(now)]),
    makeElement("LastAccessTime", [makeText(now)]),
    makeElement("ExpiryTime", [makeText(now)]),
    makeElement("Expires", [makeText("False")]),
    makeElement("UsageCount", [makeText("0")]),
    makeElement("LocationChanged", [makeText(now)]),
  ]);

const setUpdatedAt = (entry: XmlNode, now: string): void => {
  let times = directElement(entry, "Times");
  if (times === undefined) {
    times = makeTimes(now);
    childrenOf(entry).push(times);
    return;
  }
  const modified = directElement(times, "LastModificationTime");
  if (modified === undefined) {
    childrenOf(times).push(makeElement("LastModificationTime", [makeText(now)]));
  } else {
    modified["LastModificationTime"] = [makeText(now)];
  }
};

const buildEntry = (input: {
  readonly uuid: string;
  readonly fields: VaultEntryFields;
  readonly now: string;
}): XmlNode => {
  const entry = makeElement("Entry", [
    makeElement("UUID", [makeText(input.uuid)]),
    makeElement("IconID", [makeText("0")]),
    makeTimes(input.now),
  ]);
  setStringField(entry, "Title", input.fields.name);
  setStringField(entry, "UserName", input.fields.username);
  setStringField(entry, "Password", input.fields.secret, { ProtectInMemory: "True" });
  setStringField(entry, "URL", input.fields.url);
  setStringField(entry, "Notes", input.fields.notes);
  setStringField(entry, PROJECTS_KEY, JSON.stringify(input.fields.projectIds));
  return entry;
};

const applyFieldsToEntry = (entry: XmlNode, fields: VaultEntryFields, now: string): void => {
  setStringField(entry, "Title", fields.name);
  setStringField(entry, "UserName", fields.username);
  setStringField(entry, "Password", fields.secret, { ProtectInMemory: "True" });
  setStringField(entry, "URL", fields.url);
  setStringField(entry, "Notes", fields.notes);
  setStringField(entry, PROJECTS_KEY, JSON.stringify(fields.projectIds));
  setUpdatedAt(entry, now);
  const entryChildren = childrenOf(entry);
  const historyIndex = entryChildren.findIndex((child) => elementName(child) === "History");
  if (historyIndex >= 0) entryChildren.splice(historyIndex, 1);
};

const findRootGroup = (tree: XmlNode[]): XmlNode | undefined => {
  const root = findKeePassFile(tree);
  if (root === undefined) return undefined;
  const rootElement = directElement(root, "Root");
  if (rootElement === undefined) return undefined;
  const recycle = recycleBinUuid(root);
  const groups = directElements(rootElement, "Group");
  return (
    groups.find((group) => textContent(directElement(group, "UUID")).trim() !== recycle) ??
    groups[0]
  );
};

const isProcessNotFound = (error: ProcessRunner.ProcessRunError): boolean =>
  error._tag === "ProcessSpawnError" &&
  PlatformError.isPlatformError(error.cause) &&
  error.cause.reason._tag === "NotFound";

type RawResult =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly missingCli: boolean;
    };

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const env = yield* HostProcess.Environment;
  const lock = yield* Semaphore.make(1);

  const vaultDir = path.join(config.stateDir, VAULT_DIR_NAME);
  const vaultPath = path.join(vaultDir, VAULT_FILE_NAME);
  const secretsDir = secrets.directory ?? config.secretsDir;
  const keyPath = path.join(secretsDir, KEY_FILE_NAME);

  const hasCli = Effect.fnUntraced(function* () {
    const resolved = yield* resolveCommandPath(CLI_COMMAND, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => null),
    );
    return resolved !== null;
  });

  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.mapError(() => fail("vault_unreadable")));

  const exportRaw = (databasePath: string): Effect.Effect<RawResult> =>
    runner
      .run({
        command: CLI_COMMAND,
        args: ["export", "-q", "--no-password", "-k", keyPath, "-f", "xml", databasePath],
        timeout: CLI_TIMEOUT,
        maxOutputBytes: MAX_EXPORT_BYTES,
        outputMode: "error",
      })
      .pipe(
        Effect.map((result) =>
          result.code === 0
            ? ({ ok: true, text: result.stdout } as const)
            : ({ ok: false, missingCli: false } as const),
        ),
        Effect.catch((error) =>
          Effect.succeed({ ok: false, missingCli: isProcessNotFound(error) } as const),
        ),
      );

  // Node's child stdin is a socketpair, which KeePassXC cannot reopen as /dev/stdin;
  // the shell pipeline gives the CLI a real pipe so the XML never touches disk.
  const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

  const importRaw = (xml: string, databasePath: string): Effect.Effect<RawResult> =>
    runner
      .run({
        command: "sh",
        args: [
          "-c",
          `cat | ${shellQuote(CLI_COMMAND)} import -q --set-key-file ${shellQuote(keyPath)} /dev/stdin ${shellQuote(databasePath)}`,
        ],
        stdin: xml,
        timeout: CLI_TIMEOUT,
      })
      .pipe(
        Effect.map((result) =>
          result.code === 0
            ? ({ ok: true, text: "" } as const)
            : ({ ok: false, missingCli: false } as const),
        ),
        Effect.catch((error) =>
          Effect.succeed({ ok: false, missingCli: isProcessNotFound(error) } as const),
        ),
      );

  const parseOrFail = (xml: string, reason: VaultFailureReason) =>
    Effect.try({
      try: () => parseXml(xml),
      catch: () => fail(reason),
    });

  const ensureDirectory = Effect.fnUntraced(
    function* () {
      yield* fileSystem.makeDirectory(vaultDir, { recursive: true, mode: 0o700 });
      yield* fileSystem.chmod(vaultDir, 0o700);
    },
    Effect.mapError(() => fail("write_failed")),
  );

  const partialPath = Effect.fnUntraced(function* () {
    const suffix = yield* random.uuidV4().pipe(Effect.mapError(() => fail("write_failed")));
    return path.join(vaultDir, `${VAULT_FILE_NAME}.${suffix}.partial`);
  });

  const fsyncFile = (target: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(target, { flag: "r+" });
        yield* file.sync;
      }),
    ).pipe(Effect.mapError(() => fail("write_failed")));

  const createInitialVault = Effect.fnUntraced(function* () {
    yield* ensureDirectory();
    const existingKey = yield* secrets
      .get(KEY_SECRET_NAME)
      .pipe(Effect.mapError(() => fail("write_failed")));
    yield* secrets
      .getOrCreateRandom(KEY_SECRET_NAME, 64)
      .pipe(Effect.mapError(() => fail("write_failed")));
    const now = currentIso(yield* Clock.currentTimeMillis);
    const groupUuid = Base64.encode(yield* random.randomBytes(16));
    const recycleUuid = Base64.encode(yield* random.randomBytes(16));
    const emptyXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><KeePassFile><Meta><Generator>KeePassXC</Generator><DatabaseName>T3 Vault</DatabaseName><RecycleBinEnabled>True</RecycleBinEnabled><RecycleBinUUID>${recycleUuid}</RecycleBinUUID></Meta><Root><Group><UUID>${groupUuid}</UUID><Name>Root</Name><Times><LastModificationTime>${now}</LastModificationTime><CreationTime>${now}</CreationTime><LastAccessTime>${now}</LastAccessTime><ExpiryTime>${now}</ExpiryTime><Expires>False</Expires><UsageCount>0</UsageCount><LocationChanged>${now}</LocationChanged></Times></Group></Root></KeePassFile>`;
    const partial = yield* partialPath();
    const cleanup = fileSystem.remove(partial, { force: true }).pipe(Effect.ignore);
    const result = yield* Effect.gen(function* () {
      const imported = yield* importRaw(emptyXml, partial);
      if (!imported.ok) {
        return yield* fail(imported.missingCli ? "missing_cli" : "write_failed");
      }
      yield* fsyncFile(partial);
      yield* fileSystem.chmod(partial, 0o600).pipe(Effect.mapError(() => fail("write_failed")));
      yield* fileSystem
        .rename(partial, vaultPath)
        .pipe(Effect.mapError(() => fail("write_failed")));
    }).pipe(
      Effect.ensuring(cleanup),
      Effect.tapError(() =>
        Option.isNone(existingKey)
          ? secrets.remove(KEY_SECRET_NAME).pipe(Effect.ignore)
          : Effect.void,
      ),
    );
    return result;
  });

  const ensureReady = Effect.fnUntraced(function* () {
    if (!(yield* hasCli())) return yield* fail("missing_cli");
    const vaultExists = yield* exists(vaultPath);
    const keyExists = yield* exists(keyPath);
    if (vaultExists && keyExists) return;
    if (vaultExists) return yield* fail("key_missing");
    if (keyExists) return yield* fail("vault_missing");
    yield* createInitialVault();
  });

  const exportOrFail = (databasePath: string, failure: VaultFailureReason) =>
    exportRaw(databasePath).pipe(
      Effect.flatMap((result) =>
        result.ok
          ? Effect.succeed(result.text)
          : Effect.fail(fail(result.missingCli ? "missing_cli" : failure)),
      ),
    );

  const commitMutation = Effect.fnUntraced(function* (
    tree: XmlNode[],
    expected: { readonly entry: VaultEntry | null; readonly removedId: string },
  ) {
    const xml = serializeXml(tree);
    const intendedSnapshots = new Map(
      collectEntries(tree, { skipRecycleBin: false }).map(
        (located) => [located.uuid, entrySnapshot(located.node)] as const,
      ),
    );
    const partial = yield* partialPath();
    const cleanup = fileSystem.remove(partial, { force: true }).pipe(Effect.ignore);
    yield* Effect.gen(function* () {
      const imported = yield* importRaw(xml, partial);
      if (!imported.ok) {
        return yield* fail(imported.missingCli ? "missing_cli" : "write_failed");
      }
      const exported = yield* exportRaw(partial);
      if (!exported.ok) {
        return yield* fail(exported.missingCli ? "missing_cli" : "write_failed");
      }
      const partialTree = yield* parseOrFail(exported.text, "write_failed");
      const intendedIds = collectEntries(tree, { skipRecycleBin: false }).map(
        (located) => located.uuid,
      );
      const actualIds = collectEntries(partialTree, { skipRecycleBin: false }).map(
        (located) => located.uuid,
      );
      if (!sameUuidSet(intendedIds, actualIds)) return yield* fail("write_failed");
      const actualSnapshots = new Map(
        collectEntries(partialTree, { skipRecycleBin: false }).map(
          (located) => [located.uuid, entrySnapshot(located.node)] as const,
        ),
      );
      for (const [uuid, before] of intendedSnapshots) {
        const after = actualSnapshots.get(uuid);
        if (after === undefined) return yield* fail("write_failed");
        if (expected.entry !== null && uuid === expected.entry.id) {
          if (!sameStringList(before.attachments, after.attachments)) {
            return yield* fail("write_failed");
          }
          continue;
        }
        if (
          !sameStringList(before.strings, after.strings) ||
          !sameStringList(before.attachments, after.attachments)
        ) {
          return yield* fail("write_failed");
        }
      }
      if (expected.entry === null) {
        const remaining = collectEntries(partialTree, { skipRecycleBin: true }).some(
          (located) => located.uuid === expected.removedId,
        );
        if (remaining) return yield* fail("write_failed");
      } else {
        const expectedEntry = expected.entry;
        const located = collectEntries(partialTree, { skipRecycleBin: true }).find(
          (candidate) => candidate.uuid === expectedEntry.id,
        );
        if (located === undefined) return yield* fail("write_failed");
        if (!sameEntry(extractEntry(located), expectedEntry)) {
          return yield* fail("write_failed");
        }
      }
      yield* fsyncFile(partial);
      yield* fileSystem.chmod(partial, 0o600).pipe(Effect.mapError(() => fail("write_failed")));
      yield* fileSystem
        .rename(partial, vaultPath)
        .pipe(Effect.mapError(() => fail("write_failed")));
    }).pipe(Effect.ensuring(cleanup));
  });

  // Remove partials left by an interrupted mutation before serving any request.
  yield* Effect.gen(function* () {
    const dirExists = yield* fileSystem.exists(vaultDir).pipe(Effect.orElseSucceed(() => false));
    if (!dirExists) return;
    const names = yield* fileSystem
      .readDirectory(vaultDir)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    const prefix = `${VAULT_FILE_NAME}.`;
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith(".partial")) continue;
      yield* fileSystem.remove(path.join(vaultDir, name), { force: true }).pipe(Effect.ignore);
    }
    yield* fileSystem.chmod(vaultDir, 0o700).pipe(Effect.ignore);
  }).pipe(Effect.ignore);

  const availability: VaultStore["Service"]["availability"] = Effect.fn("VaultStore.availability")(
    function* () {
      if (!(yield* hasCli())) return "missing_cli";
      const vaultExists = yield* exists(vaultPath);
      const keyExists = yield* exists(keyPath);
      if (vaultExists && keyExists) return "ready";
      if (!vaultExists && !keyExists) return "ready";
      return vaultExists ? "key_missing" : "vault_missing";
    },
  );

  const readEntries = Effect.fnUntraced(function* () {
    yield* ensureReady();
    const xml = yield* exportOrFail(vaultPath, "vault_unreadable");
    const tree = yield* parseOrFail(xml, "vault_unreadable");
    return visibleEntries(tree);
  });

  const list: VaultStore["Service"]["list"] = Effect.fn("VaultStore.list")(function* () {
    return yield* lock.withPermits(1)(readEntries());
  });

  const findByName: VaultStore["Service"]["findByName"] = Effect.fn("VaultStore.findByName")(
    function* (name: string) {
      const entries = yield* list();
      const target = name.trim().toLowerCase();
      const matches = entries.filter((entry) => entry.name.trim().toLowerCase() === target);
      if (matches.length === 0) return yield* fail("not_found");
      if (matches.length > 1) return yield* fail("ambiguous_name");
      return matches[0]!;
    },
  );

  const create: VaultStore["Service"]["create"] = Effect.fn("VaultStore.create")(function* (
    input: VaultEntryFields,
  ) {
    const fields = yield* validateFields(input);
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* ensureReady();
        const now = currentIso(yield* Clock.currentTimeMillis);
        const uuid = Base64.encode(yield* random.randomBytes(16));
        const xml = yield* exportOrFail(vaultPath, "vault_unreadable");
        const tree = yield* parseOrFail(xml, "vault_unreadable");
        const existing = visibleEntries(tree);
        const normalizedName = fields.name.toLowerCase();
        if (existing.some((entry) => entry.name.toLowerCase() === normalizedName)) {
          return yield* fail("name_taken");
        }
        const rootGroup = findRootGroup(tree);
        if (rootGroup === undefined) return yield* fail("vault_unreadable");
        const entryNode = buildEntry({ uuid, fields, now });
        childrenOf(rootGroup).push(entryNode);
        const expected: VaultEntry = {
          id: VaultEntryId.make(uuid),
          name: fields.name,
          username: fields.username,
          url: fields.url,
          secret: fields.secret,
          notes: fields.notes,
          projectIds: fields.projectIds,
          updatedAt: now,
        };
        yield* commitMutation(tree, { entry: expected, removedId: "" });
        return expected;
      }),
    );
  });

  const update: VaultStore["Service"]["update"] = Effect.fn("VaultStore.update")(function* (
    id: VaultEntryId,
    input: VaultEntryFields,
  ) {
    const fields = yield* validateFields(input);
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* ensureReady();
        const now = currentIso(yield* Clock.currentTimeMillis);
        const xml = yield* exportOrFail(vaultPath, "vault_unreadable");
        const tree = yield* parseOrFail(xml, "vault_unreadable");
        const locatedEntries = collectEntries(tree, { skipRecycleBin: true });
        const located = locatedEntries.find((entry) => entry.uuid === id);
        if (located === undefined) return yield* fail("not_found");
        const existing = locatedEntries.map(extractEntry);
        const normalizedName = fields.name.toLowerCase();
        if (
          existing.some((entry) => entry.id !== id && entry.name.toLowerCase() === normalizedName)
        ) {
          return yield* fail("name_taken");
        }
        applyFieldsToEntry(located.node, fields, now);
        const expected: VaultEntry = {
          id,
          name: fields.name,
          username: fields.username,
          url: fields.url,
          secret: fields.secret,
          notes: fields.notes,
          projectIds: fields.projectIds,
          updatedAt: now,
        };
        yield* commitMutation(tree, { entry: expected, removedId: "" });
        return expected;
      }),
    );
  });

  const remove: VaultStore["Service"]["remove"] = Effect.fn("VaultStore.remove")(function* (
    id: VaultEntryId,
  ) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        yield* ensureReady();
        const xml = yield* exportOrFail(vaultPath, "vault_unreadable");
        const tree = yield* parseOrFail(xml, "vault_unreadable");
        const located = collectEntries(tree, { skipRecycleBin: true }).find(
          (entry) => entry.uuid === id,
        );
        if (located === undefined) return yield* fail("not_found");
        located.container.splice(located.index, 1);
        yield* commitMutation(tree, { entry: null, removedId: id });
      }).pipe(Effect.asVoid),
    );
  });

  const saveByName: VaultStore["Service"]["saveByName"] = Effect.fn("VaultStore.saveByName")(
    function* (input) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          yield* ensureReady();
          const now = currentIso(yield* Clock.currentTimeMillis);
          const xml = yield* exportOrFail(vaultPath, "vault_unreadable");
          const tree = yield* parseOrFail(xml, "vault_unreadable");
          const locatedEntries = collectEntries(tree, { skipRecycleBin: true });
          const targetName = input.name.trim().toLowerCase();
          const matches = locatedEntries.filter(
            (located) => extractEntry(located).name.trim().toLowerCase() === targetName,
          );
          if (matches.length > 1) return yield* fail("ambiguous_name");
          const existingLocation = matches[0];
          if (existingLocation !== undefined) {
            const existing = extractEntry(existingLocation);
            const fields = yield* validateFields({
              name: input.name,
              username: input.username ?? existing.username,
              url: input.url ?? existing.url,
              secret: input.secret,
              notes: existing.notes,
              projectIds: existing.projectIds,
            });
            applyFieldsToEntry(existingLocation.node, fields, now);
            const expected: VaultEntry = {
              id: VaultEntryId.make(existingLocation.uuid),
              name: fields.name,
              username: fields.username,
              url: fields.url,
              secret: fields.secret,
              notes: fields.notes,
              projectIds: fields.projectIds,
              updatedAt: now,
            };
            yield* commitMutation(tree, { entry: expected, removedId: "" });
            return expected;
          }
          const fields = yield* validateFields({
            name: input.name,
            username: input.username ?? "",
            url: input.url ?? "",
            secret: input.secret,
            notes: "",
            projectIds: [input.projectId],
          });
          const uuid = Base64.encode(yield* random.randomBytes(16));
          const rootGroup = findRootGroup(tree);
          if (rootGroup === undefined) return yield* fail("vault_unreadable");
          childrenOf(rootGroup).push(buildEntry({ uuid, fields, now }));
          const expected: VaultEntry = {
            id: VaultEntryId.make(uuid),
            name: fields.name,
            username: fields.username,
            url: fields.url,
            secret: fields.secret,
            notes: fields.notes,
            projectIds: fields.projectIds,
            updatedAt: now,
          };
          yield* commitMutation(tree, { entry: expected, removedId: "" });
          return expected;
        }),
      );
    },
  );

  return VaultStore.of({ availability, list, findByName, create, update, remove, saveByName });
});

export const layer = Layer.effect(VaultStore, make);
