package expo.modules.t3agentnotifications

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class BackgroundThreadSyncService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val path = intent?.getStringExtra("path") ?: return null
    val input = Arguments.createMap().apply { putString("path", path) }
    return HeadlessJsTaskConfig("T3BackgroundThreadSync", input, 15_000L, true)
  }

  companion object {
    fun start(context: Context, path: String) {
      try {
        context.startService(
          Intent(context, BackgroundThreadSyncService::class.java).putExtra("path", path)
        )
      } catch (_: IllegalStateException) {
        // Android can revoke the FCM background-start allowance before dispatch.
      }
    }
  }
}
