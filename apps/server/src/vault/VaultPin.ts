// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Kdf Kdf.argon2id requires Node 24.7+, outside this repo's Node range; scrypt from node:crypto runs everywhere it supports.
import * as NodeCrypto from "node:crypto";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  VaultError,
  VaultToken,
  type VaultFailureReason,
  type VaultSession,
} from "@t3tools/contracts/vault";
import * as Base64 from "effect/encoding/Base64";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const PIN_SECRET_NAME = "vault-pin";
const MAX_FAILURES_BEFORE_LOCK = 5;
const LOCK_BASE_MS = 60_000;
const LOCK_MAX_MS = 60 * 60_000;
const IDLE_MS = 5 * 60_000;
const ABSOLUTE_MS = 12 * 60 * 60_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const SCRYPT_N = 2 ** 17;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 512 * 1024 * 1024;

const PinRecord = Schema.Struct({
  hash: Schema.String.check(Schema.isMinLength(1)),
  generation: Schema.String.check(Schema.isMinLength(1)),
  failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lockedUntil: Schema.NullOr(Schema.String),
});
type PinRecord = typeof PinRecord.Type;

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(PinRecord));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(PinRecord));

export class VaultPin extends Context.Service<
  VaultPin,
  {
    readonly status: () => Effect.Effect<
      { readonly pinSet: boolean; readonly lockedUntil?: string },
      VaultError
    >;
    readonly create: (
      pin: string,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultSession, VaultError>;
    readonly unlock: (
      pin: string,
      sessionId: AuthSessionId,
    ) => Effect.Effect<VaultSession, VaultError>;
    readonly verifySession: (
      token: VaultToken,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, VaultError>;
    readonly change: (input: {
      readonly token: VaultToken;
      readonly currentPin: string;
      readonly newPin: string;
      readonly sessionId: AuthSessionId;
    }) => Effect.Effect<VaultSession, VaultError>;
    readonly lock: (token: VaultToken) => Effect.Effect<void, VaultError>;
    readonly reset: (newPin: string) => Effect.Effect<void, VaultError>;
  }
>()("t3/vault/VaultPin") {}

const fail = (
  reason: VaultFailureReason,
  extra?: { readonly attemptsLeft?: number; readonly lockedUntil?: string },
) => new VaultError({ reason, ...extra });

interface ParsedHash {
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const parseHash = (stored: string): ParsedHash | null => {
  const parts = stored.split("$");
  if (
    parts.length !== 6 ||
    parts[0] !== "scrypt" ||
    parts[1] !== String(SCRYPT_N) ||
    parts[2] !== String(SCRYPT_R) ||
    parts[3] !== String(SCRYPT_P)
  ) {
    return null;
  }
  const salt = Buffer.from(parts[4] ?? "", "base64");
  const hash = Buffer.from(parts[5] ?? "", "base64");
  if (salt.length !== SALT_BYTES || hash.length !== HASH_BYTES) return null;
  return { salt, hash };
};

const deriveScrypt = (pin: string, salt: Uint8Array) =>
  Effect.tryPromise({
    try: () =>
      new Promise<Buffer>((resolve, reject) => {
        NodeCrypto.scrypt(
          pin,
          salt,
          HASH_BYTES,
          { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM },
          (error, derived) => {
            if (error !== null) reject(error);
            else resolve(derived);
          },
        );
      }),
    catch: () => fail("pin_unreadable"),
  });

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const tokenHash = (token: string) => NodeCrypto.createHash("sha256").update(token).digest("hex");

const lockoutDurationMs = (failures: number): number =>
  Math.min(LOCK_BASE_MS * 2 ** (failures - MAX_FAILURES_BEFORE_LOCK), LOCK_MAX_MS);

interface SessionRecord {
  readonly sessionId: AuthSessionId;
  readonly generation: string;
  readonly issuedAtMs: number;
  lastUsedMs: number;
}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const pinLock = yield* Semaphore.make(1);
  const sessions = new Map<string, SessionRecord>();

  const readRecord = Effect.fnUntraced(function* () {
    const raw = yield* secrets
      .get(PIN_SECRET_NAME)
      .pipe(Effect.mapError(() => fail("pin_unreadable")));
    if (Option.isNone(raw)) return Option.none<PinRecord>();
    const text = new TextDecoder().decode(raw.value);
    const record = yield* decodeRecord(text).pipe(Effect.mapError(() => fail("pin_unreadable")));
    if (record.lockedUntil !== null && Number.isNaN(Date.parse(record.lockedUntil))) {
      return yield* fail("pin_unreadable");
    }
    return Option.some(record);
  });

  const writeRecord = Effect.fnUntraced(
    function* (record: PinRecord) {
      const text = yield* encodeRecord(record);
      yield* secrets.set(PIN_SECRET_NAME, new TextEncoder().encode(text));
    },
    Effect.mapError(() => fail("pin_unreadable")),
  );

  const hashPin = Effect.fnUntraced(function* (pin: string) {
    const salt = yield* random
      .randomBytes(SALT_BYTES)
      .pipe(Effect.mapError(() => fail("pin_unreadable")));
    const derived = yield* deriveScrypt(pin, salt);
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${Base64.encode(salt)}$${Base64.encode(derived)}`;
  });

  const matchesPin = Effect.fnUntraced(function* (pin: string, parsed: ParsedHash) {
    const derived = yield* deriveScrypt(pin, parsed.salt);
    return (
      derived.length === parsed.hash.length && NodeCrypto.timingSafeEqual(derived, parsed.hash)
    );
  });

  const newGeneration = Effect.fnUntraced(function* () {
    const bytes = yield* random.randomBytes(32).pipe(Effect.mapError(() => fail("pin_unreadable")));
    return toHex(bytes);
  });

  const issueSession = Effect.fnUntraced(function* (
    generation: string,
    sessionId: AuthSessionId,
    nowMs: number,
  ) {
    const bytes = yield* random.randomBytes(32).pipe(Effect.mapError(() => fail("pin_unreadable")));
    const token = toHex(bytes);
    sessions.set(tokenHash(token), {
      sessionId,
      generation,
      issuedAtMs: nowMs,
      lastUsedMs: nowMs,
    });
    return { token: VaultToken.make(token), idleMs: IDLE_MS } satisfies VaultSession;
  });

  const attemptPin = Effect.fnUntraced(function* (record: PinRecord, pin: string, nowMs: number) {
    const parsed = parseHash(record.hash);
    if (parsed === null) return yield* fail("pin_unreadable");
    if (record.lockedUntil !== null) {
      const until = Date.parse(record.lockedUntil);
      if (until > nowMs) {
        return yield* fail("locked_out", { lockedUntil: record.lockedUntil });
      }
    }
    const nextFailures = record.failures + 1;
    const nextLockedUntil =
      nextFailures >= MAX_FAILURES_BEFORE_LOCK
        ? DateTime.formatIso(DateTime.makeUnsafe(nowMs + lockoutDurationMs(nextFailures)))
        : null;
    yield* writeRecord({ ...record, failures: nextFailures, lockedUntil: nextLockedUntil });
    const matches = yield* matchesPin(pin, parsed);
    if (!matches) {
      if (nextLockedUntil !== null) {
        return yield* fail("locked_out", { lockedUntil: nextLockedUntil });
      }
      return yield* fail("wrong_pin", { attemptsLeft: MAX_FAILURES_BEFORE_LOCK - nextFailures });
    }
    return { ...record, failures: 0, lockedUntil: null } satisfies PinRecord;
  });

  const status: VaultPin["Service"]["status"] = Effect.fn("VaultPin.status")(function* () {
    const record = yield* readRecord();
    if (Option.isNone(record)) return { pinSet: false };
    if (record.value.lockedUntil !== null) {
      const now = yield* Clock.currentTimeMillis;
      if (Date.parse(record.value.lockedUntil) > now) {
        return { pinSet: true, lockedUntil: record.value.lockedUntil };
      }
    }
    return { pinSet: true };
  });

  const create: VaultPin["Service"]["create"] = Effect.fn("VaultPin.create")(function* (
    pin: string,
    sessionId: AuthSessionId,
  ) {
    return yield* pinLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* readRecord();
        if (Option.isSome(existing)) return yield* fail("pin_already_set");
        const hash = yield* hashPin(pin);
        const generation = yield* newGeneration();
        const record: PinRecord = { hash, generation, failures: 0, lockedUntil: null };
        yield* writeRecord(record);
        const now = yield* Clock.currentTimeMillis;
        return yield* issueSession(generation, sessionId, now);
      }),
    );
  });

  const unlock: VaultPin["Service"]["unlock"] = Effect.fn("VaultPin.unlock")(function* (
    pin: string,
    sessionId: AuthSessionId,
  ) {
    return yield* pinLock.withPermits(1)(
      Effect.gen(function* () {
        const record = yield* readRecord();
        if (Option.isNone(record)) return yield* fail("pin_not_set");
        const now = yield* Clock.currentTimeMillis;
        const verified = yield* attemptPin(record.value, pin, now);
        yield* writeRecord(verified);
        return yield* issueSession(verified.generation, sessionId, now);
      }),
    );
  });

  const verifySession: VaultPin["Service"]["verifySession"] = Effect.fn("VaultPin.verifySession")(
    function* (token: VaultToken, sessionId: AuthSessionId) {
      const key = tokenHash(token);
      const session = sessions.get(key);
      if (session === undefined || session.sessionId !== sessionId) {
        return yield* fail("session_expired");
      }
      const record = yield* readRecord();
      if (Option.isNone(record) || record.value.generation !== session.generation) {
        sessions.delete(key);
        return yield* fail("session_expired");
      }
      const now = yield* Clock.currentTimeMillis;
      if (now - session.issuedAtMs >= ABSOLUTE_MS || now - session.lastUsedMs >= IDLE_MS) {
        sessions.delete(key);
        return yield* fail("session_expired");
      }
      session.lastUsedMs = now;
    },
  );

  const change: VaultPin["Service"]["change"] = Effect.fn("VaultPin.change")(function* (input) {
    return yield* pinLock.withPermits(1)(
      Effect.gen(function* () {
        yield* verifySession(input.token, input.sessionId);
        const record = yield* readRecord();
        if (Option.isNone(record)) return yield* fail("session_expired");
        const now = yield* Clock.currentTimeMillis;
        const reset = yield* attemptPin(record.value, input.currentPin, now);
        yield* writeRecord(reset);
        const nextHash = yield* hashPin(input.newPin);
        const generation = yield* newGeneration();
        yield* writeRecord({
          hash: nextHash,
          generation,
          failures: 0,
          lockedUntil: null,
        });
        sessions.clear();
        return yield* issueSession(generation, input.sessionId, now);
      }),
    );
  });

  const lock: VaultPin["Service"]["lock"] = Effect.fn("VaultPin.lock")(function* (token) {
    sessions.delete(tokenHash(token));
    return yield* Effect.void;
  });

  const reset: VaultPin["Service"]["reset"] = Effect.fn("VaultPin.reset")(function* (newPin) {
    yield* pinLock.withPermits(1)(
      Effect.gen(function* () {
        const hash = yield* hashPin(newPin);
        const generation = yield* newGeneration();
        yield* writeRecord({ hash, generation, failures: 0, lockedUntil: null });
        sessions.clear();
      }).pipe(Effect.asVoid),
    );
  });

  return VaultPin.of({ status, create, unlock, verifySession, change, lock, reset });
});

export const layer = Layer.effect(VaultPin, make);
