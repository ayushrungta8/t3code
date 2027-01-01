import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as VaultPin from "../vault/VaultPin.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

const PIN_PATTERN = /^\d{6,12}$/;

const userError = (userMessage: string) =>
  new CliError.UserError({ cause: userMessage, userMessage });

const readPipedPin = () =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        const stdin = process.stdin;
        const chunks: string[] = [];
        const cleanup = () => {
          stdin.removeListener("data", onData);
          stdin.removeListener("end", onEnd);
          stdin.removeListener("error", onError);
        };
        const onData = (chunk: string | Buffer) => {
          chunks.push(String(chunk));
        };
        const onEnd = () => {
          cleanup();
          resolve(chunks.join(""));
        };
        const onError = () => {
          cleanup();
          reject(new Error("read failed"));
        };
        stdin.setEncoding("utf8");
        stdin.on("data", onData);
        stdin.once("end", onEnd);
        stdin.once("error", onError);
        stdin.resume();
      }),
    catch: () => userError("Could not read the PIN from stdin."),
  });

const promptHidden = (label: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        const stdin = process.stdin;
        const stdout = process.stdout;
        stdout.write(label);
        const wasRaw = stdin.isRaw;
        if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding("utf8");
        let value = "";
        const cleanup = () => {
          stdin.removeListener("data", onData);
          if (typeof stdin.setRawMode === "function") stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdout.write("\n");
        };
        const onData = (chunk: string) => {
          for (const ch of chunk) {
            if (ch === "\r" || ch === "\n") {
              cleanup();
              resolve(value);
              return;
            }
            if (ch === "\u0003") {
              cleanup();
              reject(new Error("Cancelled."));
              return;
            }
            if (ch === "\u007f" || ch === "\b") {
              value = value.slice(0, -1);
              continue;
            }
            if (ch >= " " && ch <= "~") value += ch;
          }
        };
        stdin.on("data", onData);
      }),
    catch: (error) =>
      userError(
        error instanceof Error && error.message === "Cancelled."
          ? "Cancelled."
          : "Could not read the PIN from the terminal.",
      ),
  });

const readPin = Effect.gen(function* () {
  if (!process.stdin.isTTY) {
    const raw = yield* readPipedPin();
    const pin = raw.trim();
    if (!PIN_PATTERN.test(pin)) {
      return yield* userError("The vault PIN must be 6 to 12 digits.");
    }
    return pin;
  }
  const first = yield* promptHidden("New vault PIN (6-12 digits): ");
  const pin = first.trim();
  if (!PIN_PATTERN.test(pin)) {
    return yield* userError("The vault PIN must be 6 to 12 digits.");
  }
  const second = yield* promptHidden("Confirm vault PIN: ");
  if (second.trim() !== pin) {
    return yield* userError("The PINs do not match.");
  }
  return pin;
});

const resetPinCommand = Command.make("reset-pin", projectLocationFlags).pipe(
  Command.withDescription(
    "Clear the vault PIN on this machine so a new one can be set in T3 Code. Prompts twice, or reads the PIN from stdin when it is not a terminal.",
  ),
  Command.withHandler(
    Effect.fn("cli.vault.resetPin")(function* (flags) {
      yield* readPin;
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      yield* VaultPin.VaultPin.pipe(
        Effect.flatMap((pin) => pin.reset()),
        Effect.catchTags({
          VaultError: (error) =>
            Effect.fail(
              new CliError.UserError({ cause: error.reason, userMessage: error.message }),
            ),
        }),
        Effect.provide(
          VaultPin.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ServerConfig.layer(config)),
          ),
        ),
      );
      yield* Console.log("Vault PIN cleared. Open T3 Code to create a new PIN.");
    }),
  ),
);

export const vaultCommand = Command.make("vault").pipe(
  Command.withDescription("Manage the vault on this machine."),
  Command.withSubcommands([resetPinCommand]),
);
