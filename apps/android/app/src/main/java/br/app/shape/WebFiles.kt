package br.app.shape

import android.app.Activity
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class WebFiles(
    private val activity: ComponentActivity,
    private val action: WebAction,
    private val foreground: () -> Boolean,
) {
    private class Request(val callback: ValueCallback<Array<Uri>>, val types: Set<UploadType>)
    private val documents = DocumentSelection(activity.applicationContext)
    private var pending: Request? = null
    private var pickerOpen = false
    private var returned: Uri? = null
    private var work: Job? = null
    private var previous: File? = null
    val busy get() = pickerOpen || pending != null

    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        pickerOpen = false
        val request = pending ?: return@registerForActivityResult
        returned = if (it.resultCode == Activity.RESULT_OK)
            runCatching { documents.selected(requireNotNull(it.data)) }.getOrNull() else null
        if (returned == null) complete(request, null) else resume()
    }

    fun choose(callback: ValueCallback<Array<Uri>>, params: FileChooserParams, allowed: Boolean): Boolean {
        val types = UploadType.accepted(params.acceptTypes.toList())
        if (!allowed || busy || !foreground() || params.mode != FileChooserParams.MODE_OPEN ||
            types.isEmpty() || !action.consume()) {
            callback.onReceiveValue(null)
            return true
        }
        val request = Request(callback, types)
        pending = request
        work = activity.lifecycleScope.launch {
            val accept = action.check("file")
            if (pending !== request) return@launch
            if (!foreground() || accept == null || UploadType.accepted(listOf(accept)) != types) {
                complete(request, null)
                return@launch
            }
            try {
                pickerOpen = true
                picker.launch(documents.picker(types))
            } catch (_: RuntimeException) {
                pickerOpen = false
                complete(request, null)
            }
        }
        return true
    }

    // Activity results can arrive before onResume and window focus.
    fun resume() {
        val request = pending ?: return
        val source = returned ?: return
        if (!foreground()) return
        returned = null
        work = activity.lifecycleScope.launch {
            var copy: File? = null
            try {
                withContext(Dispatchers.IO) { copy = documents.snapshot(source, request.types) }
                val accept = action.check("return")
                if (pending === request && foreground() && accept != null &&
                    UploadType.accepted(listOf(accept)) == request.types) {
                    val uri = documents.uri(requireNotNull(copy))
                    previous?.delete()
                    previous = copy
                    copy = null
                    complete(request, uri)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Refused grant, unavailable provider, invalid format or read failure.
            } finally {
                copy?.delete()
                complete(request, null)
            }
        }
    }

    private fun complete(request: Request, uri: Uri?) {
        if (pending !== request) return
        pending = null
        returned = null
        request.callback.onReceiveValue(uri?.let { arrayOf(it) })
    }

    fun discard(stopping: Boolean = false) {
        previous?.delete()
        previous = null
        // ACTION_OPEN_DOCUMENT normally stops the host activity. Keep only that round-trip.
        if (stopping && pickerOpen && !activity.isFinishing && !activity.isChangingConfigurations) return
        work?.cancel()
        work = null
        pending?.let { complete(it, null) }
        // A canceled launch still owns the result slot until its old result is consumed.
    }
}
