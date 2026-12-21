package com.prismq.app.ui.screens

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.prismq.app.BuildConfig
import com.prismq.app.data.model.ExamDeviceInfoDto
import com.prismq.app.data.remote.ApiClient
import com.prismq.app.ui.MainViewModel
import com.prismq.app.ui.theme.KsbTheme
import com.prismq.app.util.ExamSecurityGuard
import com.prismq.app.util.ResourcePackManager
import org.json.JSONObject

private class PrismQNativeJsBridge(
    private val viewModel: MainViewModel,
    private val context: android.content.Context,
    private val activity: Activity?
) {
    @JavascriptInterface
    fun getDeviceSecurityInfo(): String {
        return runCatching {
            val info = ExamSecurityGuard.inspectDevice(context, activity)
            ApiClient.json.encodeToString(ExamDeviceInfoDto.serializer(), info)
        }.getOrElse { "{}" }
    }

    @JavascriptInterface
    fun setExamSecureMode(enabled: Boolean) {
        activity?.runOnUiThread {
            if (enabled) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        }
    }

    @JavascriptInterface
    fun getPackInfo(): String {
        val packCode = viewModel.activePackVersionCode
        val obj = JSONObject().apply {
            put("appVersionName", BuildConfig.VERSION_NAME)
            put("appVersionCode", BuildConfig.VERSION_CODE)
            put("packVersionCode", packCode)
            put("packVersionName", viewModel.activePackVersionName)
            put("hasWebBundle", ResourcePackManager.hasWebBundle(context, packCode))
        }
        return obj.toString()
    }

    @JavascriptInterface
    fun checkResourcePackNow() {
        activity?.runOnUiThread {
            viewModel.checkResourcePackUpdate(
                manual = true,
                onResult = { msg ->
                    Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                },
                onError = { err ->
                    Toast.makeText(context, err, Toast.LENGTH_SHORT).show()
                }
            )
        }
    }

    @JavascriptInterface
    fun switchToNativeMode() {
        activity?.runOnUiThread {
            viewModel.setHybridWebModeEnabled(false)
        }
    }

    @JavascriptInterface
    fun syncAuthToken(token: String?) {
        activity?.runOnUiThread {
            viewModel.syncAuthTokenFromWeb(token.orEmpty())
        }
    }

    @JavascriptInterface
    fun getAuthToken(): String = viewModel.cachedAuthToken
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun HybridWebShell(viewModel: MainViewModel) {
    val palette = KsbTheme.colors
    val context = LocalContext.current
    val activity = context as? Activity
    val baseOrigin = remember(viewModel.serverUrl) {
        viewModel.serverUrl.trimEnd('/')
    }
    val baseHost = remember(baseOrigin) {
        Uri.parse(baseOrigin).host.orEmpty()
    }

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var currentPath by remember { mutableStateOf("/") }
    var canGoBack by remember { mutableStateOf(false) }
    var pendingReloadNotice by remember { mutableStateOf(false) }
    var appliedRevision by remember { mutableIntStateOf(viewModel.webBundleRevision) }
    var filePathCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

    val fileChooserLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        filePathCallback?.onReceiveValue(uris.toTypedArray())
        filePathCallback = null
    }

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
    }

    DisposableEffect(Unit) {
        onDispose {
            runCatching { CookieManager.getInstance().flush() }
            activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            webViewRef?.destroy()
            webViewRef = null
        }
    }

    LaunchedEffect(viewModel.cachedAuthToken) {
        val token = viewModel.cachedAuthToken.trim()
        val view = webViewRef
        if (token.isNotEmpty() && view != null) {
            val quoted = JSONObject.quote(token)
            val js = """
                (function(){
                  try {
                    if (!localStorage.getItem('kaoshibao_auth_token')) {
                      localStorage.setItem('kaoshibao_auth_token', $quoted);
                    }
                  } catch (e) {}
                })();
            """.trimIndent()
            view.evaluateJavascript(js, null)
        }
    }

    LaunchedEffect(viewModel.webBundleRevision) {
        val rev = viewModel.webBundleRevision
        if (rev > appliedRevision) {
            appliedRevision = rev
            if (currentPath.contains("/exam/take")) {
                pendingReloadNotice = true
            } else {
                pendingReloadNotice = false
                webViewRef?.reload()
                Toast.makeText(context, "离线资源包已热更新生效", Toast.LENGTH_SHORT).show()
            }
        }
    }

    LaunchedEffect(viewModel.pendingShareCode) {
        val code = viewModel.pendingShareCode?.trim().orEmpty()
        if (code.isNotEmpty() && webViewRef != null) {
            val targetPath = if (code.startsWith("BK-")) "/banks/share/$code" else "/exam/join/$code"
            webViewRef?.loadUrl("$baseOrigin$targetPath")
            viewModel.clearPendingShareCode()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.canvas)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            update = { view ->
                view.setBackgroundColor(palette.canvas.toArgb())
            },
            factory = { ctx ->
                WebView(ctx).apply {
                    setBackgroundColor(palette.canvas.toArgb())
                    layoutParams = android.view.ViewGroup.LayoutParams(
                        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                        android.view.ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.databaseEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = true
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    settings.setSupportZoom(false)
                    settings.builtInZoomControls = false
                    settings.cacheMode = WebSettings.LOAD_DEFAULT
                    settings.userAgentString =
                        "${settings.userAgentString} PrismQAndroid/${BuildConfig.VERSION_NAME}"
                    runCatching {
                        val cm = CookieManager.getInstance()
                        cm.setAcceptCookie(true)
                        cm.setAcceptThirdPartyCookies(this, true)
                    }

                    addJavascriptInterface(
                        PrismQNativeJsBridge(viewModel, ctx.applicationContext, activity),
                        "PrismQNative"
                    )

                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): WebResourceResponse? {
                            val reqUrl = request?.url ?: return null
                            if (!request.method.equals("GET", ignoreCase = true)) return null
                            if (!reqUrl.host.equals(baseHost, ignoreCase = true)) return null

                            val path = reqUrl.path.orEmpty()
                            if (path == "/api" || path.startsWith("/api/") ||
                                path == "/s" || path.startsWith("/s/")
                            ) {
                                return null
                            }

                            val packVer = viewModel.activePackVersionCode
                            val relPath = path.trimStart('/').ifBlank { "index.html" }
                            val directStream = ResourcePackManager.openWebAssetStream(ctx, packVer, relPath)
                            if (directStream != null) {
                                val mime = ResourcePackManager.guessMimeType(relPath)
                                val headers = if (relPath == "index.html") {
                                    mapOf(
                                        "Cache-Control" to "no-cache, no-store, must-revalidate",
                                        "Access-Control-Allow-Origin" to baseOrigin
                                    )
                                } else {
                                    mapOf(
                                        "Cache-Control" to "public, max-age=31536000",
                                        "Access-Control-Allow-Origin" to baseOrigin
                                    )
                                }
                                return WebResourceResponse(mime, "UTF-8", 200, "OK", headers, directStream)
                            }

                            val isSpaRoute = !relPath.substringAfterLast('/').contains('.')
                            if (isSpaRoute) {
                                val indexStream = ResourcePackManager.openWebAssetStream(ctx, packVer, "index.html")
                                if (indexStream != null) {
                                    return WebResourceResponse(
                                        "text/html",
                                        "UTF-8",
                                        200,
                                        "OK",
                                        mapOf(
                                            "Cache-Control" to "no-cache, no-store, must-revalidate",
                                            "Access-Control-Allow-Origin" to baseOrigin
                                        ),
                                        indexStream
                                    )
                                }
                            }
                            return null
                        }

                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val reqUrl = request?.url ?: return false
                            val host = reqUrl.host.orEmpty()
                            if (host.equals(baseHost, ignoreCase = true)) {
                                return false
                            }
                            runCatching {
                                ctx.startActivity(Intent(Intent.ACTION_VIEW, reqUrl))
                            }
                            return true
                        }

                        override fun doUpdateVisitedHistory(
                            view: WebView?,
                            url: String?,
                            isReload: Boolean
                        ) {
                            super.doUpdateVisitedHistory(view, url, isReload)
                            canGoBack = view?.canGoBack() == true
                            val parsedPath = url?.let { Uri.parse(it).path }.orEmpty()
                            currentPath = parsedPath.ifBlank { "/" }
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            super.onPageFinished(view, url)
                            canGoBack = view?.canGoBack() == true
                            runCatching { CookieManager.getInstance().flush() }
                            if (view == null) return
                            val nativeToken = viewModel.cachedAuthToken.trim()
                            if (nativeToken.isNotBlank()) {
                                val quoted = JSONObject.quote(nativeToken)
                                val js = """
                                    (function(){
                                      try {
                                        if (!localStorage.getItem('kaoshibao_auth_token')) {
                                          localStorage.setItem('kaoshibao_auth_token', $quoted);
                                          window.location.reload();
                                        }
                                      } catch (e) {}
                                    })();
                                """.trimIndent()
                                view.evaluateJavascript(js, null)
                            } else {
                                val js = """
                                    (function(){
                                      try {
                                        var t = localStorage.getItem('kaoshibao_auth_token');
                                        if (t && window.PrismQNative && window.PrismQNative.syncAuthToken) {
                                          window.PrismQNative.syncAuthToken(t);
                                        }
                                      } catch (e) {}
                                    })();
                                """.trimIndent()
                                view.evaluateJavascript(js, null)
                            }
                        }
                    }

                    webChromeClient = object : WebChromeClient() {
                        override fun onShowFileChooser(
                            webView: WebView?,
                            callback: ValueCallback<Array<Uri>>?,
                            fileChooserParams: FileChooserParams?
                        ): Boolean {
                            filePathCallback?.onReceiveValue(null)
                            filePathCallback = callback
                            val acceptTypes = fileChooserParams?.acceptTypes
                                ?.filter { it.isNotBlank() }
                                ?.toTypedArray()
                                ?.takeIf { it.isNotEmpty() }
                                ?: arrayOf("*/*")
                            fileChooserLauncher.launch(acceptTypes)
                            return true
                        }
                    }

                    webViewRef = this
                    val initialCode = viewModel.pendingShareCode?.trim().orEmpty()
                    val startUrl = if (initialCode.isNotEmpty()) {
                        viewModel.clearPendingShareCode()
                        if (initialCode.startsWith("BK-")) "$baseOrigin/banks/share/$initialCode"
                        else "$baseOrigin/exam/join/$initialCode"
                    } else {
                        "$baseOrigin/"
                    }
                    loadUrl(startUrl)
                }
            }
        )

        if (pendingReloadNotice) {
            Surface(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(horizontal = 16.dp, vertical = 10.dp)
                    .fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                color = palette.brand,
                shadowElevation = 6.dp
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "新离线资源包已就绪（交卷后生效）",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color.White,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        onClick = {
                            pendingReloadNotice = false
                            webViewRef?.reload()
                        }
                    ) {
                        Text("立即刷新", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                    }
                }
            }
        }
    }
}
