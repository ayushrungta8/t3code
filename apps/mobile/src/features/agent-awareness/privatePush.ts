import * as Effect from "effect/Effect";
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";

import { loadOrCreateAgentAwarenessDeviceId } from "../../persistence/imperative";
import { configurePrivateAndroidNotifications, privatePushSender } from "./androidNotifications";
import { requestAgentNotificationPermission } from "./notificationPermissions";

/** Hands this phone's FCM token to the private sender on start and on every return to the app. */
export function installPrivatePush(): () => void {
  const sender = privatePushSender();
  if (!sender) return () => {};

  const register = async (pushed?: Notifications.DevicePushToken) => {
    const permission = await Effect.runPromise(requestAgentNotificationPermission);
    if (permission.type !== "granted") return;
    // Reading the token emits the token event again, so the listener must pass its own along.
    const token = pushed ?? (await Notifications.getDevicePushTokenAsync());
    const deviceId = await loadOrCreateAgentAwarenessDeviceId();
    configurePrivateAndroidNotifications(deviceId);
    await fetch(sender.url, {
      method: "POST",
      headers: { authorization: `Bearer ${sender.secret}`, "content-type": "application/json" },
      body: JSON.stringify({ deviceId, token: token.data }),
    });
  };
  // Failure means the sender is unreachable (Tailscale off); the next return to the app retries.
  const refresh = (token?: Notifications.DevicePushToken) => void register(token).catch(() => {});

  refresh();
  const tokenSubscription = Notifications.addPushTokenListener(refresh);
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  return () => {
    tokenSubscription.remove();
    appStateSubscription.remove();
  };
}
