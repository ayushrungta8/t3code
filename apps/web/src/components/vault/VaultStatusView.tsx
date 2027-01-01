import { T } from "gt-react";
import { AlertCircleIcon, KeyRoundIcon, ShieldOffIcon, WifiOffIcon } from "lucide-react";

import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Spinner } from "../ui/spinner";

export type VaultStatusIssueKind =
  | "disconnected"
  | "no_permission"
  | "missing_cli"
  | "key_missing"
  | "vault_missing"
  | "load_error";

export function VaultLoadingView() {
  return (
    <div
      role="status"
      className="flex flex-1 items-center justify-center gap-2 py-12 text-muted-foreground text-sm"
    >
      <Spinner />
      <T>Checking vault…</T>
    </div>
  );
}

export function VaultStatusView({
  kind,
  errorDetail,
  onRetry,
}: {
  readonly kind: VaultStatusIssueKind;
  readonly errorDetail?: string | null;
  readonly onRetry?: () => void;
}) {
  if (kind === "disconnected") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WifiOffIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>Environment disconnected</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Connect to an environment with vault support to open your secrets.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (kind === "no_permission") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldOffIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>No permission</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>This session cannot manage providers or access the vault on this environment.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (kind === "missing_cli") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <KeyRoundIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>KeePassXC is not installed</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Install KeePassXC on this computer so that <code dir="ltr">keepassxc-cli</code> is on
              the server's PATH.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        {onRetry ? (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <T>Check again</T>
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  if (kind === "key_missing") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertCircleIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>Vault key file is missing</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              The vault database exists, but its key file is missing. Restore the key file from your
              backup before trying again.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        {onRetry ? (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <T>Check again</T>
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  if (kind === "vault_missing") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertCircleIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>Vault file is missing</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              The vault key exists, but the vault database file is missing. Restore{" "}
              <code dir="ltr">vault.kdbx</code> from your backup before trying again.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        {onRetry ? (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <T>Check again</T>
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <AlertCircleIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>
          <T>Could not open vault</T>
        </EmptyTitle>
        <EmptyDescription>
          {errorDetail ? errorDetail : <T>The server could not report the vault status.</T>}
        </EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <T>Try again</T>
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
