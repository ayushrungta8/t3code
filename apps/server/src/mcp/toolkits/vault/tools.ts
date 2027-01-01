import {
  OrchestratorMcpFailure,
  OrchestratorMcpVaultListResult,
  OrchestratorMcpVaultSaveInput,
  OrchestratorMcpVaultSaveResult,
  OrchestratorMcpVaultUseInput,
  OrchestratorMcpVaultUseResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
  ],
};

const VaultListTool = Tool.make("t3_vault_list", {
  ...shared,
  description:
    "List vault entries with names, usernames, URLs, and whether this thread's project needs approval. Never shows values or notes.",
  success: OrchestratorMcpVaultListResult,
})
  .annotate(Tool.Title, "List vault entries")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const VaultUseTool = Tool.make("t3_vault_use", {
  ...shared,
  description:
    "Use one saved vault entry's secret or username for this call. Same-project entries open without a card; other projects wait for an approval card that covers this call only, and a new call asks again. Returns an owner-only file by default, holding the exact value with no newline added; feed it to a command through stdin or an env var read from the file and never print it or put the value in arguments. Use delivery:'secretRef' only for a T3 tool that accepts one. Never ask the user to paste a saved value in chat.",
  parameters: OrchestratorMcpVaultUseInput,
  success: OrchestratorMcpVaultUseResult,
})
  .annotate(Tool.Title, "Use a vault entry")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const VaultSaveTool = Tool.make("t3_vault_save", {
  ...shared,
  description:
    "Save or replace a vault entry, always with a user approval card. Give name (up to 200 characters), optional username and url, and either file (an absolute path to a regular file of at most 256 KB that the server stats and reads before the card, which names it) or omit file so the user types the value on the card. There is no value parameter: never accept or send a secret value as an argument. A single-line file loses one trailing newline; a multi-line value such as a private key is kept exactly. New entries belong to this thread's project; replacing keeps its notes, projects, and omitted fields.",
  parameters: OrchestratorMcpVaultSaveInput,
  success: OrchestratorMcpVaultSaveResult,
})
  .annotate(Tool.Title, "Save to the vault")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const VaultToolkit = Toolkit.make(VaultListTool, VaultUseTool, VaultSaveTool);
