import { environmentSupportsVault } from "@t3tools/client-runtime/vault";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMemo } from "react";

import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";

/** Connected environments with vault support and the permission to use the vault screen. */
export function useVaultEnvironments() {
  const { isReady, environments } = useEnvironments();
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environmentSupportsVault(environment.serverConfig?.environment.capabilities),
  );
  const connectedIdsKey = connected.map((environment) => environment.environmentId).join("\n");
  const scopeInputs = useMemo(
    () =>
      connectedIdsKey === ""
        ? []
        : connectedIdsKey.split("\n").map((environmentId) => ({
            environmentId: environmentId as EnvironmentId,
          })),
    [connectedIdsKey],
  );
  const permittedIds = useEnvironmentsWithScope(scopeInputs, AuthProvidersManageScope);
  const permitted = connected.filter((environment) => permittedIds.has(environment.environmentId));
  return { isReady, connected, environments: permitted };
}
