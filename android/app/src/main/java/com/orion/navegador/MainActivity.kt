package com.orion.navegador

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.MediaStore
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.*
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URL
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private lateinit var store: Store
    private lateinit var root: LinearLayout
    private lateinit var tabBar: LinearLayout
    private lateinit var tabScroll: HorizontalScrollView
    private lateinit var address: EditText
    private lateinit var container: FrameLayout
    private lateinit var progress: ProgressBar
    private lateinit var shieldBtn: ImageButton
    private lateinit var extensionsBtn: ImageButton
    private lateinit var backBtn: ImageButton
    private lateinit var forwardBtn: ImageButton
    private lateinit var tabCount: TextView
    private val webViews = mutableMapOf<String, WebView>()
    /** Bloqueios do escudo por aba (página atual). Intercept roda fora da
     *  thread principal: mapa concorrente. */
    private val blockedCounts = java.util.concurrent.ConcurrentHashMap<String, Int>()
    /** Hosts que já falharam em HTTPS e voltaram para http nesta sessão. */
    private val httpsFallbackHosts = mutableSetOf<String>()
    private val iconBitmaps = mutableMapOf<String, Bitmap>() // url -> bitmap (avatar/favicon)
    private val avatarHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val avatarRunnable = object : Runnable {
        override fun run() { probeAvatar(activeTab()); avatarHandler.postDelayed(this, 5000) }
    }
    private var multiProfile = false
    // Seletor de arquivos do WebView (<input type=file>): sem
    // onShowFileChooser o toque no + do muse.ai não fazia nada (0.3.14).
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraPhotoUri: Uri? = null
    private var cameraPhotoFile: File? = null
    // Permissão de mídia do site aguardando a permissão Android real.
    private var pendingPermissionRequest: PermissionRequest? = null
    private val colors = listOf(0xFF7C3AED, 0xFFFF8A00, 0xFF0891B2, 0xFFDB2777, 0xFF16A34A, 0xFF2563EB, 0xFFDC2626, 0xFF9333EA).map { it.toInt() } // com alfa: sem alfa o fundo some
    private var bg = Color.parseColor("#17102B")
    private var panel = Color.parseColor("#241547")
    private var fgColor = Color.WHITE
    private var muted = Color.parseColor("#C4B5FD")
    private fun applyThemeColors() {
        val night = (resources.configuration.uiMode and
            android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val light = store.settings.theme == "light" ||
            (store.settings.theme == "system" && !night)
        if (light) {
            bg = Color.parseColor("#F3EFFF"); panel = Color.parseColor("#E2D9FF")
            fgColor = Color.parseColor("#241547"); muted = Color.parseColor("#5B4A8A")
        } else {
            bg = Color.parseColor("#17102B"); panel = Color.parseColor("#241547")
            fgColor = Color.WHITE; muted = Color.parseColor("#C4B5FD")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        multiProfile = try { WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) } catch (_: Throwable) { false }
        store = Store.fromJson(getSharedPreferences("orion", MODE_PRIVATE).getString("state", null))
        if (store.profiles.isEmpty()) {
            val p = store.createProfile("Principal", colors[0]); store.activeProfileId = p.id
            store.newTab(p.id)
        }
        if (store.profiles.none { it.id == store.activeProfileId })
            store.activeProfileId = store.profiles.first().id
        if (store.tabs.isEmpty()) store.newTab(store.activeProfileId)
        if (savedInstanceState == null && store.settings.startupNewTab)
            store.newTab(store.activeProfileId)
        applyThemeColors()
        window.statusBarColor = bg; window.navigationBarColor = bg
        if (store.settings.theme == "light" && Build.VERSION.SDK_INT >= 23)
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
                (if (Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
        buildUi()
        if (savedInstanceState == null) intent?.data?.toString()?.let { openInNewTab(it) }
        refreshAll()
        avatarHandler.postDelayed(avatarRunnable, 5000)
        if (!multiProfile) showFallbackWarning()
        if (store.settings.warpOnStart) openWarp(silent = true)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun rounded(fill: Int, radiusDp: Int = 12, stroke: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE; cornerRadius = dp(radiusDp).toFloat()
            setColor(fill)
            if (stroke != null) setStroke(dp(2), stroke)
        }
    private fun rippleBg(): android.graphics.drawable.Drawable? {
        val tv = TypedValue()
        return if (theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, tv, true))
            getDrawable(tv.resourceId) else null
    }
    /** Botão de texto normal: sem maiúsculas forçadas, sem largura mínima gigante do Button padrão. */
    private fun btn(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; setTextColor(fgColor)
        background = rounded(panel, 12); minWidth = 0; minimumWidth = 0
        minHeight = dp(48); minimumHeight = dp(48); textSize = 14f
        setPadding(dp(14), dp(6), dp(14), dp(6))
        setOnClickListener { onClick() }
    }
    /** Botão de ícone 48×48dp (alvo de toque), ícone vetorial tingido. */
    private fun iconBtn(iconRes: Int, description: String, onClick: () -> Unit) =
        ImageButton(this).apply {
            setImageResource(iconRes); setColorFilter(fgColor)
            contentDescription = description; background = rippleBg()
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(dp(12), dp(12), dp(12), dp(12))
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
            setOnClickListener { onClick() }
        }
    private fun buildUi() {
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(bg) }
        // Insets: targetSdk 35 desenha atrás das barras do sistema; sem isto a
        // interface sobrepõe relógio/bateria (prints da 0.3.11).
        root.setOnApplyWindowInsetsListener { v, insets ->
            v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            insets
        }
        // --- Abas no topo (padrão Vivaldi): favicon, título, × dentro da aba, + ---
        tabScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false; setBackgroundColor(bg)
        }
        tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(4), dp(4), dp(2))
        }
        tabScroll.addView(tabBar)
        root.addView(tabScroll, LinearLayout.LayoutParams(-1, dp(56)))
        // --- Barra de endereço: escudo, endereço, recarregar, extensões, menu ---
        val nav = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(bg); setPadding(dp(2), 0, dp(2), dp(4))
        }
        shieldBtn = iconBtn(R.drawable.ic_shield, "Privacidade desta aba") { showShield() }
        nav.addView(shieldBtn)
        address = EditText(this).apply {
            hint = "Buscar ou digitar endereço"; setTextColor(fgColor); setHintTextColor(muted)
            background = rounded(panel, 24); setSingleLine(); textSize = 15f
            setPadding(dp(16), 0, dp(16), 0); includeFontPadding = false
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, _, _ -> navigate(address.text.toString()); true }
        }
        nav.addView(address, LinearLayout.LayoutParams(0, dp(44), 1f))
        nav.addView(iconBtn(R.drawable.ic_reload, "Recarregar") { currentWeb()?.reload() })
        extensionsBtn = iconBtn(R.drawable.ic_extensions, "Extensões") { showExtensions() }
        extensionsBtn.visibility = if (store.settings.pinExtensions) View.VISIBLE else View.GONE
        nav.addView(extensionsBtn)
        nav.addView(iconBtn(R.drawable.ic_menu_dots, "Menu") { showMenu() })
        root.addView(nav, LinearLayout.LayoutParams(-1, dp(56)))
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100; visibility = View.GONE }
        root.addView(progress, LinearLayout.LayoutParams(-1, dp(2)))
        container = FrameLayout(this)
        root.addView(container, LinearLayout.LayoutParams(-1, 0, 1f))
        // --- Barra inferior (padrão Vivaldi): painéis, voltar, início, avançar, contador ---
        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(bg); setPadding(dp(4), dp(2), dp(4), dp(2))
        }
        fun bottomCell(view: View): LinearLayout = LinearLayout(this).apply {
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, dp(52), 1f)
            addView(view)
        }
        bottom.addView(bottomCell(iconBtn(R.drawable.ic_panels, "Painéis, perfis e serviços Orion") { showPanels() }))
        backBtn = iconBtn(R.drawable.ic_back, "Voltar") {
            currentWeb()?.takeIf { it.canGoBack() }?.goBack(); updateChrome() }
        bottom.addView(bottomCell(backBtn))
        bottom.addView(bottomCell(iconBtn(R.drawable.ic_home, "Página inicial") { goHome() }))
        forwardBtn = iconBtn(R.drawable.ic_forward, "Avançar") {
            currentWeb()?.takeIf { it.canGoForward() }?.goForward(); updateChrome() }
        bottom.addView(bottomCell(forwardBtn))
        tabCount = TextView(this).apply {
            text = "1"; textSize = 13f; setTextColor(fgColor); gravity = Gravity.CENTER
            background = rounded(panel, 8, muted); includeFontPadding = false
            layoutParams = LinearLayout.LayoutParams(dp(36), dp(30))
        }
        val countCell = bottomCell(tabCount)
        countCell.contentDescription = "Abas abertas"
        countCell.isClickable = true; countCell.background = rippleBg()
        countCell.setOnClickListener { showTabOverview() }
        bottom.addView(countCell)
        root.addView(bottom, LinearLayout.LayoutParams(-1, dp(56)))
        setContentView(root)
    }
    private fun isolationBlockedHtml(tab: TabState): String {
        val profile = store.profiles.firstOrNull { it.id == tab.profileId }?.name ?: "outro perfil"
        return "<html><head><meta name=viewport content='width=device-width,initial-scale=1'>" +
            "<style>body{background:#17102B;color:#fff;font-family:sans-serif;padding:24px 18px}" +
            "h1{color:#FF8A00;font-size:22px}p{color:#C4B5FD;line-height:1.5}</style></head><body>" +
            "<h1>Perfil não isolado neste aparelho</h1>" +
            "<p>Para não misturar o login de <b>" + profile + "</b> com o de outro perfil, " +
            "o Orion não carregou esta aba. Atualize o Android System WebView na Play Store " +
            "e reabra o Orion; com multi-profile ativo, cada aba usa só a conta do seu perfil.</p>" +
            "</body></html>"
    }
    /** Cloudflare WARP é VPN do sistema: o Orion abre o app oficial (não
     *  embute o WARP). Sem o app, oferece a página oficial. */
    private fun openWarp(silent: Boolean = false) {
        val pkg = "com.cloudflare.onedotonedotonedotone"
        val launch = packageManager.getLaunchIntentForPackage(pkg)
        if (launch != null) {
            try { startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                if (!silent) toast("Abrindo o Cloudflare WARP — ligue a chave lá e volte ao Orion.")
                return } catch (_: Exception) {}
        }
        if (silent) return
        AlertDialog.Builder(this).setTitle("Cloudflare WARP")
            .setMessage("O WARP é uma VPN do sistema, então ele roda no app oficial da " +
                "Cloudflare — o Orion abre esse app para você, sem embutir nada. " +
                "Instale o 1.1.1.1 (WARP) e ligue a chave lá.")
            .setPositiveButton("Instalar o WARP") { _, _ ->
                try { startActivity(Intent(Intent.ACTION_VIEW,
                    Uri.parse("market://details?id=$pkg"))) }
                catch (_: Exception) { openInNewTab("https://one.one.one.one/") } }
            .setNegativeButton("Cancelar", null).show()
    }
    private fun showOrionMusic() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(12), dp(20), dp(8))
            gravity = Gravity.CENTER_HORIZONTAL }
        layout.addView(ImageView(this).apply {
            setImageResource(R.drawable.ic_orion_music)
            layoutParams = LinearLayout.LayoutParams(dp(64), dp(64)) })
        layout.addView(TextView(this).apply {
            text = "Orion Music"; textSize = 20f; setTextColor(fgColor)
            gravity = Gravity.CENTER; setPadding(0, dp(10), 0, dp(6))
            includeFontPadding = false })
        layout.addView(TextView(this).apply {
            text = "Painel do Orion Music reservado no Android, com a identidade " +
                "Orion. O player ainda não tem código nesta versão — nada é " +
                "prometido antes de existir."
            textSize = 14f; setTextColor(muted); gravity = Gravity.CENTER
            includeFontPadding = false })
        AlertDialog.Builder(this).setView(layout)
            .setNegativeButton("Fechar", null).show()
    }
    private fun goHome() {
        val tab = activeTab() ?: return
        tab.url = Store.HOME; tab.title = "Nova aba"
        currentWeb()?.loadDataWithBaseURL(null, homeHtml(tab), "text/html", "UTF-8", null)
        address.setText(""); save(); refreshTabs()
    }
    /** Contador de abas, voltar/avançar e cor do escudo (perfil da aba ativa). */
    private fun updateChrome() {
        if (!::tabCount.isInitialized) return
        tabCount.text = store.tabs.size.toString()
        val wv = currentWeb()
        backBtn.alpha = if (wv?.canGoBack() == true) 1f else 0.35f
        forwardBtn.alpha = if (wv?.canGoForward() == true) 1f else 0.35f
        val profile = activeTab()?.let { t -> store.profiles.firstOrNull { it.id == t.profileId } }
        shieldBtn.setColorFilter(profile?.color ?: fgColor)
        extensionsBtn.visibility = if (store.settings.pinExtensions) View.VISIBLE else View.GONE
    }
    private fun destroyTabWebView(t: TabState) {
        webViews.remove(t.id)?.destroy()
        if (t.isPrivate && multiProfile) // sessão privada some junto com a aba
            try { ProfileStore.getInstance().deleteProfile("privado-" + t.id) } catch (_: Throwable) {}
    }
    private fun activeProfile() = store.profiles.firstOrNull { it.id == store.activeProfileId } ?: store.profiles.first()
    private fun activeTab() = store.tabs.firstOrNull { it.id == store.activeTabId }
        ?: store.tabsOf(activeProfile().id).firstOrNull()
    private fun currentWeb() = activeTab()?.let { webViews[it.id] }

    private var isolationWarned = false
    /** Nome do perfil no ProfileStore. Mantido igual ao das versões anteriores
     *  para não perder os logins já guardados de cada perfil. */
    private fun webViewProfileName(tab: TabState): String =
        if (tab.isPrivate) "privado-" + tab.id else "perfil-" + tab.profileId
    private fun makeWebView(tab: TabState): WebView {
        val wv = WebView(this)
        var isolated = false
        if (multiProfile) {
            try {
                // privada: perfil efêmero próprio, apagado ao fechar a aba.
                // setProfile ANTES de qualquer uso/load e conferido depois:
                // se não aplicar, a aba NÃO carrega no perfil padrão
                // compartilhado (era assim que a 2ª aba herdava o login).
                val profileName = webViewProfileName(tab)
                ProfileStore.getInstance().getOrCreateProfile(profileName)
                WebViewCompat.setProfile(wv, profileName)
                isolated = WebViewCompat.getProfile(wv).name == profileName
            } catch (_: Throwable) { isolated = false }
            if (!isolated) {
                multiProfile = false
                if (!isolationWarned) { isolationWarned = true
                    wv.post { showFallbackWarning() } }
            }
        }
        wv.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true; databaseEnabled = true
            loadWithOverviewMode = true; useWideViewPort = true; builtInZoomControls = true; displayZoomControls = false
            mediaPlaybackRequiresUserGesture = true
            setGeolocationEnabled(store.settings.permissionsAsk)
            allowFileAccess = false; allowContentAccess = false
            textZoom = store.settings.fontScale
            if (Build.VERSION.SDK_INT >= 21) mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, !store.settings.blockThirdPartyCookies)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url.toString()
                if (url.startsWith("orion://")) { // botões da página inicial Orion
                    runOnUiThread { when (url) {
                        "orion://adicionar-atalho" -> addShortcutDialog(tab.profileId)
                        "orion://personalizar" -> customizeHomeDialog(tab.profileId)
                        "orion://configuracoes" -> showSettings()
                        "orion://music" -> showOrionMusic()
                    } }
                    return true
                }
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    if (req.isForMainFrame) {
                        var prepared = Store.prepareUrl(url, store.settings)
                        if (Store.hostOf(prepared) in httpsFallbackHosts &&
                            prepared.startsWith("https://"))
                            prepared = "http://" + prepared.removePrefix("https://")
                        if (prepared != url) {
                            view.loadUrl(prepared, Store.privacyHeaders(store.settings))
                            return true
                        }
                    }
                    return false
                }
                if (url.startsWith("about:")) return false
                return try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))); true } catch (_: Exception) { true }
            }
            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                // Bloqueia antes de carregar (anúncio/rastreador de terceiro),
                // respeitando a exceção do site e contando para o escudo.
                if (!req.isForMainFrame && Store.shouldBlock(req.url.host,
                        Store.hostOf(tab.url), store.settings.blockTrackers,
                        store.isShieldOffFor(Store.hostOf(tab.url)))) {
                    blockedCounts.compute(tab.id) { _, v -> (v ?: 0) + 1 }
                    return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                }
                return null
            }
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                blockedCounts[tab.id] = 0 // contador é da página atual
            }
            override fun onReceivedError(view: WebView, req: WebResourceRequest,
                                         error: WebResourceError) {
                // HTTPS forçado falhou de verdade: volta para http uma vez
                // (site sem certificado não pode ficar inacessível).
                val url = req.url.toString()
                if (req.isForMainFrame && url.startsWith("https://") &&
                    store.settings.upgradeHttps && !Store.isLocalHost(req.url.host)) {
                    val host = req.url.host ?: return
                    if (httpsFallbackHosts.add(host))
                        view.loadUrl("http://" + url.removePrefix("https://"),
                            Store.privacyHeaders(store.settings))
                }
            }
            override fun onPageFinished(view: WebView, url: String) {
                tab.url = url
                tab.title = when {
                    url == Store.HOME || url == "about:blank" -> "Nova aba"
                    tab.isPrivate -> view.title?.takeIf { it.isNotBlank() } ?: "Aba privada"
                    else -> view.title?.takeIf { it.isNotBlank() } ?: url
                }
                if (!Store.isMuseUrl(url)) { tab.icon = null; tab.assistantName = null }
                else {
                    // Título da página é genérico; o nome vem do cabeçalho
                    // (probeAssistantName). Título só como reserva.
                    Store.assistantNameFromTitle(view.title, url)?.let { tab.assistantName = it }
                    tab.title = tab.assistantName ?: "Muse"
                }
                if (!tab.isPrivate) store.addHistory(tab.profileId, tab.title, url)
                save(); refreshTabs()
                if (tab.id == store.activeTabId) address.setText(if (url == Store.HOME) "" else url)
                if (!tab.isPrivate) { collectFavicon(tab); probeAvatar(tab) }
                else probeAssistantName(tab)
                if (url.startsWith("http")) {
                    if (store.settings.antiFingerprint || store.settings.globalPrivacyControl)
                        view.evaluateJavascript(Store.FINGERPRINT_JS, null)
                    if (store.settings.hideCookiePopups &&
                        !store.isShieldOffFor(Store.hostOf(url)))
                        view.evaluateJavascript(Store.COOKIE_POPUP_JS, null)
                }
                updateChrome()
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, p: Int) {
                progress.visibility = if (p in 1..99) View.VISIBLE else View.GONE; progress.progress = p
            }
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, msg: android.os.Message): Boolean {
                val t = store.newTab(tab.profileId); val nw = makeWebView(t); webViews[t.id] = nw
                (msg.obj as WebView.WebViewTransport).webView = nw; msg.sendToTarget(); refreshAll(); return true
            }
            override fun onPermissionRequest(req: PermissionRequest) {
                if (!store.settings.permissionsAsk) { req.deny(); return }
                runOnUiThread {
                    val labels = req.resources.map { when (it) {
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> "câmera"
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> "microfone"
                        else -> it } }
                    AlertDialog.Builder(this@MainActivity).setTitle("Permissão do site")
                        .setMessage("${req.origin} pede: ${labels.joinToString()}")
                        .setPositiveButton("Permitir") { _, _ -> grantSitePermission(req) }
                        .setNegativeButton("Negar") { _, _ -> req.deny() }
                        .setOnCancelListener { req.deny() }.show()
                }
            }
            override fun onPermissionRequestCanceled(req: PermissionRequest) {
                if (pendingPermissionRequest === req) pendingPermissionRequest = null
            }
            override fun onGeolocationPermissionsShowPrompt(
                origin: String, callback: GeolocationPermissions.Callback) {
                if (!store.settings.permissionsAsk) { callback.invoke(origin, false, false); return }
                runOnUiThread {
                    AlertDialog.Builder(this@MainActivity).setTitle("Localização")
                        .setMessage("$origin pede sua localização.")
                        .setPositiveButton("Permitir") { _, _ ->
                            requestAndroidPermissions(
                                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION)) { granted ->
                                callback.invoke(origin, granted, false) } }
                        .setNegativeButton("Negar") { _, _ -> callback.invoke(origin, false, false) }
                        .setOnCancelListener { callback.invoke(origin, false, false) }.show()
                }
            }
            // <input type=file> (ex.: + ao lado de Mensagem no muse.ai):
            // seletor múltiplo + câmera/galeria; cancelar limpa o callback.
            override fun onShowFileChooser(view: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    params: FileChooserParams): Boolean {
                filePathCallback?.onReceiveValue(null) // cancela o anterior
                filePathCallback = callback
                return try {
                    startActivityForResult(buildFileChooserIntent(params), REQUEST_FILE_CHOOSER)
                    true
                } catch (e: Exception) {
                    filePathCallback = null; callback.onReceiveValue(null)
                    toast("Não foi possível abrir o seletor de arquivos.")
                    false
                }
            }
            override fun onReceivedIcon(view: WebView, icon: Bitmap?) {
                if (icon != null) { iconBitmaps["fav:" + tab.id] = icon; refreshTabs() }
            }
        }
        wv.setDownloadListener { url, _, contentDisposition, mime, _ -> download(url, contentDisposition, mime) }
        when {
            // Sem isolamento confirmado e aba de outro perfil/privada: não
            // carregar no login compartilhado. Mostra aviso local em vez disso.
            !isolated && (tab.isPrivate || store.profiles.size > 1) ->
                wv.loadDataWithBaseURL(null, isolationBlockedHtml(tab), "text/html", "UTF-8", null)
            tab.url == Store.HOME ->
                wv.loadDataWithBaseURL(null, homeHtml(tab), "text/html", "UTF-8", null)
            else -> wv.loadUrl(Store.prepareUrl(tab.url, store.settings),
                Store.privacyHeaders(store.settings))
        }
        return wv
    }

    // Favicon do site (link rel=icon da página) como ícone da aba.
    private fun collectFavicon(tab: TabState) {
        if (tab.isPrivate) return
        val wv = webViews[tab.id] ?: return
        wv.evaluateJavascript(
            "(function(){var l=document.querySelector('link[rel~=icon]');" +
            "return l?l.href:(location.origin+'/favicon.ico');})()") { raw ->
            val url = Store.sanitizeIconUrl(raw?.trim('"')?.replace("\\/", "/"))
            if (url != null && url != tab.favicon) { tab.favicon = url; save(); loadIconBitmap(url) }
        }
    }
    // Avatar da assistente na página do Muse: só leitura do DOM, na sessão do
    // perfil da aba, sem enviar nada para fora. Sem avatar, fica o favicon.
    private fun probeAvatar(tab: TabState?) {
        probeAssistantName(tab)
        if (tab == null || tab.isPrivate || !Store.isMuseUrl(tab.url)) return
        val wv = webViews[tab.id] ?: return
        wv.evaluateJavascript(AVATAR_PROBE_JS) { raw ->
            try {
                val arr = JSONArray(raw?.let { org.json.JSONTokener(it).nextValue() as? String } ?: "[]")
                val candidates = mutableListOf<AvatarCandidate>()
                for (i in 0 until arr.length()) { val o = arr.getJSONObject(i)
                    candidates.add(AvatarCandidate(o.optString("src"), o.optString("alt"),
                        o.optString("className"), o.optInt("width"), o.optInt("height"),
                        o.optInt("naturalWidth"), o.optBoolean("inHeader"), o.optBoolean("rounded"))) }
                val icon = Store.chooseAvatarCandidate(candidates, tab.url)
                if (icon != null && icon != tab.icon) { tab.icon = icon; save(); loadIconBitmap(icon); refreshTabs() }
            } catch (_: Exception) { /* página ainda carregando: tenta no próximo ciclo */ }
        }
    }
    // Nome do agente no cabeçalho da página do Muse (Mirajane, Freya…):
    // o título da página é genérico, então lê os textos curtos visíveis no
    // topo/centro, perto do avatar. Só leitura do DOM, nada sai do aparelho.
    private fun probeAssistantName(tab: TabState?) {
        if (tab == null || !Store.isMuseUrl(tab.url)) return
        val wv = webViews[tab.id] ?: return
        wv.evaluateJavascript(ASSISTANT_NAME_JS) { raw ->
            try {
                val arr = JSONArray(raw?.let { org.json.JSONTokener(it).nextValue() as? String } ?: "[]")
                val candidates = (0 until arr.length()).map { arr.optString(it) }
                val name = Store.chooseAssistantName(candidates, tab.url)
                if (name != null && name != tab.assistantName) {
                    tab.assistantName = name; tab.title = name
                    save(); refreshTabs()
                }
            } catch (_: Exception) { /* página ainda carregando: próximo ciclo */ }
        }
    }
    private fun loadIconBitmap(url: String) {
        if (iconBitmaps.containsKey(url) || !url.startsWith("https://")) return
        thread {
            try {
                val bmp = URL(url).openStream().use { BitmapFactory.decodeStream(it) }
                if (bmp != null) runOnUiThread { iconBitmaps[url] = bmp; refreshTabs() }
            } catch (_: Exception) { /* sem ícone: aba fica só com o nome do perfil */ }
        }
    }
    /** Página inicial Orion: busca, grade de atalhos, favoritos e recentes.
     *  Layout próprio da família Orion (roxo/laranja), botões Personalizar/Adicionar
     *  chamam diálogos nativos via orion://. Aba privada: sem favoritos/recentes. */
    private fun homeHtml(tab: TabState): String {
        val profileId = tab.profileId
        fun esc(t: String) = t.replace("&", "&amp;").replace("<", "&lt;").replace("\"", "&quot;")
        val light = store.settings.theme == "light" && !tab.isPrivate
        val bgCss = when { tab.isPrivate -> "#120A24"; light -> "#F3EFFF"; else -> "#17102B" }
        val fgCss = if (light) "#241547" else "#FFFFFF"
        val cardCss = if (light) "#FFFFFF" else "#241547"
        val mutedCss = if (light) "#5B4A8A" else "#C4B5FD"
        val searchAction = when (store.settings.searchEngine) {
            "google" -> "https://www.google.com/search"
            "bing" -> "https://www.bing.com/search"
            else -> "https://duckduckgo.com/"
        }
        val name = esc(store.profiles.firstOrNull { it.id == profileId }?.name ?: "Orion")
        val tileColors = listOf("#7C3AED", "#FF8A00", "#0891B2", "#DB2777", "#16A34A", "#2563EB")
        fun tiles(list: List<Link>) = list.joinToString("") { link ->
            if (link.url == Store.MUSIC_URL) {
                // Orion Music: identidade própria (nota em órbita, roxo/laranja)
                "<a class=tile href=\"" + esc(link.url) + "\"><span class=avatar music>" +
                "<svg width='30' height='30' viewBox='0 0 48 48'><ellipse cx='24' cy='24' rx='20' ry='9' " +
                "fill='none' stroke='#22D3EE' stroke-width='2.5' transform='rotate(-18 24 24)'/>" +
                "<path d='M30 8v20' stroke='#FF8A00' stroke-width='4' stroke-linecap='round'/>" +
                "<path d='M30 8c4 1 7 3 8 7-3-2-5-3-8-3z' fill='#FF8A00'/>" +
                "<ellipse cx='24' cy='31' rx='6' ry='4.6' fill='#fff' transform='rotate(-18 24 31)'/></svg>" +
                "</span><span class=tlabel>" + esc(link.title) + "</span></a>"
            } else {
                val initial = esc(link.title.trim().take(1).uppercase().ifBlank { "O" })
                val color = tileColors[(link.title.hashCode() and Int.MAX_VALUE) % tileColors.size]
                "<a class=tile href=\"" + esc(link.url) + "\"><span class=avatar style=\"background:" +
                    color + "\">" + initial + "</span><span class=tlabel>" + esc(link.title) + "</span></a>"
            }
        }
        fun rows(list: List<Link>) = if (list.isEmpty()) "<p class=muted>Nada aqui ainda.</p>"
            else list.joinToString("") {
                "<a class=row href=\"" + esc(it.url) + "\">" + esc(it.title) + "</a>" }
        val shortcuts = store.shortcuts[profileId].orEmpty()
        val grid = if (tab.isPrivate) "" else
            (if (store.settings.showShortcuts)
                "<div class=grid>" + tiles(shortcuts) +
                "<a class=tile href=\"orion://adicionar-atalho\"><span class=avatar add>+</span>" +
                "<span class=tlabel>Adicionar</span></a></div>" else "") +
            "<div class=actions><a class=chip href=\"orion://personalizar\">Personalizar</a>" +
            "<a class=chip href=\"orion://adicionar-atalho\">Adicionar atalho</a></div>"
        val favs = if (!tab.isPrivate && store.settings.showFavorites)
            "<h3>Favoritos</h3>" + rows(store.favorites[profileId].orEmpty().take(8)) else ""
        val recs = if (!tab.isPrivate && store.settings.showRecents)
            "<h3>Recentes</h3>" + rows(store.history[profileId].orEmpty().take(8)) else ""
        val heading = if (tab.isPrivate) "Aba privada" else "Orion Navegador"
        val sub = if (tab.isPrivate)
            "Esta aba tem sessão própria e some ao fechar: nada entra no histórico, " +
            "nos favoritos ou nas abas recentes."
            else "Perfil: $name"
        return """<html><head><meta name=viewport content="width=device-width,initial-scale=1">
        <style>
        body{background:$bgCss;color:$fgCss;font-family:sans-serif;margin:0;padding:20px 16px 32px}
        h1{color:#FF8A00;font-size:26px;margin:8px 0 2px}
        h3{font-size:16px;margin:22px 0 8px}
        .muted{color:$mutedCss;font-size:14px;margin:2px 0 14px}
        form{display:flex;background:$cardCss;border-radius:999px;padding:4px;margin:14px 0 18px}
        input{flex:1;border:0;background:transparent;color:$fgCss;font-size:16px;padding:10px 14px;outline:none;min-width:0}
        button{border:0;border-radius:999px;background:#7C3AED;color:#fff;font-size:15px;padding:10px 18px}
        .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px 8px}
        .tile{display:flex;flex-direction:column;align-items:center;gap:6px;text-decoration:none;color:$fgCss}
        .avatar{width:52px;height:52px;border-radius:16px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:22px;font-weight:bold}
        .avatar.add{background:$cardCss;color:#FF8A00;border:2px dashed #7C3AED}
        .avatar.music{background:linear-gradient(135deg,#3B1470,#7C3AED)}
        .tlabel{font-size:12px;max-width:76px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .actions{display:flex;gap:10px;margin-top:18px}
        .chip{background:$cardCss;color:$fgCss;border-radius:999px;padding:10px 16px;text-decoration:none;font-size:14px}
        .row{display:block;color:$fgCss;background:$cardCss;padding:13px 14px;margin:8px 0;border-radius:14px;text-decoration:none;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        </style></head><body>
        <h1>$heading</h1><p class=muted>$sub</p>
        <form action="$searchAction" method="get">
          <input name="q" type="search" placeholder="Buscar na web" autocomplete="off">
          <button type="submit">Buscar</button>
        </form>
        $grid$favs$recs
        </body></html>"""
    }
    private fun reloadHomeIfVisible() {
        val tab = activeTab() ?: return
        if (tab.url == Store.HOME)
            currentWeb()?.loadDataWithBaseURL(null, homeHtml(tab), "text/html", "UTF-8", null)
    }
    private fun addShortcutDialog(profileId: String) {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(8), dp(20), 0) }
        val nameInput = EditText(this).apply { hint = "Nome (ex.: Muse)"; setSingleLine() }
        val urlInput = EditText(this).apply { hint = "Endereço (ex.: muse.ai)"; setSingleLine() }
        layout.addView(nameInput); layout.addView(urlInput)
        AlertDialog.Builder(this).setTitle("Adicionar atalho").setView(layout)
            .setPositiveButton("Adicionar") { _, _ ->
                if (store.addShortcut(profileId, nameInput.text.toString(), urlInput.text.toString())) {
                    save(); reloadHomeIfVisible(); toast("Atalho adicionado.")
                } else toast("Endereço inválido.")
            }.setNegativeButton("Cancelar", null).show()
    }
    private fun customizeHomeDialog(profileId: String) {
        val st = store.settings
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(8), dp(16), dp(8)) }
        fun toggle(label: String, get: () -> Boolean, set: (Boolean) -> Unit): Button {
            lateinit var b: Button
            b = btn("") { set(!get()); b.text = "$label: ${if (get()) "ligado" else "desligado"}"
                save(); reloadHomeIfVisible() }
            b.text = "$label: ${if (get()) "ligado" else "desligado"}"
            b.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            return b
        }
        layout.addView(toggle("Grade de atalhos", { st.showShortcuts }, { st.showShortcuts = it }))
        layout.addView(toggle("Favoritos", { st.showFavorites }, { st.showFavorites = it }))
        layout.addView(toggle("Recentes", { st.showRecents }, { st.showRecents = it }))
        layout.addView(TextView(this).apply {
            text = "Remover atalho:"; setTextColor(fgColor); textSize = 15f
            setPadding(0, dp(14), 0, dp(4)) })
        val list = store.shortcuts[profileId].orEmpty()
        if (list.isEmpty()) layout.addView(TextView(this).apply {
            text = "Nenhum atalho."; setTextColor(muted); textSize = 14f })
        for (link in list) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
            row.addView(TextView(this).apply {
                text = link.title; setTextColor(fgColor); textSize = 15f; setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(0, dp(48), 1f)
                gravity = Gravity.CENTER_VERTICAL })
            row.addView(iconBtn(R.drawable.ic_plus, "Remover atalho ${link.title}") {
                store.removeShortcut(profileId, link.url); save(); reloadHomeIfVisible()
                toast("Atalho removido.") }.apply { rotation = 45f })
            layout.addView(row)
        }
        AlertDialog.Builder(this).setTitle("Personalizar página inicial")
            .setView(ScrollView(this).apply { addView(layout) })
            .setPositiveButton("Fechar", null).show()
    }
    private fun refreshAll() {
        if (store.tabs.isEmpty()) { // nunca fica sem aba (nem fecha o app)
            val p = store.profiles.firstOrNull { it.id == store.activeProfileId }
                ?: store.profiles.firstOrNull() ?: store.createProfile("Principal", colors[0])
            store.activeProfileId = p.id; store.newTab(p.id)
        }
        activeTab()?.let { store.activeProfileId = it.profileId }
        refreshTabs(); showActiveTab(); updateChrome(); save()
    }
    /** Abas no topo: chip com favicon/avatar, título curto, ponto da cor do
     *  perfil e × DENTRO do chip (48dp, botão próprio que consome o toque). */
    private fun refreshTabs() {
        if (!::tabBar.isInitialized) return
        tabBar.removeAllViews()
        val emitted = mutableSetOf<String>()
        for (t in store.tabs) { // abas de todos os perfis, lado a lado
            val profile = store.profiles.firstOrNull { it.id == t.profileId }
            val g = store.group(t.groupId)
            if (g != null && emitted.add(g.id)) {
                val count = store.tabs.count { it.groupId == g.id }
                val head = TextView(this).apply {
                    text = (if (g.collapsed) "▸ " else "▾ ") + g.name + " (" + count + ")"
                    textSize = 13f; setTextColor(Color.WHITE); setSingleLine()
                    ellipsize = TextUtils.TruncateAt.END; includeFontPadding = false
                    gravity = Gravity.CENTER_VERTICAL
                    background = rounded(g.color, 12)
                    setPadding(dp(12), 0, dp(12), 0)
                    maxWidth = dp(180)
                    layoutParams = LinearLayout.LayoutParams(-2, dp(48)).apply {
                        setMargins(dp(3), 0, dp(3), 0) }
                    isClickable = true
                    setOnClickListener { store.setGroupCollapsed(g.id); refreshAll() }
                    setOnLongClickListener { groupOptions(g); true }
                }
                tabBar.addView(head)
            }
            if (g != null && g.collapsed && t.id != store.activeTabId) continue
            val active = t.id == store.activeTabId
            val chip = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                background = rounded(
                    when { t.isPrivate -> Color.parseColor("#2A1650"); active -> panel
                           else -> Color.TRANSPARENT }, 12,
                    when { t.isPrivate -> Color.parseColor("#FF8A00")
                           active && profile != null -> profile.color
                           else -> null })
                layoutParams = LinearLayout.LayoutParams(dp(176), dp(48)).apply {
                    setMargins(dp(3), 0, dp(3), 0) }
                isClickable = true
                setOnClickListener { store.activeTabId = t.id; refreshAll() }
                setOnLongClickListener { tabOptions(t); true }
            }
            val iconView = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(20), dp(20)).apply {
                    setMargins(dp(10), 0, dp(6), 0) }
                scaleType = ImageView.ScaleType.CENTER_CROP
            }
            val iconUrl = store.tabIcon(t)
            val bmp = (iconUrl?.let { iconBitmaps[it] }) ?: iconBitmaps["fav:" + t.id]
            if (bmp != null) iconView.setImageBitmap(bmp)
            else {
                iconView.setImageResource(
                    if (t.isPrivate) R.drawable.ic_private else R.mipmap.ic_launcher)
                if (t.isPrivate) iconView.setColorFilter(Color.parseColor("#FF8A00"))
                if (iconUrl != null && !t.isPrivate) loadIconBitmap(iconUrl)
            }
            chip.addView(iconView)
            chip.addView(TextView(this).apply {
                text = Store.tabDisplayTitle(t)
                textSize = 13f; setTextColor(fgColor); setSingleLine()
                ellipsize = TextUtils.TruncateAt.END; includeFontPadding = false
                gravity = Gravity.CENTER_VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, -1, 1f)
            })
            if (profile != null && !t.isPrivate) chip.addView(View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL; setColor(profile.color) }
                layoutParams = LinearLayout.LayoutParams(dp(8), dp(8)).apply {
                    setMargins(dp(2), 0, dp(2), 0) }
                contentDescription = "Perfil ${profile.name}"
            })
            // × dentro da aba: alvo próprio de 48dp, fecha só esta aba
            chip.addView(TextView(this).apply {
                text = "×"; textSize = 20f; setTextColor(muted)
                gravity = Gravity.CENTER; includeFontPadding = false
                background = rippleBg(); isClickable = true
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                contentDescription = "Fechar aba ${t.title.ifBlank { "Nova aba" }}"
                setOnClickListener { closeTabUi(t) }
            })
            tabBar.addView(chip)
            if (active) tabScroll.post {
                tabScroll.smoothScrollTo(maxOf(0, chip.left - dp(24)), 0) }
        }
        tabBar.addView(iconBtn(R.drawable.ic_plus, "Nova aba") {
            store.newTab(activeProfile().id); refreshAll() })
        updateChrome()
    }
    private fun createGroupDialog(tab: TabState?) {
        val input = EditText(this).apply { hint = "Nome do grupo (ex.: Estudo)" }
        val colorNames = arrayOf("Roxo", "Laranja", "Ciano", "Rosa", "Verde", "Azul", "Vermelho")
        var chosen = 1
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        layout.addView(input)
        val colorBtn = btn("Cor: " + colorNames[chosen]) {}
        colorBtn.setOnClickListener {
            AlertDialog.Builder(this).setTitle("Cor do grupo").setItems(colorNames) { _, i ->
                chosen = i; colorBtn.text = "Cor: " + colorNames[i]
            }.show()
        }
        layout.addView(colorBtn)
        AlertDialog.Builder(this).setTitle("Novo grupo de abas").setView(layout)
            .setPositiveButton("Criar") { _, _ ->
                store.createGroup(tab?.profileId ?: activeProfile().id, input.text.toString(),
                    colors[chosen % colors.size], tab?.id)
                refreshAll()
            }.setNegativeButton("Cancelar", null).show()
    }
    private fun groupOptions(g: TabGroup) {
        val count = store.tabsOf(g.profileId).count { it.groupId == g.id }
        val items = arrayOf(
            if (g.collapsed) "Expandir grupo" else "Recolher grupo",
            "Renomear grupo", "Trocar cor", "Nova aba neste grupo",
            "Desagrupar (manter abas)", "Fechar grupo ($count abas)")
        AlertDialog.Builder(this).setTitle(g.name).setItems(items) { _, i ->
            when (i) {
                0 -> { store.setGroupCollapsed(g.id); refreshAll() }
                1 -> { val input = EditText(this).apply { setText(g.name) }
                    AlertDialog.Builder(this).setTitle("Renomear grupo").setView(input)
                        .setPositiveButton("Salvar") { _, _ ->
                            store.renameGroup(g.id, input.text.toString()); refreshAll() }
                        .setNegativeButton("Cancelar", null).show() }
                2 -> { val names = arrayOf("Roxo", "Laranja", "Ciano", "Rosa", "Verde", "Azul", "Vermelho")
                    AlertDialog.Builder(this).setTitle("Cor do grupo").setItems(names) { _, c ->
                        store.renameGroup(g.id, g.name, colors[c % colors.size]); refreshAll() }.show() }
                3 -> { val t = store.newTab(g.profileId); store.assignTabToGroup(t.id, g.id)
                    store.activeTabId = t.id; refreshAll() }
                4 -> { store.ungroup(g.id); refreshAll() }
                5 -> AlertDialog.Builder(this).setTitle("Fechar grupo ${g.name}?")
                    .setMessage("Fecha as $count abas do grupo. Não tem volta.")
                    .setPositiveButton("Fechar grupo") { _, _ ->
                        store.closeGroup(g.id).forEach { destroyTabWebView(it) }
                        refreshAll() // refreshAll garante uma aba restante
                    }.setNegativeButton("Cancelar", null).show()
            }
        }.show()
    }
    /** × da aba: fecha só a aba; se for a última, abre nova guia no mesmo
     *  perfil. Fechar aba nunca fecha o aplicativo (erro da 0.3.11). */
    private fun closeTabUi(t: TabState) {
        destroyTabWebView(t)
        store.closeTabEnsuringTab(t.id)
        refreshAll()
    }
    /** Fechar perfil é ação separada do × da aba, com confirmação, e nunca
     *  fecha o app: sem abas restantes, abre nova guia em outro perfil. */
    private fun closeProfileUi(p: Profile) {
        val count = store.tabsOf(p.id).size
        if (count == 0) { toast("O perfil ${p.name} já está fechado."); return }
        AlertDialog.Builder(this).setTitle("Fechar o perfil ${p.name}?")
            .setMessage("Fecha $count aba(s) deste perfil. Login, favoritos e dados " +
                "ficam guardados; tocar no perfil reabre. O Orion continua aberto.")
            .setPositiveButton("Fechar perfil") { _, _ ->
                val (removed, _) = store.closeProfileTabsEnsuringTab(p.id)
                removed.forEach { destroyTabWebView(it) }
                refreshAll()
            }.setNegativeButton("Cancelar", null).show()
    }
    private fun showActiveTab() {
        val tab = activeTab() ?: return
        store.activeTabId = tab.id
        val wv = webViews.getOrPut(tab.id) { makeWebView(tab) }
        container.removeAllViews()
        (wv.parent as? ViewGroup)?.removeView(wv)
        container.addView(wv, FrameLayout.LayoutParams(-1, -1))
        try { wv.onResume() } catch (_: Throwable) {}
        address.setText(if (tab.url == Store.HOME) "" else tab.url)
    }
    private fun navigate(input: String) {
        val tab = activeTab() ?: return
        val url = Store.normalizeUrl(input, store.settings.searchEngine)
        // Muse de novo no MESMO perfil herdaria o login da outra aba (relato
        // do Daniel): oferece perfil novo, que é o isolamento de verdade.
        if (Store.isMuseUrl(url) && !tab.isPrivate &&
            store.tabs.any { it.id != tab.id && it.profileId == tab.profileId &&
                Store.isMuseUrl(it.url) }) {
            AlertDialog.Builder(this).setTitle("Outra conta Muse?")
                .setMessage("Já há uma aba Muse neste perfil (" +
                    (store.profiles.firstOrNull { it.id == tab.profileId }?.name ?: "") +
                    "); abrir aqui usa o mesmo login. Para outra conta (outra IA), " +
                    "abra em um perfil novo, isolado.")
                .setPositiveButton("Perfil novo") { _, _ -> newClaudeProfileTab(url) }
                .setNeutralButton("Mesmo login") { _, _ -> navigateNow(tab, url) }
                .setNegativeButton("Cancelar", null).show()
            return
        }
        navigateNow(tab, url)
    }
    private fun newClaudeProfileTab(url: String = "https://muse.ai") {
        val p = store.createProfile("Muse ${store.profiles.size + 1}",
            colors[store.profiles.size % colors.size])
        val t = store.newTab(p.id, url); store.activeProfileId = p.id; store.activeTabId = t.id
        refreshAll()
        if (!multiProfile) showFallbackWarning()
    }
    private fun navigateNow(tab: TabState, url: String) {
        tab.url = url
        val wv = currentWeb() ?: return
        if (url == Store.HOME) wv.loadDataWithBaseURL(null, homeHtml(tab), "text/html", "UTF-8", null)
        else wv.loadUrl(Store.prepareUrl(url, store.settings),
            Store.privacyHeaders(store.settings))
        save()
    }
    private fun openInNewTab(url: String) { val t = store.newTab(activeProfile().id, url); store.activeTabId = t.id; refreshAll() }
    private fun favoriteCurrent() {
        val tab = activeTab() ?: return
        if (tab.isPrivate) return toast("Aba privada não entra nos favoritos.")
        if (tab.url == Store.HOME) return toast("Abra um site para favoritar.")
        store.addFavorite(tab.profileId, tab.title, tab.url); save(); toast("Favoritado neste perfil.")
    }
    private fun profileNameField(initial: String, hintText: String, excludeId: String?,
                                 blankDesired: String): Pair<LinearLayout, EditText> {
        val input = EditText(this).apply { hint = hintText; setText(initial) }
        val note = TextView(this).apply {
            setTextColor(Color.parseColor("#FFB37A")); textSize = 14f; visibility = View.GONE
        }
        fun updateNote() {
            val desired = input.text.toString().trim().replace(Regex("\\s+"), " ")
                .take(40).trim().ifBlank { blankDesired }
            val suggested = store.uniqueProfileName(desired, excludeId)
            note.text = if (suggested != desired)
                "Já existe um perfil chamado “$desired”. Ao salvar, este será “$suggested”." else ""
            note.visibility = if (suggested != desired) View.VISIBLE else View.GONE
        }
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { updateNote() }
        })
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(8), dp(20), 0)
            addView(input); addView(note)
        }
        updateNote()
        return layout to input
    }
    private fun createProfileDialog() {
        val (view, input) = profileNameField("", "Nome do perfil (ex.: Muse 2)", null,
            "Perfil ${store.profiles.size + 1}")
        AlertDialog.Builder(this).setTitle("Novo perfil (sem limite)").setView(view)
            .setPositiveButton("Criar") { _, _ ->
                val p = store.createProfile(input.text.toString(), colors[store.profiles.size % colors.size])
                store.activeProfileId = p.id; store.newTab(p.id); refreshAll()
                if (!multiProfile) showFallbackWarning()
            }.setNegativeButton("Cancelar", null).show()
    }
    private fun profileOptions(p: Profile) {
        val items = arrayOf("Renomear",
            if (store.tabsOf(p.id).isEmpty()) "Reabrir perfil" else "Fechar perfil (manter login e dados)",
            "Limpar histórico deste perfil", "Excluir perfil e dados")
        AlertDialog.Builder(this).setTitle(p.name).setItems(items) { _, i ->
            when (i) {
                0 -> { val (view, input) = profileNameField(p.name, "Nome do perfil", p.id, p.name)
                    AlertDialog.Builder(this).setTitle("Renomear perfil").setView(view)
                        .setPositiveButton("Salvar") { _, _ ->
                            store.renameProfile(p.id, input.text.toString()); refreshAll() }
                        .setNegativeButton("Cancelar", null).show() }
                1 -> if (store.tabsOf(p.id).isEmpty()) {
                        store.activeProfileId = p.id; store.newTab(p.id); refreshAll()
                    } else closeProfileUi(p)
                2 -> { store.clearHistory(p.id); save(); toast("Histórico de ${p.name} limpo.") }
                3 -> AlertDialog.Builder(this).setTitle("Excluir ${p.name}?")
                    .setMessage("Apaga o perfil, suas abas, favoritos, histórico e os dados de login dele.")
                    .setPositiveButton("Excluir") { _, _ ->
                        store.tabsOf(p.id).forEach { destroyTabWebView(it) }
                        if (multiProfile) try { ProfileStore.getInstance().deleteProfile("perfil-" + p.id) } catch (_: Throwable) {}
                        store.deleteProfile(p.id)
                        if (store.profiles.isEmpty()) { val np = store.createProfile("Principal", colors[0]); store.activeProfileId = np.id }
                        if (store.tabsOf(store.activeProfileId).isEmpty()) store.newTab(store.activeProfileId)
                        refreshAll()
                    }.setNegativeButton("Cancelar", null).show()
            }
        }.show()
    }
    private fun tabOptions(t: TabState) {
        if (t.isPrivate) {
            AlertDialog.Builder(this).setTitle("Aba privada")
                .setItems(arrayOf("Fechar aba privada", "Duplicar aba privada")) { _, i ->
                    when (i) {
                        0 -> closeTabUi(t)
                        1 -> { store.newTab(t.profileId, t.url, isPrivate = true); refreshAll() }
                    }
                }.show()
            return
        }
        val groups = store.groupsOf(t.profileId)
        val profile = store.profiles.firstOrNull { it.id == t.profileId }
        val items = mutableListOf("Fechar aba", "Duplicar aba", "Novo grupo com esta aba",
            "Trocar perfil desta aba (atual: ${profile?.name ?: "?"})",
            "Abrir nova aba em outro perfil")
        groups.forEach { items.add((if (t.groupId == it.id) "✓ " else "") + "Grupo: " + it.name) }
        if (t.groupId != null) items.add("Tirar do grupo")
        AlertDialog.Builder(this).setTitle(
            if (t.isPrivate) "Aba privada" else t.title.ifBlank { "Aba" })
            .setItems(items.toTypedArray()) { _, i ->
                when {
                    i == 0 -> closeTabUi(t)
                    i == 1 -> { val copy = store.newTab(t.profileId, t.url)
                        if (t.groupId != null) store.assignTabToGroup(copy.id, t.groupId)
                        refreshAll() }
                    i == 2 -> createGroupDialog(t)
                    i == 3 -> chooseProfile("Trocar perfil desta aba") { target ->
                        if (target.id != t.profileId) {
                            destroyTabWebView(t) // sessão antiga fecha
                            store.setTabProfile(t.id, target.id)
                            refreshAll() // recarrega na sessão do novo perfil
                        }
                    }
                    i == 4 -> chooseProfile("Nova aba em qual perfil?") { target ->
                        val nt = store.newTab(target.id, t.url); store.activeTabId = nt.id; refreshAll()
                    }
                    i in 5 until 5 + groups.size -> {
                        store.assignTabToGroup(t.id, groups[i - 5].id); refreshAll() }
                    else -> { store.assignTabToGroup(t.id, null); refreshAll() }
                }
            }.show()
    }
    private fun chooseProfile(title: String, onPick: (Profile) -> Unit) {
        AlertDialog.Builder(this).setTitle(title)
            .setItems(store.profiles.map { it.name }.toTypedArray()) { _, i -> onPick(store.profiles[i]) }
            .setNegativeButton("Cancelar", null).show()
    }
    /** Linha de menu/painel Orion: ícone próprio + rótulo, 52dp de toque. */
    private fun menuRow(iconRes: Int, label: String, onClick: () -> Unit): LinearLayout =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), 0, dp(16), 0)
            layoutParams = LinearLayout.LayoutParams(-1, dp(52))
            isClickable = true; background = rippleBg()
            addView(ImageView(this@MainActivity).apply {
                setImageResource(iconRes); setColorFilter(fgColor)
                layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply {
                    setMargins(0, 0, dp(16), 0) }
            })
            addView(TextView(this@MainActivity).apply {
                text = label; textSize = 16f; setTextColor(fgColor); setSingleLine()
                ellipsize = TextUtils.TruncateAt.END; includeFontPadding = false
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
            })
            setOnClickListener { onClick() }
        }
    private fun sectionTitle(label: String) = TextView(this).apply {
        text = label; textSize = 13f; setTextColor(muted)
        setPadding(dp(16), dp(14), dp(16), dp(4)); includeFontPadding = false
    }
    /** Painéis (barra inferior): perfis ilimitados + serviços Orion. */
    private fun showPanels() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        layout.addView(sectionTitle("PERFIS — toque para trocar, × fecha sem excluir"))
        lateinit var dialog: AlertDialog
        for (profile in store.profiles) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), 0, dp(4), 0)
                layoutParams = LinearLayout.LayoutParams(-1, dp(56))
            }
            row.addView(View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL; setColor(profile.color) }
                layoutParams = LinearLayout.LayoutParams(dp(14), dp(14)).apply {
                    setMargins(0, 0, dp(14), 0) }
            })
            val count = store.tabsOf(profile.id).size
            row.addView(TextView(this).apply {
                text = profile.name + (if (profile.id == store.activeProfileId) "  •  atual" else "") +
                    "\n" + if (count == 0) "fechado — toque para reabrir" else "$count aba(s) aberta(s)"
                textSize = 15f; setTextColor(fgColor); includeFontPadding = false
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                isClickable = true; background = rippleBg()
                setOnClickListener {
                    store.activeProfileId = profile.id
                    if (store.tabsOf(profile.id).isEmpty()) store.newTab(profile.id)
                    else if (store.tab(store.activeTabId)?.profileId != profile.id)
                        store.activeTabId = store.tabsOf(profile.id).first().id
                    refreshAll(); dialog.dismiss()
                }
                setOnLongClickListener { dialog.dismiss(); profileOptions(profile); true }
            })
            if (count > 0) row.addView(TextView(this).apply {
                text = "×"; textSize = 20f; setTextColor(muted); gravity = Gravity.CENTER
                includeFontPadding = false; isClickable = true; background = rippleBg()
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                contentDescription = "Fechar perfil ${profile.name}"
                setOnClickListener { dialog.dismiss(); closeProfileUi(profile) }
            })
            layout.addView(row)
        }
        layout.addView(menuRow(R.drawable.ic_plus, "Novo perfil (sem limite)") {
            dialog.dismiss(); createProfileDialog() })
        layout.addView(sectionTitle("SERVIÇOS ORION"))
        layout.addView(menuRow(R.drawable.ic_panels, "Serviços Orion") {
            dialog.dismiss(); showServices() })
        dialog = AlertDialog.Builder(this).setTitle("Painéis Orion")
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    /** Contador de abas: lista de abas abertas com × próprio. */
    private fun showTabOverview() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        lateinit var dialog: AlertDialog
        for (t in store.tabs) {
            val profile = store.profiles.firstOrNull { it.id == t.profileId }
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), 0, dp(4), 0)
                layoutParams = LinearLayout.LayoutParams(-1, dp(56))
                if (t.id == store.activeTabId) setBackgroundColor(panel)
            }
            row.addView(View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(if (t.isPrivate) Color.parseColor("#FF8A00")
                             else profile?.color ?: muted) }
                layoutParams = LinearLayout.LayoutParams(dp(12), dp(12)).apply {
                    setMargins(0, 0, dp(14), 0) }
            })
            row.addView(TextView(this).apply {
                text = Store.tabDisplayTitle(t) + "\n" +
                    (if (t.isPrivate) "Aba privada" else profile?.name ?: "")
                textSize = 15f; setTextColor(fgColor); includeFontPadding = false
                maxLines = 2; ellipsize = TextUtils.TruncateAt.END
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                isClickable = true; background = rippleBg()
                setOnClickListener { store.activeTabId = t.id; refreshAll(); dialog.dismiss() }
                setOnLongClickListener { dialog.dismiss(); tabOptions(t); true }
            })
            row.addView(TextView(this).apply {
                text = "×"; textSize = 20f; setTextColor(muted); gravity = Gravity.CENTER
                includeFontPadding = false; isClickable = true; background = rippleBg()
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                contentDescription = "Fechar aba ${t.title.ifBlank { "Nova aba" }}"
                setOnClickListener { closeTabUi(t); dialog.dismiss(); showTabOverview() }
            })
            layout.addView(row)
        }
        layout.addView(menuRow(R.drawable.ic_plus, "Nova aba") {
            store.newTab(activeProfile().id); refreshAll(); dialog.dismiss() })
        dialog = AlertDialog.Builder(this).setTitle("Abas abertas (${store.tabs.size})")
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    /** Escudo por site: contador de bloqueios da página, ligar/desligar
     *  neste site, apagar dados deste site e limpar tudo num toque. */
    private fun showShield() {
        val tab = activeTab(); val st = store.settings
        val host = Store.hostOf(tab?.url)
        val blocked = tab?.let { blockedCounts[it.id] } ?: 0
        val off = store.isShieldOffFor(host)
        val msg = buildString {
            append(if (tab?.isPrivate == true)
                "Aba privada: sessão efêmera, some ao fechar e não entra no histórico.\n\n"
                else "Perfil: ${activeProfile().name} — login e dados isolados dos outros perfis.\n\n")
            if (host != null) {
                append("Site: $host\n")
                append("Escudo neste site: ${if (off) "desligado (exceção sua)" else "ligado"}\n")
                append("Anúncios/rastreadores bloqueados nesta página: $blocked\n")
                append("Conexão: ${if (tab?.url?.startsWith("https://") == true) "HTTPS" else "HTTP"}" +
                    (if (st.upgradeHttps) " (forçar HTTPS ligado)" else "") + "\n")
            }
            append("Bloquear anúncios e rastreadores: ${if (st.blockTrackers) "ligado" else "desligado"}\n")
            append("Cookies de terceiros: ${if (st.blockThirdPartyCookies) "bloqueados" else "permitidos"}\n")
            append("Parâmetros de rastreamento nos links: ${if (st.stripTrackingParams) "removidos" else "mantidos"}\n")
            append("Sinal de privacidade (GPC): ${if (st.globalPrivacyControl) "enviado" else "desligado"}\n")
            append("Anti-fingerprinting: ${if (st.antiFingerprint) "ligado" else "desligado"}\n")
            append("Pop-up de cookies: ${if (st.hideCookiePopups) "escondido" else "visível"}\n")
            append("Permissões dos sites: ${if (st.permissionsAsk) "perguntar" else "negar"}")
        }
        val builder = AlertDialog.Builder(this).setTitle("Escudo Orion — privacidade")
            .setMessage(msg)
        if (host != null) builder.setPositiveButton(
            if (off) "Ligar escudo neste site" else "Desligar escudo neste site") { _, _ ->
            store.setShieldOffFor(host, !off); save()
            toast(if (!off) "Escudo desligado em $host. Recarregando…"
                  else "Escudo ligado em $host. Recarregando…")
            currentWeb()?.reload()
        }
        builder.setNeutralButton("Apagar dados deste site") { _, _ -> shredSite(host) }
            .setNegativeButton("Fechar", null).show()
    }
    /** Apaga cookies/armazenamento/histórico de UM site, sem sair dos
     *  outros logins (conceito "shred" — desenho e nome Orion). */
    private fun shredSite(host: String?) {
        val tab = activeTab()
        if (host == null || tab == null) return toast("Abra um site primeiro.")
        AlertDialog.Builder(this).setTitle("Apagar dados de $host?")
            .setMessage("Apaga cookies, armazenamento e histórico deste site " +
                "neste perfil. Você pode sair do login dele; os outros sites ficam.")
            .setPositiveButton("Apagar") { _, _ ->
                val cm = CookieManager.getInstance()
                for (scheme in listOf("https", "http")) {
                    val origin = "$scheme://$host"
                    try { WebStorage.getInstance().deleteOrigin(origin) } catch (_: Throwable) {}
                    cm.getCookie(origin)?.split(';')?.forEach { pair ->
                        val name = pair.substringBefore('=').trim()
                        if (name.isNotEmpty()) {
                            cm.setCookie(origin, "$name=; Max-Age=0; Path=/")
                            cm.setCookie(origin, "$name=; Max-Age=0; Path=/; Domain=.$host")
                        }
                    }
                }
                cm.flush()
                store.removeHistoryHost(tab.profileId, host); save()
                currentWeb()?.clearCache(false)
                toast("Dados de $host apagados neste perfil.")
                currentWeb()?.reload()
            }.setNegativeButton("Cancelar", null).show()
    }
    /** Limpar tudo num toque: fecha abas e apaga histórico, cookies, cache
     *  e armazenamento. Perfis/favoritos/atalhos/notas ficam. */
    private fun clearEverything() {
        AlertDialog.Builder(this).setTitle("Limpar tudo agora?")
            .setMessage("Fecha todas as abas e apaga histórico, cookies, cache e " +
                "armazenamento de todos os perfis (sai dos logins). Perfis, " +
                "favoritos, atalhos e notas ficam.")
            .setPositiveButton("Limpar tudo") { _, _ ->
                store.clearAllBrowsingData().forEach { destroyTabWebView(it) }
                webViews.values.forEach { it.clearCache(true); it.clearHistory() }
                try { WebStorage.getInstance().deleteAllData() } catch (_: Throwable) {}
                CookieManager.getInstance().removeAllCookies { }
                CookieManager.getInstance().flush()
                blockedCounts.clear(); save(); refreshAll()
                toast("Tudo limpo. Nova guia aberta.")
            }.setNegativeButton("Cancelar", null).show()
    }
    private fun newPrivateTab() {
        if (!multiProfile) {
            AlertDialog.Builder(this).setTitle("Aba privada indisponível")
                .setMessage("Neste aparelho o WebView não isola sessões, então uma aba " +
                    "privada de verdade não é possível — o Orion não finge. Atualize o " +
                    "Android System WebView na Play Store e tente de novo.")
                .setPositiveButton("Entendi", null).show()
            return
        }
        store.newTab(activeProfile().id, Store.HOME, isPrivate = true)
        refreshAll()
    }
    private fun showRecentTabs() {
        if (store.closedTabs.isEmpty()) return toast("Nenhuma aba fechada recentemente.")
        AlertDialog.Builder(this).setTitle("Abas recentes")
            .setItems(store.closedTabs.map { c ->
                val p = store.profiles.firstOrNull { it.id == c.profileId }
                c.title + (if (p != null) "  •  " + p.name else "")
            }.toTypedArray()) { _, i ->
                val c = store.closedTabs[i]
                val t = store.newTab(c.profileId, c.url); store.activeTabId = t.id
                store.closedTabs.removeAt(i); refreshAll()
            }.setNegativeButton("Fechar", null).show()
    }
    private fun showTabStacks() {
        val groups = store.groups
        val items = mutableListOf("Novo grupo de abas (pilha)")
        groups.forEach { g ->
            val count = store.tabs.count { it.groupId == g.id }
            val p = store.profiles.firstOrNull { it.id == g.profileId }
            items.add((if (g.collapsed) "▸ " else "▾ ") + g.name + " (" + count + ")" +
                (if (p != null) "  •  " + p.name else ""))
        }
        AlertDialog.Builder(this).setTitle("Pilha de abas")
            .setItems(items.toTypedArray()) { _, i ->
                if (i == 0) createGroupDialog(null) else groupOptions(groups[i - 1])
            }.setNegativeButton("Fechar", null).show()
    }
    private fun showReadingList() {
        val profile = activeProfile()
        val list = store.readingList[profile.id].orEmpty()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        lateinit var dialog: AlertDialog
        layout.addView(menuRow(R.drawable.ic_plus, "Adicionar página atual") {
            val tab = activeTab()
            if (tab == null || tab.isPrivate || !tab.url.startsWith("http"))
                toast("Abra um site para adicionar à lista de leitura.")
            else {
                store.addToReadingList(tab.profileId, tab.title, tab.url); save()
                toast("Adicionado à lista de leitura.")
            }
            dialog.dismiss()
        })
        if (list.isEmpty()) layout.addView(sectionTitle("Nada aqui ainda neste perfil."))
        for (link in list) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), 0, dp(4), 0)
                layoutParams = LinearLayout.LayoutParams(-1, dp(52))
            }
            row.addView(TextView(this).apply {
                text = link.title; textSize = 15f; setTextColor(fgColor); setSingleLine()
                ellipsize = TextUtils.TruncateAt.END; includeFontPadding = false
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                isClickable = true; background = rippleBg()
                setOnClickListener { dialog.dismiss(); openInNewTab(link.url) }
            })
            row.addView(TextView(this).apply {
                text = "×"; textSize = 20f; setTextColor(muted); gravity = Gravity.CENTER
                includeFontPadding = false; isClickable = true; background = rippleBg()
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                contentDescription = "Remover da lista de leitura"
                setOnClickListener {
                    store.removeFromReadingList(profile.id, link.url); save()
                    dialog.dismiss(); showReadingList() }
            })
            layout.addView(row)
        }
        dialog = AlertDialog.Builder(this).setTitle("Lista de leitura — ${profile.name}")
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    private fun showNotes() {
        val profile = activeProfile()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        lateinit var dialog: AlertDialog
        layout.addView(menuRow(R.drawable.ic_plus, "Nova nota") {
            dialog.dismiss()
            val input = EditText(this).apply {
                hint = "Escreva a nota"; minLines = 3; gravity = Gravity.TOP }
            AlertDialog.Builder(this).setTitle("Nova nota — ${profile.name}").setView(input)
                .setPositiveButton("Salvar") { _, _ ->
                    store.addNote(profile.id, input.text.toString()); save(); showNotes() }
                .setNegativeButton("Cancelar", null).show()
        })
        val list = store.notes[profile.id].orEmpty()
        if (list.isEmpty()) layout.addView(sectionTitle("Nenhuma nota neste perfil."))
        for (note in list) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), dp(6), dp(4), dp(6))
            }
            row.addView(TextView(this).apply {
                text = note.text; textSize = 15f; setTextColor(fgColor)
                includeFontPadding = false
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
            })
            row.addView(TextView(this).apply {
                text = "×"; textSize = 20f; setTextColor(muted); gravity = Gravity.CENTER
                includeFontPadding = false; isClickable = true; background = rippleBg()
                layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                contentDescription = "Apagar nota"
                setOnClickListener {
                    store.deleteNote(profile.id, note.at); save()
                    dialog.dismiss(); showNotes() }
            })
            layout.addView(row)
        }
        dialog = AlertDialog.Builder(this).setTitle("Notas — ${profile.name}")
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    private fun requestDefaultBrowser() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val rm = getSystemService(android.app.role.RoleManager::class.java)
                if (rm != null && rm.isRoleAvailable(android.app.role.RoleManager.ROLE_BROWSER)) {
                    if (rm.isRoleHeld(android.app.role.RoleManager.ROLE_BROWSER))
                        toast("O Orion já é o navegador padrão.")
                    else startActivity(rm.createRequestRoleIntent(
                        android.app.role.RoleManager.ROLE_BROWSER))
                    return
                }
            }
            startActivity(Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
        } catch (_: Exception) {
            try { startActivity(Intent(android.provider.Settings.ACTION_SETTINGS)) }
            catch (_: Exception) { toast("Não foi possível abrir as configurações do Android.") }
        }
    }
    /** Menu principal Orion: só itens funcionais, identidade própria.
     *  Boas práticas de navegador móvel como inspiração, sem cópia de outro app. */
    private fun showMenu() {
        val profile = activeProfile()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        lateinit var dialog: AlertDialog
        fun row(icon: Int, label: String, action: () -> Unit) {
            layout.addView(menuRow(icon, label) { action(); dialog.dismiss() })
        }
        row(R.drawable.ic_plus, "Nova aba") { store.newTab(profile.id); refreshAll() }
        row(R.drawable.ic_profiles, "Nova conta Muse (perfil novo)") { newClaudeProfileTab() }
        row(R.drawable.ic_orion_music, "Orion Music") { showOrionMusic() }
        row(R.drawable.ic_warp, "Cloudflare WARP") { openWarp() }
        row(R.drawable.ic_private, "Nova aba privada") { newPrivateTab() }
        row(R.drawable.ic_profiles, "Perfis e serviços Orion") { showPanels() }
        row(R.drawable.ic_stack, "Pilha de abas") { showTabStacks() }
        row(R.drawable.ic_recent, "Abas recentes") { showRecentTabs() }
        row(R.drawable.ic_star, "Favoritos") {
            showLinks("Favoritos — ${profile.name}", store.favorites[profile.id].orEmpty()) }
        row(R.drawable.ic_recent, "Histórico") {
            showLinks("Histórico — ${profile.name}", store.history[profile.id].orEmpty()) }
        row(R.drawable.ic_reading, "Lista de leitura") { showReadingList() }
        row(R.drawable.ic_note, "Notas") { showNotes() }
        row(R.drawable.ic_download, "Downloads") {
            try { startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)) }
            catch (_: Exception) { toast("Downloads do sistema indisponível.") } }
        row(R.drawable.ic_extensions, "Extensões") { showExtensions() }
        row(R.drawable.ic_shield, "Privacidade deste site (escudo)") { showShield() }
        row(R.drawable.ic_recent, "Limpar tudo agora") { clearEverything() }
        row(R.drawable.ic_globe, "Definir como navegador padrão") { requestDefaultBrowser() }
        row(R.drawable.ic_settings, "Configurações") { showSettings() }
        row(R.drawable.ic_shield, "Sobre o Orion Navegador") { showAbout() }
        dialog = AlertDialog.Builder(this)
            .setTitle("Orion Navegador — ${profile.name}")
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    private fun submenu(title: String, items: Array<String>, onPick: (Int) -> Unit) {
        AlertDialog.Builder(this).setTitle(title).setItems(items) { _, i -> onPick(i) }.show()
    }
    private fun setFontScale(v: Int) {
        store.settings.fontScale = v.coerceIn(90, 125)
        webViews.values.forEach { it.settings.textZoom = store.settings.fontScale }
        save(); toast("Zoom de texto: ${store.settings.fontScale}%")
    }
    private fun pauseInactiveTabs() {
        var n = 0
        webViews.forEach { (id, wv) -> if (id != store.activeTabId) {
            try { wv.onPause(); n++ } catch (_: Throwable) {} } }
        toast(if (n == 0) "Nenhuma aba inativa aberta." else "$n aba(s) pausada(s); voltam ao abrir.")
    }
    // Serviços Orion com o ícone correto de cada produto (mesma identidade do desktop).
    private fun showServices() {
        val names = arrayOf("Orion Music", "Merlin Driver", "Orion PDF Edit", "Criador de Currículos")
        val icons = intArrayOf(R.drawable.ic_orion_music, R.drawable.ic_merlin,
            R.drawable.ic_orion_pdf, R.drawable.ic_orion_curriculos)
        val adapter = object : ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, names) {
            override fun getView(pos: Int, convert: View?, parent: ViewGroup): View {
                val v = super.getView(pos, convert, parent) as TextView
                v.setTextColor(fgColor); v.setBackgroundColor(bg)
                val d = getDrawable(icons[pos])?.mutate()
                d?.setBounds(0, 0, dp(36), dp(36))
                v.setCompoundDrawables(d, null, null, null)
                v.compoundDrawablePadding = dp(12)
                v.gravity = Gravity.CENTER_VERTICAL
                v.minHeight = dp(56)
                return v
            }
        }
        AlertDialog.Builder(this).setTitle("Serviços Orion").setAdapter(adapter) { _, i ->
            when (i) {
                0 -> showOrionMusic()
                1 -> { openInNewTab("http://127.0.0.1:8973/")
                    toast("Merlin Driver: painel local — o app precisa estar aberto no PC/rede.") }
                2 -> toast("Orion PDF Edit: painel reservado, ainda sem código no Android.")
                3 -> toast("Criador de Currículos: painel reservado, ainda sem código no Android.")
            }
        }.show()
    }
    /** Painel de extensões Orion. WebView não instala extensões do Chrome:
     *  pesquisar/abrir a loja funciona, instalação não é prometida. */
    private fun showExtensions() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(12), dp(20), dp(8))
            gravity = Gravity.CENTER_HORIZONTAL
        }
        lateinit var dialog: AlertDialog
        layout.addView(ImageView(this).apply {
            setImageResource(R.drawable.ic_extensions)
            setColorFilter(Color.parseColor("#FF8A00"))
            layoutParams = LinearLayout.LayoutParams(dp(56), dp(56))
        })
        layout.addView(TextView(this).apply {
            text = "Extensões"; textSize = 20f; setTextColor(fgColor)
            gravity = Gravity.CENTER; setPadding(0, dp(10), 0, dp(6))
            includeFontPadding = false
        })
        layout.addView(TextView(this).apply {
            text = "O motor Android (WebView) não instala extensões do Chrome. " +
                "Você pode pesquisar na loja e abrir a página da extensão; " +
                "para usar extensões, o Orion de computador é o caminho."
            textSize = 14f; setTextColor(muted); gravity = Gravity.CENTER
            includeFontPadding = false
        })
        val input = EditText(this).apply {
            hint = "Pesquisar na Chrome Web Store"; setSingleLine(); textSize = 15f
            layoutParams = LinearLayout.LayoutParams(-1, dp(48)).apply {
                setMargins(0, dp(14), 0, dp(8)) }
        }
        layout.addView(input)
        layout.addView(btn("Abrir a Chrome Web Store") {
            val q = input.text.toString().trim()
            openInNewTab(if (q.isEmpty()) "https://chromewebstore.google.com/"
                else "https://chromewebstore.google.com/search/" +
                    java.net.URLEncoder.encode(q, "UTF-8"))
            dialog.dismiss()
        }.apply { layoutParams = LinearLayout.LayoutParams(-1, dp(52)) })
        val pinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(-1, dp(56))
        }
        pinRow.addView(TextView(this).apply {
            text = "Fixar na barra de endereço"; textSize = 15f; setTextColor(fgColor)
            includeFontPadding = false
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        })
        pinRow.addView(Switch(this).apply {
            isChecked = store.settings.pinExtensions
            contentDescription = "Fixar extensões na barra de endereço"
            setOnCheckedChangeListener { _, checked ->
                store.settings.pinExtensions = checked; save(); updateChrome() }
        })
        layout.addView(pinRow)
        layout.addView(menuRow(R.drawable.ic_settings, "Gerenciar extensões") {
            dialog.dismiss()
            AlertDialog.Builder(this).setTitle("Gerenciar extensões")
                .setMessage("Nenhuma extensão instalada: o WebView do Android não " +
                    "suporta extensões do Chrome. No Orion de computador elas funcionam.")
                .setPositiveButton("Entendi", null).show()
        })
        dialog = AlertDialog.Builder(this)
            .setView(ScrollView(this).apply { addView(layout) })
            .setNegativeButton("Fechar", null).create()
        dialog.show()
    }
    private fun showAbout() {
        AlertDialog.Builder(this).setTitle("Sobre o Orion Navegador")
            .setMessage("Orion Navegador ${versionName()} — perfis ilimitados e isolados, " +
                "uma conta em cada aba, serviços Orion integrados.\n\n" +
                "Criador: Daniel (Munhrar)\n" +
                "Código aberto e livre, licença MIT.\n\n" +
                "Referências e créditos: layout e identidade originais da família " +
                "Orion. Boas práticas de navegação móvel (abas no topo, menu, " +
                "página inicial com atalhos) inspiradas no Vivaldi Android; " +
                "privacidade por padrão (escudo, bloqueio de anúncios/" +
                "rastreadores, anti-fingerprinting, apagar dados de um site) " +
                "inspirada no Brave; limpar tudo num toque, bloquear rastreador " +
                "antes de carregar, forçar HTTPS e esconder pop-up de cookies " +
                "inspirados no DuckDuckGo. Inspiração de conceitos apenas, sem " +
                "cópia de código, ícones, textos ou marca. Motor Chromium via " +
                "Android System WebView; perfis isolados via androidx.webkit " +
                "(ProfileStore).\n\n" +
                "Android ${Build.VERSION.RELEASE} • Isolamento de perfis: " +
                (if (multiProfile) "ativo (WebView multi-profile)"
                 else "indisponível neste aparelho") +
                "\nMotor: Android System WebView (Chromium).")
            .setPositiveButton("GitHub do criador") { _, _ -> openInNewTab("https://github.com/Munhrar") }
            .setNeutralButton("Repositório") { _, _ ->
                openInNewTab("https://github.com/Munhrar/orion-navegador") }
            .setNegativeButton("Fechar", null).show()
    }
    // Configurações diretas (tela cheia rolável), seções do desktop que cabem no Android.
    private fun showSettings() {
        val st = store.settings
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setBackgroundColor(bg)
            setPadding(dp(16), dp(8), dp(16), dp(16))
        }
        fun head(t: String) = TextView(this).apply {
            text = t; setTextColor(fgColor); textSize = 18f; setPadding(0, dp(18), 0, dp(6)) }
        fun note(t: String) = TextView(this).apply {
            text = t; setTextColor(muted); textSize = 13f }
        fun toggle(label: String, get: () -> Boolean, set: (Boolean) -> Unit): Button {
            lateinit var b: Button
            b = btn("") { set(!get()); b.text = "$label: ${if (get()) "ligado" else "desligado"}"; save() }
            b.text = "$label: ${if (get()) "ligado" else "desligado"}"
            b.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            return b
        }
        fun cycle(label: String, options: List<Pair<String, String>>,
                  get: () -> String, set: (String) -> Unit): Button {
            lateinit var b: Button
            fun labelNow() = "$label: " + (options.firstOrNull { it.first == get() }?.second ?: get())
            b = btn("") {
                val idx = options.indexOfFirst { it.first == get() }
                set(options[(idx + 1) % options.size].first); b.text = labelNow(); save() }
            b.text = labelNow()
            b.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            return b
        }
        layout.addView(head("Privacidade"))
        layout.addView(toggle("Bloquear anúncios e rastreadores (escudo Orion)",
            { st.blockTrackers }, { st.blockTrackers = it }))
        layout.addView(note("Ligado por padrão. Lista embutida leve, sem baixar " +
            "nada; o escudo na barra mostra quantos foram bloqueados e permite " +
            "desligar só num site."))
        layout.addView(toggle("Forçar HTTPS", { st.upgradeHttps },
            { st.upgradeHttps = it }))
        layout.addView(toggle("Remover parâmetros de rastreamento dos links",
            { st.stripTrackingParams }, { st.stripTrackingParams = it }))
        layout.addView(toggle("Sinal de privacidade (GPC + não rastrear)",
            { st.globalPrivacyControl }, { st.globalPrivacyControl = it }))
        layout.addView(toggle("Anti-fingerprinting", { st.antiFingerprint },
            { st.antiFingerprint = it }))
        layout.addView(toggle("Esconder pop-up de cookies", { st.hideCookiePopups },
            { st.hideCookiePopups = it }))
        layout.addView(toggle("Bloquear cookies de terceiros", { st.blockThirdPartyCookies },
            { v -> st.blockThirdPartyCookies = v
              webViews.values.forEach { wv ->
                  CookieManager.getInstance().setAcceptThirdPartyCookies(wv, !v) } }))
        layout.addView(toggle("Perguntar permissões dos sites (câmera, microfone, localização)",
            { st.permissionsAsk }, { st.permissionsAsk = it }))
        layout.addView(note("Desligado = permissões negadas, como antes."))
        layout.addView(toggle("Limpar histórico ao fechar o Orion",
            { st.clearHistoryOnExit }, { st.clearHistoryOnExit = it }))
        layout.addView(cycle("Buscador", listOf("duckduckgo" to "DuckDuckGo",
            "google" to "Google", "bing" to "Bing"), { st.searchEngine },
            { st.searchEngine = it }))
        layout.addView(btn("Limpar tudo agora (abas, histórico, cookies e cache)") {
            clearEverything() })
        layout.addView(btn("Limpar histórico deste perfil") {
            store.clearHistory(activeProfile().id); save(); toast("Histórico limpo.") })
        layout.addView(btn("Limpar cache das páginas") {
            webViews.values.forEach { it.clearCache(true) }; toast("Cache limpo.") })
        layout.addView(btn("Limpar cookies (sai dos logins)") {
            AlertDialog.Builder(this).setTitle("Limpar cookies?")
                .setMessage("Você sai dos logins" +
                    (if (multiProfile) " de todos os perfis." else " (login compartilhado neste aparelho)."))
                .setPositiveButton("Limpar") { _, _ ->
                    CookieManager.getInstance().removeAllCookies { }
                    CookieManager.getInstance().flush(); toast("Cookies limpos.") }
                .setNegativeButton("Cancelar", null).show() })
        layout.addView(head("Aparência"))
        layout.addView(cycle("Tema", listOf("dark" to "Escuro", "light" to "Claro",
            "system" to "Sistema"), { st.theme }, { st.theme = it; recreate() }))
        layout.addView(toggle("Grade de atalhos na página inicial", { st.showShortcuts },
            { st.showShortcuts = it; reloadHomeIfVisible() }))
        layout.addView(toggle("Favoritos na nova guia", { st.showFavorites },
            { st.showFavorites = it; reloadHomeIfVisible() }))
        layout.addView(toggle("Recentes na nova guia", { st.showRecents },
            { st.showRecents = it; reloadHomeIfVisible() }))
        layout.addView(toggle("Botão de extensões na barra de endereço", { st.pinExtensions },
            { st.pinExtensions = it; updateChrome() }))
        layout.addView(head("Acessibilidade"))
        layout.addView(note("Zoom de texto das páginas: ${st.fontScale}% (alvos de toque de 44dp)."))
        val zoomRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        zoomRow.addView(btn("Diminuir") { setFontScale(st.fontScale - 10) })
        zoomRow.addView(btn("100%") { setFontScale(100) })
        zoomRow.addView(btn("Aumentar") { setFontScale(st.fontScale + 10) })
        layout.addView(zoomRow)
        layout.addView(head("Início e sistema"))
        layout.addView(toggle("Abrir em nova guia (sessão anterior preservada)",
            { st.startupNewTab }, { st.startupNewTab = it }))
        layout.addView(toggle("Abrir o Cloudflare WARP ao iniciar o Orion",
            { st.warpOnStart }, { st.warpOnStart = it }))
        layout.addView(note("O WARP é VPN do sistema e roda no app oficial da Cloudflare; " +
            "o Orion só abre esse app."))
        layout.addView(btn("Abrir o Cloudflare WARP agora") { openWarp() })
        layout.addView(btn("Pausar abas inativas agora") { pauseInactiveTabs() })
        layout.addView(btn("Verificar atualização") { checkUpdate() })
        layout.addView(head("Extensões"))
        layout.addView(btn("Pesquisar na Chrome Web Store") { showExtensions() })
        layout.addView(note("O WebView do Android não instala extensões do Chrome."))
        layout.addView(head("Sobre"))
        layout.addView(note("Orion Navegador ${versionName()} • Criador: Daniel (Munhrar) • " +
            "Código aberto e livre (MIT). Layout original Orion; boas práticas " +
            "inspiradas em Vivaldi Android (navegação), Brave (privacidade por " +
            "padrão) e DuckDuckGo (limpar tudo, HTTPS, pop-up de cookies), " +
            "sem cópia de código, ícones ou marca. Motor Chromium (WebView) e " +
            "androidx.webkit. Referências completas no README do GitHub."))
        layout.addView(btn("GitHub do criador") { openInNewTab("https://github.com/Munhrar") })
        layout.addView(btn("Repositório e licença") {
            openInNewTab("https://github.com/Munhrar/orion-navegador") })
        val scroll = ScrollView(this).apply { addView(layout) }
        AlertDialog.Builder(this).setTitle("Configurações").setView(scroll)
            .setPositiveButton("Fechar", null).show()
    }
    private fun showLinks(title: String, list: List<Link>) {
        if (list.isEmpty()) return toast("Nada aqui ainda neste perfil.")
        AlertDialog.Builder(this).setTitle(title)
            .setItems(list.map { it.title }.toTypedArray()) { _, i -> openInNewTab(list[i].url) }.show()
    }
    private fun download(url: String, disposition: String?, mime: String?) {
        try {
            val name = URLUtil.guessFileName(url, disposition, mime)
            val req = DownloadManager.Request(Uri.parse(url)).apply {
                setTitle(name); setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                CookieManager.getInstance().getCookie(url)?.let { addRequestHeader("Cookie", it) }
                currentWeb()?.settings?.userAgentString?.let { addRequestHeader("User-Agent", it) }
            }
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            toast("Baixando $name")
        } catch (e: Exception) { toast("Não foi possível baixar: ${e.message}") }
    }
    private fun versionName(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "0.3.15"
    } catch (_: Exception) { "0.3.15" }
    private fun checkUpdate() {
        toast("Verificando atualização…")
        thread {
            try {
                val json = URL("https://api.github.com/repos/Munhrar/orion-navegador/releases/latest")
                    .openConnection().apply { setRequestProperty("Accept", "application/vnd.github+json") }
                    .getInputStream().bufferedReader().readText()
                val o = JSONObject(json); val tag = o.optString("tag_name"); val page = o.optString("html_url")
                runOnUiThread {
                    if (Store.isNewer(tag, versionName()))
                        AlertDialog.Builder(this).setTitle("Atualização disponível")
                            .setMessage("Versão $tag (você está na ${versionName()}). Baixar o APK da release?")
                            .setPositiveButton("Abrir release") { _, _ -> openInNewTab(page) }
                            .setNegativeButton("Depois", null).show()
                    else toast("Você já está na versão mais recente (${versionName()}).")
                }
            } catch (e: Exception) {
                runOnUiThread { toast("Sem release publicada ainda ou sem conexão.") }
            }
        }
    }
    private fun showFallbackWarning() {
        AlertDialog.Builder(this).setTitle("Perfis neste aparelho")
            .setMessage("O WebView deste celular não suporta perfis isolados (multi-profile). " +
                "O Orion continua funcionando, mas os perfis compartilham o mesmo login — ou seja, não dá para manter várias contas do mesmo site separadas aqui.\n\n" +
                "Para resolver: atualize o Android System WebView (e o Chrome, no Android 7–9) na Play Store e reabra o Orion. " +
                "Em aparelhos Android 10 ou mais novos com WebView atualizado, o isolamento funciona.")
            .setPositiveButton("Entendi", null)
            .setNeutralButton("Atualizar WebView") { _, _ ->
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.webview"))) }
                catch (_: Exception) { openInNewTab("https://play.google.com/store/apps/details?id=com.google.android.webview") }
            }.show()
    }
    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()
    private fun save() {
        getSharedPreferences("orion", MODE_PRIVATE).edit().putString("state", store.toJson()).apply()
    }
    override fun onPause() { super.onPause(); save(); CookieManager.getInstance().flush() }
    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null); filePathCallback = null
        pendingPermissionRequest?.deny(); pendingPermissionRequest = null
        avatarHandler.removeCallbacks(avatarRunnable)
        if (store.settings.clearHistoryOnExit) { store.clearAllHistory(); save() }
        super.onDestroy()
    }
    @Deprecated("compat") override fun onBackPressed() {
        val wv = currentWeb()
        if (wv != null && wv.canGoBack()) wv.goBack() else super.onBackPressed()
    }

    // ---- Seletor de arquivos / permissões de mídia ----
    private fun buildFileChooserIntent(params: FileChooserParams): Intent {
        val accept = params.acceptTypes.orEmpty()
            .flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
        val wantsImage = accept.isEmpty() || accept.any {
            it == "*/*" || it.startsWith("image/") || it.startsWith(".") &&
                it.lowercase() in setOf(".png", ".jpg", ".jpeg", ".gif", ".webp") }
        val wantsVideo = accept.any { it.startsWith("video/") }
        val mimeTypes = accept.filter { it.contains('/') }.toTypedArray()
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
            if (mimeTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        }
        val extras = mutableListOf<Intent>()
        if (wantsImage || params.isCaptureEnabled) cameraIntent()?.let { extras.add(it) }
        if (wantsVideo) try {
            extras.add(Intent(MediaStore.ACTION_VIDEO_CAPTURE))
        } catch (_: Exception) { }
        // Galeria de fotos como caminho direto, além de Arquivos.
        if (wantsImage) extras.add(Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE); type = "image/*"
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        })
        return Intent.createChooser(pick, "Escolher arquivo").apply {
            if (extras.isNotEmpty())
                putExtra(Intent.EXTRA_INITIAL_INTENTS, extras.toTypedArray())
        }
    }
    private fun cameraIntent(): Intent? = try {
        val dir = File(cacheDir, "camera").apply { mkdirs() }
        val file = File.createTempFile("orion-foto-", ".jpg", dir)
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        cameraPhotoFile = file; cameraPhotoUri = uri
        Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    } catch (_: Exception) { cameraPhotoFile = null; cameraPhotoUri = null; null }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_FILE_CHOOSER) return
        val callback = filePathCallback; filePathCallback = null
        var results: Array<Uri>? = null
        if (resultCode == RESULT_OK) {
            results = try { FileChooserParams.parseResult(resultCode, data) }
                      catch (_: Exception) { null }
            if (results.isNullOrEmpty()) {
                // Foto da câmera: resultado vem sem data, arquivo no EXTRA_OUTPUT.
                val photo = cameraPhotoFile
                if (photo != null && photo.exists() && photo.length() > 0)
                    results = arrayOf(cameraPhotoUri!!)
            }
        }
        if (results.isNullOrEmpty()) { // cancelou: limpa callback e a foto vazia
            cameraPhotoFile?.takeIf { it.length() == 0L }?.delete()
            callback?.onReceiveValue(null)
        } else callback?.onReceiveValue(results)
        cameraPhotoUri = null; cameraPhotoFile = null
    }

    private var androidPermissionCallback: ((Boolean) -> Unit)? = null
    private fun requestAndroidPermissions(perms: Array<String>, done: (Boolean) -> Unit) {
        val missing = perms.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty() || Build.VERSION.SDK_INT < 23) { done(true); return }
        androidPermissionCallback = done
        requestPermissions(missing.toTypedArray(), REQUEST_ANDROID_PERMISSIONS)
    }
    override fun onRequestPermissionsResult(requestCode: Int,
            permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_ANDROID_PERMISSIONS) return
        val granted = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
        androidPermissionCallback?.invoke(granted); androidPermissionCallback = null
        // Permissão de mídia do site que estava aguardando a do Android.
        pendingPermissionRequest?.let { req ->
            pendingPermissionRequest = null
            val ok = req.resources.filter { res ->
                when (res) {
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                        ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
                            PackageManager.PERMISSION_GRANTED
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
                            PackageManager.PERMISSION_GRANTED
                    else -> true
                } }.toTypedArray()
            if (ok.isEmpty()) req.deny() else req.grant(ok)
        }
    }
    private fun grantSitePermission(req: PermissionRequest) {
        val needed = mutableListOf<String>()
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in req.resources)
            needed.add(Manifest.permission.CAMERA)
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in req.resources)
            needed.add(Manifest.permission.RECORD_AUDIO)
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty() || Build.VERSION.SDK_INT < 23) { req.grant(req.resources); return }
        // Sem a permissão Android real, conceder no WebView não basta:
        // getUserMedia falha. Pede ao sistema e concede no retorno.
        pendingPermissionRequest?.deny()
        pendingPermissionRequest = req
        requestPermissions(missing.toTypedArray(), REQUEST_ANDROID_PERMISSIONS)
    }

    companion object {
        private const val REQUEST_FILE_CHOOSER = 4101
        private const val REQUEST_ANDROID_PERMISSIONS = 4102
        // Candidatos a nome do agente: textos curtos visíveis no topo da
        // página, perto do centro (onde fica avatar + nome), mais alt/title
        // de imagens do cabeçalho. Ordenados por proximidade do centro/topo.
        private const val ASSISTANT_NAME_JS = "(function(){try{var out=[];var seen={};" +
            "function add(t,score){t=(t||'').trim().replace(/\\s+/g,' ');" +
            "if(t.length<2||t.length>40||seen[t])return;seen[t]=1;out.push([score,t]);}" +
            "var W=window.innerWidth||360;" +
            "var els=document.querySelectorAll('header *,nav *,[role=banner] *,h1,h2,img');" +
            "for(var i=0;i<els.length&&i<400;i++){var el=els[i];" +
            "var r=el.getBoundingClientRect?el.getBoundingClientRect():null;if(!r)continue;" +
            "if(r.width<24||r.width>300||r.height<10||r.height>70)continue;" +
            "if(r.top<-10||r.top>260)continue;" +
            "var cx=r.left+r.width/2;var centerDist=Math.abs(cx-W/2)/W;" +
            "if(centerDist>0.38)continue;" +
            "var score=centerDist*2+(r.top/260);" +
            "if(el.tagName==='IMG'){add(el.alt,score);add(el.title,score+0.1);continue;}" +
            "if(el.childElementCount>0)continue;" +
            "var tag=(el.tagName||'').toLowerCase();" +
            "if(tag==='button'||tag==='a'||tag==='input'||tag==='textarea')continue;" +
            "add(el.innerText||el.textContent,score);}" +
            "out.sort(function(a,b){return a[0]-b[0];});" +
            "return JSON.stringify(out.slice(0,30).map(function(x){return x[1];}));" +
            "}catch(e){return '[]';}})()"
        // Coleta metadados das imagens da página do Muse para Store.chooseAvatarCandidate.
        private const val AVATAR_PROBE_JS = "(function(){try{var out=[];var imgs=document.images||[];" +
            "for(var i=0;i<imgs.length&&out.length<80;i++){var img=imgs[i];" +
            "var src=img.currentSrc||img.src||'';if(!src||src.indexOf('blob:')===0)continue;" +
            "var r=img.getBoundingClientRect?img.getBoundingClientRect():{width:0,height:0};" +
            "var el=img,inHeader=false;for(var d=0;d<6&&el;d++){var tag=(el.tagName||'').toLowerCase();" +
            "if(tag==='header'||tag==='nav'||tag==='aside'){inHeader=true;break;}el=el.parentElement;}" +
            "var radius='';try{radius=getComputedStyle(img).borderRadius||'';}catch(e){}" +
            "out.push({src:src,alt:img.alt||'',className:String(img.className||'')," +
            "width:Math.round(r.width),height:Math.round(r.height),naturalWidth:img.naturalWidth||0," +
            "inHeader:inHeader,rounded:/50%|999|100%/.test(radius)});}" +
            "return JSON.stringify(out);}catch(e){return '[]';}})()"
    }
}
