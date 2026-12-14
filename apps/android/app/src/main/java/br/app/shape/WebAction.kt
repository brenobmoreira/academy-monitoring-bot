package br.app.shape

import android.annotation.SuppressLint
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONTokener

// WebChromeClient supplies neither frame nor gesture for the chooser. Correlate a native
// action with a trusted event in the top document. Fail closed if any frame is present.
internal class WebAction(private val web: WebView) {
    private val gesture = UserGesture()

    @SuppressLint("ClickableViewAccessibility")
    fun install(site: ShapeSite) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        WebViewCompat.addDocumentStartJavaScript(web, SCRIPT, setOf(site.origin))
        web.filterTouchesWhenObscured = true
        web.setOnTouchListener { _, event ->
            val obscured = event.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0 ||
                (Build.VERSION.SDK_INT >= 29 &&
                    event.flags and MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED != 0)
            gesture.time = if (!obscured && event.actionMasked == MotionEvent.ACTION_UP)
                SystemClock.elapsedRealtime() else null
            false
        }
        web.setOnKeyListener { _, key, event ->
            gesture.time = if (event.action == KeyEvent.ACTION_UP && !event.isCanceled &&
                key in setOf(KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_DPAD_CENTER))
                SystemClock.elapsedRealtime() else null
            false
        }
    }

    fun reset() { gesture.time = null }

    fun consume() = gesture.consume(SystemClock.elapsedRealtime())

    suspend fun check(operation: String): String? = withTimeoutOrNull(2500L) {
        suspendCancellableCoroutine<String?> { result ->
            web.evaluateJavascript("window.__shapeAction && window.__shapeAction('$operation')") { value ->
                if (result.isActive) result.resume(runCatching {
                    JSONTokener(value).nextValue() as? String
                }.getOrNull())
            }
        }
    }

    private companion object {
        const val SCRIPT = """
            (() => {
              if (window !== top || !window.isSecureContext) return;
              let click, input, accept, page, started, used = true, framed = false;
              const frames = 'iframe,frame,object,embed';
              const safe = () => !framed && !window.length && !document.querySelector(frames);
              new MutationObserver(records => {
                for (const record of records) for (const node of record.addedNodes) {
                  if (node.nodeType === 1 && (node.matches(frames) || node.querySelector(frames)))
                    framed = true;
                }
              }).observe(document, {childList:true, subtree:true});
              window.addEventListener('click', event => {
                if (!safe() || document.hidden || !navigator.userActivation?.isActive) return;
                if (event.isTrusted) {
                  click = event; input = null; used = false;
                  started = performance.now(); page = location.href;
                }
                // Shape buttons synchronously click a hidden single-file input.
                const target = event.target;
                if (click?.eventPhase && target instanceof HTMLInputElement && target.type === 'file') {
                  input = target; accept = target.accept;
                }
              }, true);
              Object.defineProperty(window, '__shapeAction', {value: op => {
                if (document.hidden || !safe() || page !== location.href) return null;
                if (op === 'file' || op === 'media') {
                  if (used || performance.now() - started > 2500) return null;
                  used = true;
                } else if (!used) return null;
                if (op === 'media' || op === 'grant') return input ? null : 'ok';
                return input?.isConnected && !input.disabled && !input.multiple &&
                  !input.webkitdirectory && input.type === 'file' && input.accept === accept
                  ? accept : null;
              }});
            })();
        """
    }
}
