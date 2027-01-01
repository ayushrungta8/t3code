// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console, effecttsgo/global-date -- Standalone Node sender that runs beside the server without the Effect runtime.
// Sends this machine's T3 agent activity straight to one Android phone over FCM. Reads the T3
// database read-only, so it works with a stock server release. See README.md beside this file.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as DateTime from "effect/DateTime";

import { notificationForActivity } from "../../infra/relay/src/agentActivity/agentActivityPayloads.ts";
import {
  makeAggregateState,
  statusForPhase,
} from "../../infra/relay/src/agentActivity/agentActivityAggregate.ts";
import { shouldAlertForActivity } from "../../infra/relay/src/agentActivity/agentActivityAlerts.ts";
import {
  androidActivityData,
  androidRecipientData,
  fitFcmData,
} from "../../infra/relay/src/agentActivity/fcmPayloads.ts";
import {
  projectThreadAwarenessV2,
  subagentUserWait,
} from "../../packages/shared/src/agentAwareness.ts";
import { derivePendingBackgroundWork } from "../../packages/shared/src/orchestrationV2PendingBackgroundWork.ts";

// Must match the value the app passes to the native notification module.
const RECIPIENT_ID = "private-push";
const PACKAGE_NAME = "com.t3tools.t3code.preview";
const SCAN_MS = 2_000;
const ACTIVE_REFRESH_MS = 15 * 60_000;
const MIN_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;

const home = NodeOS.homedir();
const directory = process.env.PRIVATE_PUSH_DIR ?? `${home}/.local/state/t3-private-android/push`;
const userData = process.env.PRIVATE_PUSH_USERDATA ?? `${home}/.t3/userdata`;
const port = Number(process.env.PRIVATE_PUSH_PORT ?? 38460);

const path = (name: string) => `${directory}/${name}`;
const read = (file: string) => NodeFS.readFileSync(file, "utf8").trim();
function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(read(path(name))) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
function writeJson(name: string, value: unknown) {
  NodeFS.writeFileSync(path(`${name}.tmp`), JSON.stringify(value), { mode: 0o600 });
  NodeFS.renameSync(path(`${name}.tmp`), path(name));
}

type Registration = { deviceId: string; token: string };
type Sent = { identity: string; sentAt: number };
type State = Record<string, Sent>;

const environmentId = read(`${userData}/environment-id`);
const db = new NodeSqlite.DatabaseSync(`${userData}/statev2.sqlite`, {
  readOnly: true,
  timeout: 1500,
});
const selectThreads = db.prepare(`
  SELECT t.thread_id, t.payload_json AS thread, p.title AS project_title,
    latest.run_id, latest.status AS run_status, latest.completed_at,
    latest.payload_json AS run, live.run_id AS active_id, live.status AS active_status,
    request.payload_json AS request, request.created_at AS request_at,
    EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items AS item
      WHERE item.thread_id = t.thread_id AND item.run_id = latest.run_id
        AND item.type = 'run_interrupt_request') AS stopped
  FROM orchestration_v2_projection_threads AS t
  JOIN projection_projects AS p ON p.project_id = t.project_id AND p.deleted_at IS NULL
  LEFT JOIN orchestration_v2_projection_runs AS latest ON latest.run_id = (
    SELECT r.run_id FROM orchestration_v2_projection_runs AS r
    WHERE r.thread_id = t.thread_id AND r.status <> 'queued'
    ORDER BY r.ordinal DESC, r.run_id DESC LIMIT 1)
  LEFT JOIN orchestration_v2_projection_runs AS live ON live.run_id = (
    SELECT r.run_id FROM orchestration_v2_projection_runs AS r
    WHERE r.thread_id = t.thread_id
      AND r.status IN ('preparing','starting','running','waiting')
    ORDER BY r.ordinal DESC, r.run_id DESC LIMIT 1)
  LEFT JOIN orchestration_v2_projection_runtime_requests AS request
    ON request.runtime_request_id = (
    SELECT q.runtime_request_id FROM orchestration_v2_projection_runtime_requests AS q
    WHERE q.thread_id = t.thread_id AND q.status = 'pending'
    ORDER BY q.created_at DESC, q.runtime_request_id DESC LIMIT 1)
  WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
`);
const selectBackgroundProviders = db.prepare(`
  SELECT thread_id, payload_json FROM orchestration_v2_projection_provider_threads
  WHERE thread_id IS NOT NULL AND json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
`);
const selectBackgroundItems = db.prepare(`
  SELECT item.thread_id, item.payload_json FROM orchestration_v2_projection_turn_items AS item
  LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
  WHERE item.type IN ('command_execution','dynamic_tool','subagent')
    AND item.status IN ('running','waiting') AND (run.status IS NULL OR run.status <> 'rolled_back')
`);

const epoch = (value: unknown) => Date.parse((value as string | null) ?? "") || 0;

function readSnapshot() {
  const providers = Map.groupBy(selectBackgroundProviders.all(), (row) => row.thread_id as string);
  const items = Map.groupBy(selectBackgroundItems.all(), (row) => row.thread_id as string);
  const threads = selectThreads.all().map((row) => {
    const id = row.thread_id as string;
    // Rows come from the server's own projections, whose shape the shared projector reads.
    const thread = JSON.parse(row.thread as string);
    const request = row.request ? JSON.parse(row.request as string) : null;
    const run = row.run ? JSON.parse(row.run as string) : null;
    const observedAt = Math.max(
      epoch(thread.updatedAt),
      epoch(row.completed_at),
      epoch(row.request_at),
    );
    const semantics = {
      ...thread,
      status: row.run_status ?? "idle",
      activityRunStatus: row.active_status,
      latestRunStopRequested: Boolean(row.stopped),
      latestRunBackgroundWake: run?.source?.type === "background_wake",
      pendingBackgroundTasks: derivePendingBackgroundWork({
        latestRun: run,
        providerThreads: (providers.get(id) ?? []).map((entry) =>
          JSON.parse(entry.payload_json as string),
        ),
        turnItems: (items.get(id) ?? []).map((entry) => JSON.parse(entry.payload_json as string)),
        activeProviderThreadId: thread.activeProviderThreadId,
        hasActiveRun: row.active_id !== null,
        pullRequests: [thread.linkedPullRequest, thread.branchPullRequest].filter(Boolean),
      }),
      pendingRuntimeRequest: request,
      updatedAt: DateTime.makeUnsafe(observedAt),
    };
    return { id, row, semantics, request, observedAt };
  });

  const childRequests = new Map<string, { requestId: string; waits: boolean; when: number }>();
  for (const { semantics, row, observedAt } of threads) {
    const wait = subagentUserWait(semantics);
    if (!wait) continue;
    const root = semantics.lineage.rootThreadId ?? semantics.lineage.parentThreadId;
    const when = epoch(row.request_at) || observedAt;
    if (root && when > (childRequests.get(root)?.when ?? 0)) {
      childRequests.set(root, { requestId: wait.id, waits: wait.waitsForInput, when });
    }
  }

  return threads.flatMap(({ id, row, semantics, request, observedAt }) => {
    const child = childRequests.get(id);
    const projected = projectThreadAwarenessV2({
      environmentId: environmentId as never,
      project: { title: row.project_title as string },
      thread: semantics,
      pendingSubagentRequest: child
        ? {
            requestId: child.requestId as never,
            updatedAt: DateTime.makeUnsafe(child.when),
            waitsForInput: child.waits,
          }
        : null,
    });
    if (!projected?.phase) return [];
    if (projected.phase === "completed" && epoch(semantics.snoozedUntil) > observedAt) return [];
    const terminal = projected.phase === "completed" || projected.phase === "failed";
    const at = terminal
      ? epoch(row.completed_at) || observedAt
      : Math.max(observedAt, child?.when ?? 0);
    const identity = JSON.stringify([
      projected.phase,
      row.active_id ?? row.run_id,
      request?.id,
      child?.requestId,
    ]);
    return [{ id, projected, at, identity }];
  });
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
let accessToken: { value: string; expiresAt: number } | null = null;

async function authorize(account: { client_email: string; private_key: string }) {
  if (accessToken && accessToken.expiresAt > Date.now()) return accessToken.value;
  const iat = Math.floor(Date.now() / 1000);
  const claims = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp: iat + 3600,
  })}`;
  const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(claims), account.private_key);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${claims}.${signature.toString("base64url")}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Google sign-in returned HTTP ${response.status}`);
  const body = (await response.json()) as { access_token: string };
  accessToken = { value: body.access_token, expiresAt: Date.now() + 50 * 60_000 };
  return accessToken.value;
}

/** Returns false when Google says the phone's token is gone. */
async function send(token: string, data: Record<string, string>, alert: boolean) {
  const account = readJson<{ project_id: string; client_email: string; private_key: string }>(
    "firebase-service-account.json",
  );
  if (!account) throw new Error("firebase-service-account.json is missing");
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${await authorize(account)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          data,
          android: {
            priority: "HIGH",
            ttl: "300s",
            restricted_package_name: PACKAGE_NAME,
            ...(alert ? {} : { collapse_key: "t3-agent-activity" }),
          },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.ok) return true;
  if (response.status === 401) accessToken = null;
  const text = await response.text();
  if (response.status === 404 && text.includes("UNREGISTERED")) return false;
  throw new Error(`Google push returned HTTP ${response.status}`);
}

/** One push per alert; progress-only changes share a single quiet push. */
async function scan(registration: Registration, state: State) {
  const now = Date.now();
  const snapshot = readSnapshot().map((entry) => {
    const running = entry.projected.phase === "running" || entry.projected.phase === "starting";
    // A long run must keep its card alive, but a dead one should still expire.
    const at = running ? Math.max(entry.at, now - ACTIVE_REFRESH_MS) : entry.at;
    return {
      ...entry,
      running,
      activity: { ...entry.projected, updatedAt: new Date(at).toISOString() },
    };
  });
  const changed = snapshot.filter((entry) => {
    const sent = state[entry.id];
    return (
      sent?.identity !== entry.identity || (entry.running && now - sent.sentAt >= ACTIVE_REFRESH_MS)
    );
  });
  const present = new Set(snapshot.map((entry) => entry.id));
  const removed = Object.keys(state).filter((id) => !present.has(id));
  if (changed.length === 0 && removed.length === 0) return state;

  const aggregate = makeAggregateState({
    activeStates: snapshot.map((entry) => entry.activity),
    terminalState: null,
    nowMs: now,
  });
  const alerts = changed.flatMap(({ id, identity, activity }) => {
    if (state[id]?.identity === identity) return [];
    const wanted = shouldAlertForActivity({
      phase: activity.phase,
      updatedAt: activity.updatedAt,
      nowMs: now,
      preferences: {
        liveActivitiesEnabled: true,
        notificationsEnabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
    });
    if (!wanted) return [];
    const notification = notificationForActivity({
      ...activity,
      status: statusForPhase(activity.phase),
    });
    const alertIdentity = JSON.stringify([environmentId, id, activity.phase, activity.updatedAt]);
    return [
      {
        identity: alertIdentity,
        fields: {
          alert_id: NodeCrypto.hash("sha256", alertIdentity),
          alert_group: JSON.stringify([environmentId, id]),
          alert_title: notification.title,
          alert_body: notification.body,
          alert_path: notification.deepLink,
        },
      },
    ];
  });
  // A first run or a cleared phone with nothing to show has nothing to send.
  if (aggregate || alerts.length > 0 || Object.keys(state).length > 0) {
    for (const alert of alerts.length > 0 ? alerts : [null]) {
      const delivered = await send(
        registration.token,
        fitFcmData({
          t3_kind: "agent_activity",
          ...androidRecipientData(RECIPIENT_ID, registration.deviceId, "2.5.0"),
          updated_at: String(Date.now()),
          ...androidActivityData(aggregate, alert?.identity),
          ...alert?.fields,
        }),
        alert !== null,
      );
      if (!delivered) {
        NodeFS.rmSync(path("registration.json"), { force: true });
        console.log("The phone's push token expired. Open T3 Code on the phone to register again.");
        return state;
      }
    }
    console.log(`Sent ${alerts.length} alert(s), ${aggregate?.activeCount ?? 0} active`);
  }

  const next = { ...state };
  for (const id of removed) delete next[id];
  for (const entry of changed) next[entry.id] = { identity: entry.identity, sentAt: now };
  writeJson("sent.json", next);
  return next;
}

let registrationChanged = false;

function serveRegistration() {
  const secret = Buffer.from(`Bearer ${read(path("secret"))}`);
  NodeHttp.createServer((request, response) => {
    const reply = (status: number) => response.writeHead(status).end();
    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== secret.length || !NodeCrypto.timingSafeEqual(given, secret)) {
      return reply(401);
    }
    if (request.method !== "POST" || request.url !== "/register") return reply(404);
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 8_192) request.destroy();
    });
    request.on("end", () => {
      try {
        const { deviceId, token } = JSON.parse(body) as Partial<Registration>;
        if (typeof deviceId !== "string" || typeof token !== "string" || !deviceId || !token) {
          return reply(400);
        }
        const previous = readJson<Registration>("registration.json");
        if (previous?.deviceId !== deviceId || previous.token !== token) {
          writeJson("registration.json", { deviceId, token });
          registrationChanged = true;
          console.log("Registered a phone");
        }
        reply(204);
      } catch {
        reply(400);
      }
    });
  }).listen(port, "127.0.0.1");
}

if (process.argv.includes("--check")) {
  const counts: Record<string, number> = {};
  for (const { projected } of readSnapshot()) {
    counts[projected.phase] = (counts[projected.phase] ?? 0) + 1;
  }
  console.log("T3 state is readable", counts);
} else {
  serveRegistration();
  console.log(`Watching T3 activity; phone registration on 127.0.0.1:${port}`);
  let state = readJson<State>("sent.json") ?? {};
  let retryMs = MIN_RETRY_MS;
  while (true) {
    let wait = SCAN_MS;
    try {
      if (registrationChanged) {
        registrationChanged = false;
        state = {};
      }
      const registration = readJson<Registration>("registration.json");
      if (registration) state = await scan(registration, state);
      retryMs = MIN_RETRY_MS;
    } catch (error) {
      console.error(`Push failed, retrying in ${retryMs / 1000}s: ${(error as Error).message}`);
      wait = retryMs;
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    }
    await NodeTimersPromises.setTimeout(wait);
  }
}
