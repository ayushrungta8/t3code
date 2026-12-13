import { Connection, ProfileStore } from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import {
  BoundedThreadSnapshotLoader,
  ThreadSnapshotLoader,
} from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AppRegistry, AppState, Platform } from "react-native";

import * as ConnectionPlatform from "../../connection/platform";
import { runtime } from "../../lib/runtime";
import { normalizeThreadDeepLink } from "./notificationPayload";

const layerResolver = Connection.layerHttpResolver.pipe(
  Layer.provideMerge(ConnectionPlatform.layer),
);
const layer = BoundedThreadSnapshotLoader.layer.pipe(Layer.provideMerge(layerResolver));

const syncThread = Effect.fn("mobile.syncNotifiedThread")(
  function* (path: string) {
    const normalized = normalizeThreadDeepLink(path);
    if (!normalized || AppState.currentState === "active") return;
    const [, , environment, thread] = normalized.split("/");
    if (!environment || !thread) return;
    const environmentId = EnvironmentId.make(decodeURIComponent(environment));
    const threadId = ThreadId.make(decodeURIComponent(thread));
    const targets = yield* Persistence.ConnectionTargetStore;
    if ((yield* targets.listDisabled).includes(environmentId)) return;
    const profiles = yield* ProfileStore.ConnectionProfileStore;
    const resolver = yield* Connection.ConnectionResolver;
    const loader = yield* ThreadSnapshotLoader;
    const cache = yield* Persistence.EnvironmentCacheStore;
    for (const target of yield* targets.list) {
      if (target.environmentId !== environmentId) continue;
      const snapshot = yield* Effect.gen(function* () {
        const profile =
          target._tag === "BearerConnectionTarget"
            ? yield* profiles.get(target.connectionId)
            : Option.none();
        const prepared = yield* resolver.prepare({ target, profile, enabled: true });
        return yield* loader.load(prepared, threadId);
      }).pipe(Effect.timeout("5 seconds"), Effect.option);
      if (Option.isNone(snapshot) || snapshot.value._tag === "unavailable") continue;
      if (snapshot.value._tag === "missing") return;
      const fresh = snapshot.value.snapshot;
      const previous = yield* cache.loadThread(environmentId, threadId);
      if (
        fresh.projection.thread.id === threadId &&
        (Option.isNone(previous) || previous.value.snapshotSequence < fresh.snapshotSequence) &&
        !(yield* targets.listDisabled).includes(environmentId) &&
        (yield* targets.list).some((current) => current.environmentId === environmentId)
      ) {
        yield* cache.saveThread(environmentId, fresh);
      }
      return;
    }
  },
  Effect.provide(layer),
  Effect.timeout("11 seconds"),
  (effect) => Effect.ignore(effect),
);

if (Platform.OS === "android") {
  AppRegistry.registerHeadlessTask(
    "T3BackgroundThreadSync",
    () => async (input: { readonly path?: unknown }) => {
      if (typeof input.path === "string") await runtime.runPromise(syncThread(input.path));
    },
  );
}
