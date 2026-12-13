package expo.modules.t3agentnotifications

import android.app.Notification
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 33, 36], manifest = Config.NONE)
class AgentThreadNotificationsTest : AgentNotificationsFixture() {
  private val first = "/threads/environment/thread"
  private val second = "/threads/other-environment/thread"
  private val now = System.currentTimeMillis()

  private fun twoThreads(phase: String, at: Long, alert: Boolean = false) =
    update("unused", true).filterKeys { !it.startsWith("alert_") } + mapOf(
      "updated_at" to at.toString(),
      "activity_line_0" to "Working\tFirst thread\tOne project",
      "activity_line_1" to "Working\tSecond thread\tOther project",
      "activity_threads" to """[
        ["$first","$phase",${now + 60_000},$at,${if (alert) 1 else 0}],
        ["$second","running",${now + 60_000},$now,0]
      ]"""
    )

  @Test
  fun groupedAlertUpdatesOnlyItsOwnCardAndKeepsTheDeepLink() {
    val initial = twoThreads("running", now)
    AgentNotifications.receive(context, initial)
    val previousKeys = manager.activeNotifications.map { it.key }.toSet()
    assertEquals(2, previousKeys.size)

    val attention = twoThreads("waiting_for_input", now + 1, alert = true)
    AgentNotifications.receive(context, attention)
    AgentNotifications.receive(context, attention)
    AgentNotifications.receive(context, initial)

    val after = manager.activeNotifications
    assertEquals(previousKeys, after.map { it.key }.toSet())
    val card = after.single { it.tag.orEmpty().endsWith(first) }.notification
    assertEquals("First thread", card.extras.getString(Notification.EXTRA_TITLE))
    assertEquals(
      "t3code-dev://threads/environment/thread",
      shadowOf(card.contentIntent).savedIntent.dataString
    )
    assertTrue(card.extras.getBoolean("t3-thread-alert"))
    assertFalse(
      after.single {
        it.tag.orEmpty().endsWith(second)
      }.notification.extras.getBoolean("t3-thread-alert")
    )
    assertTrue(after.none { it.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0 })
  }

  @Test
  fun directAndGroupedDeliveryOfTheSameTransitionShareOneAlert() {
    val attention = twoThreads("waiting_for_input", now + 1, alert = true)
    AgentNotifications.receive(context, attention)
    val original = manager.activeNotifications.single { it.tag.orEmpty().endsWith(first) }
    AgentNotifications.receive(
      context,
      attention + mapOf(
        "alert_id" to "direct-delivery-of-same-event",
        "alert_title" to "A repeat must not change the card",
        "alert_path" to first,
        "alert_thread_phase" to "waiting_for_input",
        "alert_thread_revision" to (now + 1).toString(),
      )
    )
    val current = manager.activeNotifications.single { it.tag.orEmpty().endsWith(first) }
    assertEquals(
      original.notification.extras.getString(Notification.EXTRA_TITLE),
      current.notification.extras.getString(Notification.EXTRA_TITLE)
    )
  }

  @Test
  fun turningOffActivityClearsProgressAndKeepsAlerts() {
    AgentNotifications.receive(context, twoThreads("waiting_for_input", now + 1, alert = true))
    AgentNotifications.configure(context, "device", "user", "t3code-dev", false)
    assertEquals(1, manager.activeNotifications.size)
    assertTrue(manager.activeNotifications.single().tag.orEmpty().endsWith(first))
  }

  @Test
  fun dismissingOneThreadKeepsTheOtherAndEnablingActivityRestoresBoth() {
    val snapshot = twoThreads("running", now)
    AgentNotifications.receive(context, snapshot)
    AgentNotifications.dismiss(context, first)
    AgentNotifications.receive(context, snapshot)
    assertTrue(manager.activeNotifications.single().tag.orEmpty().endsWith(second))

    AgentNotifications.configure(context, "device", "user", "t3code-dev", false)
    AgentNotifications.configure(context, "device", "user", "t3code-dev", true)
    AgentNotifications.receive(context, snapshot)
    assertEquals(2, manager.activeNotifications.size)
  }
}
