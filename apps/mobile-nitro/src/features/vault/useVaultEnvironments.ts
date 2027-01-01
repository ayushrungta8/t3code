import { useAtomValue } from "@effect/atom-react";
import { connectedVaultEnvironments } from "@t3tools/client-runtime/vault";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { environmentPresentations } from "../../state/environments.ts";
import { environmentSession, sessionHasScope } from "../../state/server.ts";

/** Connected environments with vault support and the permission to use the vault screen. */
export function useVaultEnvironments() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connected = connectedVaultEnvironments(presentations.values());
  const idsKey = connected.map((environment) => environment.environmentId).join("\n");
  const permittedAtom = useMemo(
    () =>
      Atom.make((get) => {
        const permitted = new Set<EnvironmentId>();
        for (const id of idsKey === "" ? [] : idsKey.split("\n")) {
          const environmentId = id as EnvironmentId;
          if (
            sessionHasScope(
              get(environmentSession.sessionStateAtom(environmentId)),
              AuthProvidersManageScope,
            )
          ) {
            permitted.add(environmentId);
          }
        }
        return permitted;
      }),
    [idsKey],
  );
  const permittedIds = useAtomValue(permittedAtom);
  return {
    connected,
    environments: connected.filter((environment) => permittedIds.has(environment.environmentId)),
  };
}
