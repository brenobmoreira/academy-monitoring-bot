package br.app.shape

import android.Manifest
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.launch
import org.json.JSONObject

internal class WebPermissions(
    private val activity: ComponentActivity,
    private val web: WebView,
    private val site: ShapeSite,
) {
    private val alarm = RestAlarm(activity.applicationContext)
    private val action = WebAction(web)
    private val files = WebFiles(activity, action, ::foreground)
    private var committed = false
    private var dialog: AlertDialog? = null
    private var permissionOpen = false
    private var enabling: RestCommand? = null
    private var media: PermissionRequest? = null
    private var consented: PermissionRequest? = null
    private val mediaPermissions = mapOf(
        PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
        PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
    )

    private val askNotifications = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        permissionOpen = false
        finishEnable(it)
    }
    private val askMedia = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        permissionOpen = false
        finishMedia(true)
    }

    private fun pageReady() = committed && !activity.isFinishing && !activity.isDestroyed && site.allows(web.url)
    private fun visible() = pageReady() && web.isShown && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    private fun foreground() = visible() && web.hasWindowFocus() &&
        activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
        activity.getSystemService(PowerManager::class.java)?.isInteractive == true &&
        activity.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false
    private fun busy() = permissionOpen || dialog != null || media != null || files.busy

    fun chooseFile(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
        files.choose(callback, params, view === web && !busy())

    fun navigationStarted() {
        committed = false
        alarm.leaveDocument()
        discardPrompts()
    }

    fun navigationCommitted() {
        committed = site.allows(web.url)
    }

    fun discardPrompts(stopping: Boolean = false) {
        action.reset()
        files.discard(stopping)
        finishMedia(false)
        finishEnable(false)
    }

    fun install() {
        action.install(site)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(web, "ShapeRest", setOf(site.origin)) { view, message, source, main, _ ->
            if (!committed || !site.acceptsMessage(source.toString(), main, view.url) ||
                message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val command = RestCommand.parse(message.data) ?: return@addWebMessageListener
            when (command.type) {
                "enable" -> requestEnable(command)
                "schedule" -> reply(command, visible() && alarm.schedule(command, ::foreground))
                "cancel" -> reply(command, alarm.cancel(command.id))
                "disable" -> {
                    finishEnable(false)
                    reply(command, alarm.disable())
                }
            }
        }
    }

    private fun reply(command: RestCommand, ok: Boolean) {
        if (!pageReady()) return
        val detail = JSONObject().put("type", command.type).put("id", command.id).put("ok", ok)
        web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('shape-rest-native',{detail:$detail}))", null
        )
    }

    private fun granted(permission: String) =
        activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun requestEnable(command: RestCommand) {
        if (busy() || !visible() || !web.hasWindowFocus()) return reply(command, false)
        enabling = command
        // The listener provides no user-activation flag. Require a native gesture even before API 33.
        dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.rest_channel)
            .setMessage(R.string.rest_consent)
            .setNegativeButton(R.string.deny) { _, _ -> finishEnable(false) }
            .setOnCancelListener { finishEnable(false) }
            .setPositiveButton(R.string.allow) { _, _ ->
                dialog = null
                if (visible() && Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
                    permissionOpen = true
                    askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    finishEnable(true)
                }
            }.show()
    }

    private fun finishEnable(allow: Boolean) {
        val command = enabling ?: return
        enabling = null
        dialog?.dismiss()
        dialog = null
        reply(command, allow && visible() && alarm.enable())
    }

    fun requestMedia(request: PermissionRequest) {
        val resource = request.resources.singleOrNull()
        if (busy() || !foreground() || !site.isOrigin(request.origin.toString()) ||
            resource == null || resource !in mediaPermissions || !action.consume()) {
            request.deny()
            return
        }
        media = request
        activity.lifecycleScope.launch {
            val valid = action.check("media") == "ok"
            if (media !== request) return@launch
            if (valid && foreground()) confirmMedia(request, resource) else finishMedia(false)
        }
    }

    private fun confirmMedia(request: PermissionRequest, resource: String) {
        val message = if (resource == PermissionRequest.RESOURCE_VIDEO_CAPTURE)
            R.string.camera_consent else R.string.audio_consent
        dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.media_title)
            .setMessage(activity.getString(message, site.origin))
            .setNegativeButton(R.string.deny) { _, _ -> finishMedia(false) }
            .setOnCancelListener { finishMedia(false) }
            .setPositiveButton(R.string.allow) { _, _ ->
                if (media !== request) return@setPositiveButton
                dialog = null
                val needed = mediaPermissions.getValue(resource)
                if (visible() && !granted(needed)) {
                    permissionOpen = true
                    askMedia.launch(arrayOf(needed))
                } else {
                    finishMedia(true)
                }
            }.show()
    }

    fun canceled(request: PermissionRequest) {
        if (media !== request) return
        media = null
        consented = null
        dialog?.dismiss()
        dialog = null
    }

    private fun finishMedia(allow: Boolean) {
        val request = media ?: return
        if (!allow || !visible()) {
            canceled(request)
            request.deny()
            return
        }
        consented = request
        onFocus()
    }

    fun onFocus() {
        files.resume()
        val request = consented ?: return
        if (!foreground()) return
        consented = null
        activity.lifecycleScope.launch {
            val valid = action.check("grant") == "ok"
            if (media !== request) return@launch
            canceled(request)
            val resource = request.resources.singleOrNull()
            if (valid && foreground() && site.isOrigin(request.origin.toString()) &&
                resource != null && mediaPermissions[resource]?.let(::granted) == true) {
                request.grant(arrayOf(resource))
            } else request.deny()
        }
    }
}
