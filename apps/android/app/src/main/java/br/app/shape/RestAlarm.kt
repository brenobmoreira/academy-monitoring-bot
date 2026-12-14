package br.app.shape

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import java.lang.ref.WeakReference
import java.security.MessageDigest
import java.util.UUID

private const val CHANNEL = "rest"
private const val NOTICE = 1
private const val ENABLED = "enabled"
private const val ID = "pending_id"
private const val TOKEN = "generation"
private const val DUE = "due_elapsed"

// Commands and the non-exported receiver run serially on the main thread.
internal class RestAlarm(private val context: Context) {
    // Only the live document that scheduled this generation can cover the native alert.
    // A cold receiver, a different activity or a navigation defaults to background delivery.
    private var workoutVisible: (() -> Boolean)? = null
    private companion object {
        var owner: WeakReference<RestAlarm>? = null
    }

    fun leaveDocument() {
        workoutVisible = null
    }

    private val prefs = context.getSharedPreferences("rest", Context.MODE_PRIVATE)
    private val alarms = context.getSystemService(AlarmManager::class.java)!!
    private val notifications = context.getSystemService(NotificationManager::class.java)!!

    private fun authorized(): Boolean =
        (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED) && notifications.areNotificationsEnabled() &&
            notifications.getNotificationChannel(CHANNEL)?.importance?.let { it > NotificationManager.IMPORTANCE_NONE } == true

    fun enable(): Boolean {
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.rest_channel), NotificationManager.IMPORTANCE_DEFAULT)
        )
        if (!authorized()) return false
        return prefs.edit().putBoolean(ENABLED, true).commit()
    }

    private fun operation(token: String): PendingIntent {
        val intent = Intent(context, RestReceiver::class.java).setAction(token)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    private fun clear(disable: Boolean = false): Boolean {
        val token = prefs.getString(TOKEN, null)
        owner = null
        val editor = prefs.edit().remove(TOKEN).remove(ID).remove(DUE)
        if (disable) editor.remove(ENABLED)
        val saved = editor.commit()
        if (token != null) alarms.cancel(operation(token))
        for (notice in notifications.activeNotifications) {
            if (notice.id == NOTICE && notice.notification.channelId == CHANNEL) {
                notifications.cancel(notice.tag, NOTICE)
            }
        }
        return saved
    }

    fun disable() = clear(disable = true)

    // Match a late cancellation without retaining the web ID after delivery.
    private fun tag(id: String) = android.util.Base64.encodeToString(
        MessageDigest.getInstance("SHA-256").digest(id.toByteArray()), android.util.Base64.NO_WRAP
    )

    fun cancel(id: String): Boolean {
        if (prefs.getString(ID, null) == id) return clear()
        val tag = tag(id)
        if (notifications.activeNotifications.none { it.id == NOTICE && it.tag == tag }) return false
        notifications.cancel(tag, NOTICE)
        return true
    }

    fun schedule(command: RestCommand, visible: () -> Boolean): Boolean {
        if (!prefs.getBoolean(ENABLED, false) || !clear() || !authorized()) return false
        val token = UUID.randomUUID().toString()
        val due = SystemClock.elapsedRealtime() + command.seconds * 1000L
        if (!prefs.edit().putString(ID, command.id).putString(TOKEN, token).putLong(DUE, due).commit()) {
            clear()
            return false
        }
        return try {
            alarms.setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                due,
                operation(token),
            )
            workoutVisible = visible
            owner = WeakReference(this)
            true
        } catch (_: RuntimeException) {
            clear()
            false
        }
    }

    fun deliver(token: String) {
        if (prefs.getString(TOKEN, null) != token) return
        val due = prefs.getLong(DUE, 0L)
        val id = prefs.getString(ID, null)
        val visible = owner?.get()?.workoutVisible?.invoke() == true
        owner = null
        if (!prefs.edit().remove(TOKEN).remove(ID).remove(DUE).commit()) return
        if (id == null || !RestDelivery.shouldNotify(due, SystemClock.elapsedRealtime(), visible)) return
        if (!prefs.getBoolean(ENABLED, false) || !authorized()) return
        val open = PendingIntent.getActivity(
            context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_timer)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(context.getString(R.string.rest_finished))
            .setVisibility(Notification.VISIBILITY_SECRET)
            .setTimeoutAfter(40_000L)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try {
            notifications.notify(tag(id), NOTICE, notification)
        } catch (_: SecurityException) {
            // Permission could have been revoked between checking and notifying.
        }
    }
}

class RestReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        RestAlarm(context).deliver(intent.action ?: return)
    }
}
