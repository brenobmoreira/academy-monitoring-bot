package br.app.shape

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.ByteArrayInputStream

private fun ComponentActivity.installLayout(layout: Int) {
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    val bars = SystemBarStyle.light(Color.TRANSPARENT, Color.BLACK)
    enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
    setContentView(layout)
    ViewCompat.setOnApplyWindowInsetsListener(requireViewById(R.id.root)) { view, insets ->
        val space = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                WindowInsetsCompat.Type.ime()
        )
        view.setPadding(space.left, space.top, space.right, space.bottom)
        insets
    }
}

class PrivacyActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        installLayout(R.layout.privacy)
        requireViewById<View>(R.id.close).setOnClickListener { finish() }
    }
}

class MainActivity : ComponentActivity() {
    private val site = ShapeSite(BuildConfig.SHAPE_ORIGIN)
    private lateinit var web: WebView
    private lateinit var permissions: WebPermissions
    private lateinit var health: ActivityPanel
    private var showingHealth = false
    private var failed = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        installLayout(R.layout.main)
        web = requireViewById(R.id.web)
        health = ActivityPanel(this, requireViewById(R.id.health))
        permissions = WebPermissions(this, web, site)
        requireViewById<View>(R.id.shape).setOnClickListener { switch(false) }
        requireViewById<View>(R.id.activity_tab).setOnClickListener { switch(true) }
        requireViewById<View>(R.id.retry).setOnClickListener {
            failed = false
            displayWeb()
            web.loadUrl(site.home)
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (showingHealth) {
                    switch(false)
                    return
                }
                val history = web.copyBackForwardList()
                if (history.currentIndex > 0 && site.allows(history.getItemAtIndex(history.currentIndex - 1)?.url)) {
                    permissions.discardPrompts()
                    web.goBack()
                } else {
                    finish()
                }
            }
        })
        switch(false)
        configureWeb()
        web.loadUrl(site.home)
    }

    private fun switch(toHealth: Boolean) {
        showingHealth = toHealth
        fun select(id: Int, selected: Boolean) {
            requireViewById<Button>(id).apply {
                isSelected = selected
                setTextColor(Color.parseColor(if (selected) "#A6360A" else "#514E48"))
                setBackgroundColor(Color.parseColor(if (selected) "#FFE6D7" else "#FFFFFF"))
            }
        }
        select(R.id.shape, !toHealth)
        select(R.id.activity_tab, toHealth)
        if (toHealth) {
            permissions.discardPrompts()
            web.onPause()
            health.show()
        } else {
            health.leave()
            web.onResume()
        }
        displayWeb()
    }

    private fun displayWeb() {
        web.visibility = if (!showingHealth && !failed) View.VISIBLE else View.GONE
        requireViewById<View>(R.id.error).visibility = if (!showingHealth && failed) View.VISIBLE else View.GONE
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWeb() {
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(true) // Keep target=_blank out of the current WebView.
            setGeolocationEnabled(false)
            mediaPlaybackRequiresUserGesture = true
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        filterServiceWorker(site)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                !request.isForMainFrame || !site.allows(request.url.toString())

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
                filterRequest(site, request)

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                permissions.navigationStarted()
                if (!site.allows(url)) {
                    view.stopLoading()
                    pageFailed()
                }
            }

            override fun onPageCommitVisible(view: WebView, url: String?) {
                if (!failed && site.allows(url)) permissions.navigationCommitted()
                else pageFailed()
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                permissions.discardPrompts()
                if (!site.allows(url)) {
                    view.stopLoading()
                    pageFailed()
                }
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                pageFailed()
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) pageFailed()
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) pageFailed()
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message) =
                false

            override fun onPermissionRequest(request: PermissionRequest) = permissions.requestMedia(request)
            override fun onPermissionRequestCanceled(request: PermissionRequest) = permissions.canceled(request)
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ) = permissions.chooseFile(view, callback, params)
        }
        permissions.install()
    }

    private fun pageFailed() {
        permissions.navigationStarted()
        failed = true
        displayWeb()
    }

    override fun onResume() {
        super.onResume()
        if (!showingHealth) web.onResume()
    }

    override fun onPostResume() {
        super.onPostResume()
        if (showingHealth) health.onFocus() else permissions.onFocus()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (showingHealth) {
            if (hasFocus) health.onFocus() else health.clear()
        } else if (hasFocus && ::permissions.isInitialized) permissions.onFocus()
    }

    override fun onPause() {
        health.clear()
        web.onPause()
        super.onPause()
    }

    override fun onStop() {
        permissions.discardPrompts(stopping = true)
        super.onStop()
    }

    override fun onDestroy() {
        permissions.navigationStarted()
        (web.parent as? ViewGroup)?.removeView(web)
        web.destroy()
        super.onDestroy()
    }
}

private fun filterRequest(site: ShapeSite, request: WebResourceRequest): WebResourceResponse? {
    if (site.allows(request.url.toString(), request.isForMainFrame)) return null
    return WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(byteArrayOf()))
}

private fun filterServiceWorker(site: ShapeSite) {
    val controller = ServiceWorkerController.getInstance()
    controller.serviceWorkerWebSettings.allowFileAccess = false
    controller.serviceWorkerWebSettings.allowContentAccess = false
    controller.setServiceWorkerClient(object : ServiceWorkerClient() {
        override fun shouldInterceptRequest(request: WebResourceRequest) = filterRequest(site, request)
    })
}
