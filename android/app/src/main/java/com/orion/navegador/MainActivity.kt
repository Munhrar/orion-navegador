package com.orion.navegador

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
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
import android.widget.*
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
    private lateinit var profileBar: LinearLayout
    private lateinit var tabBar: LinearLayout
    private lateinit var address: EditText
    private lateinit var container: FrameLayout
    private lateinit var progress: ProgressBar
    private val webViews = mutableMapOf<String, WebView>()
    private val iconBitmaps = mutableMapOf<String, Bitmap>() // url -> bitmap (avatar/favicon)
    private val avatarHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val avatarRunnable = object : Runnable {
        override fun run() { probeAvatar(activeTab()); avatarHandler.postDelayed(this, 5000) }
    }
    private var multiProfile = false
    private val colors = listOf(0x7C3AED, 0xFF8A00, 0x0891B2, 0xDB2777, 0x16A34A, 0x2563EB, 0xDC2626, 0x9333EA)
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
        if (store.tabsOf(store.activeProfileId).isEmpty()) store.newTab(store.activeProfileId)
        if (store.settings.startupNewTab) store.newTab(store.activeProfileId)
        applyThemeColors()
        buildUi()
        intent?.data?.toString()?.let { openInNewTab(it) }
        refreshAll()
        avatarHandler.postDelayed(avatarRunnable, 5000)
        if (!multiProfile) showFallbackWarning()
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun btn(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; setTextColor(fgColor); setBackgroundColor(panel); minWidth = dp(44); minHeight = dp(44)
        textSize = 14f; setPadding(dp(8), 0, dp(8), 0)
        setOnClickListener { onClick() }
    }
    private fun buildUi() {
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(bg) }
        // Barra de perfis (ilimitados, rolável)
        val profileScroll = HorizontalScrollView(this)
        profileBar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        profileScroll.addView(profileBar); root.addView(profileScroll)
        // Barra de navegação
        val nav = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        nav.addView(btn("‹") { currentWeb()?.takeIf { it.canGoBack() }?.goBack() })
        nav.addView(btn("›") { currentWeb()?.takeIf { it.canGoForward() }?.goForward() })
        nav.addView(btn("⟳") { currentWeb()?.reload() })
        address = EditText(this).apply {
            hint = "Buscar ou digitar endereço"; setTextColor(fgColor); setHintTextColor(muted)
            setBackgroundColor(panel); setSingleLine(); imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, _, _ -> navigate(address.text.toString()); true }
        }
        nav.addView(address, LinearLayout.LayoutParams(0, dp(44), 1f))
        nav.addView(btn("⋮") { showMenu() }) // só o ⋮ ao lado da barra, como no desktop
        root.addView(nav)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; visibility = View.GONE }
        root.addView(progress, LinearLayout.LayoutParams(-1, dp(3)))
        // Abas do perfil ativo
        val tabScroll = HorizontalScrollView(this)
        tabBar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        tabScroll.addView(tabBar); root.addView(tabScroll)
        container = FrameLayout(this)
        root.addView(container, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    private fun activeProfile() = store.profiles.firstOrNull { it.id == store.activeProfileId } ?: store.profiles.first()
    private fun activeTab() = store.tabs.firstOrNull { it.id == store.activeTabId }
        ?: store.tabsOf(activeProfile().id).firstOrNull()
    private fun currentWeb() = activeTab()?.let { webViews[it.id] }

    private fun makeWebView(tab: TabState): WebView {
        val wv = WebView(this)
        if (multiProfile) {
            try {
                ProfileStore.getInstance().getOrCreateProfile("perfil-" + tab.profileId)
                WebViewCompat.setProfile(wv, "perfil-" + tab.profileId)
            } catch (_: Throwable) { multiProfile = false }
        }
        wv.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true; databaseEnabled = true
            loadWithOverviewMode = true; useWideViewPort = true; builtInZoomControls = true; displayZoomControls = false
            mediaPlaybackRequiresUserGesture = true
            textZoom = store.settings.fontScale
            if (Build.VERSION.SDK_INT >= 21) mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, !store.settings.blockThirdPartyCookies)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url.toString()
                if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("about:")) return false
                return try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))); true } catch (_: Exception) { true }
            }
            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                if (store.settings.blockTrackers && !req.isForMainFrame &&
                    Store.isTrackerHost(req.url.host))
                    return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                return null
            }
            override fun onPageFinished(view: WebView, url: String) {
                tab.url = url; tab.title = view.title ?: url
                if (!Store.isMuseUrl(url)) tab.icon = null // saiu do Muse: avatar não vale
                store.addHistory(tab.profileId, tab.title, url); save(); refreshTabs()
                if (tab.id == store.activeTabId) address.setText(if (url == Store.HOME) "" else url)
                collectFavicon(tab); probeAvatar(tab)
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
                    AlertDialog.Builder(this@MainActivity).setTitle("Permissão do site")
                        .setMessage("${req.origin} pede: ${req.resources.joinToString()}")
                        .setPositiveButton("Permitir") { _, _ -> req.grant(req.resources) }
                        .setNegativeButton("Negar") { _, _ -> req.deny() }
                        .setOnCancelListener { req.deny() }.show()
                }
            }
            override fun onReceivedIcon(view: WebView, icon: Bitmap?) {
                if (icon != null) { iconBitmaps["fav:" + tab.id] = icon; refreshTabs() }
            }
        }
        wv.setDownloadListener { url, _, contentDisposition, mime, _ -> download(url, contentDisposition, mime) }
        if (tab.url == Store.HOME) wv.loadDataWithBaseURL(null, homeHtml(tab.profileId), "text/html", "UTF-8", null)
        else wv.loadUrl(tab.url)
        return wv
    }

    // Favicon do site (link rel=icon da página) como ícone da aba.
    private fun collectFavicon(tab: TabState) {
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
        if (tab == null || !Store.isMuseUrl(tab.url)) return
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
    private fun loadIconBitmap(url: String) {
        if (iconBitmaps.containsKey(url) || !url.startsWith("https://")) return
        thread {
            try {
                val bmp = URL(url).openStream().use { BitmapFactory.decodeStream(it) }
                if (bmp != null) runOnUiThread { iconBitmaps[url] = bmp; refreshTabs() }
            } catch (_: Exception) { /* sem ícone: aba fica só com o nome do perfil */ }
        }
    }
    private fun homeHtml(profileId: String): String {
        val favs = store.favorites[profileId].orEmpty().take(12)
        val recs = store.history[profileId].orEmpty().take(12)
        fun items(list: List<Link>) = if (list.isEmpty()) "<p class=muted>Nada aqui ainda.</p>"
            else list.joinToString("") { "<a href=\"${it.url}\">${it.title.replace("<", "&lt;")}</a>" }
        val name = (store.profiles.firstOrNull { it.id == profileId }?.name ?: "Orion")
            .replace("<", "&lt;")
        val light = store.settings.theme == "light"
        val bgCss = if (light) "#F3EFFF" else "#17102B"
        val fgCss = if (light) "#241547" else "#fff"
        val cardCss = if (light) "#E2D9FF" else "#241547"
        val linkCss = if (light) "#3B2A6B" else "#E9D5FF"
        val favHtml = if (store.settings.showFavorites) "<h3>Favoritos</h3>" + items(favs) else ""
        val recHtml = if (store.settings.showRecents) "<h3>Recentes</h3>" + items(recs) else ""
        return """<html><head><meta name=viewport content="width=device-width,initial-scale=1">
        <style>body{background:$bgCss;color:$fgCss;font-family:sans-serif;padding:24px}h1{color:#FF8A00}
        a{display:block;color:$linkCss;background:$cardCss;padding:14px;margin:8px 0;border-radius:12px;text-decoration:none}
        .muted{color:#8B7BC7}</style></head><body><h1>Orion Navegador</h1><p class=muted>Perfil: $name</p>
        $favHtml$recHtml</body></html>"""
    }

    private fun refreshAll() {
        activeTab()?.let { store.activeProfileId = it.profileId }
        refreshProfiles(); refreshTabs(); showActiveTab(); save()
    }
    private fun refreshProfiles() {
        profileBar.removeAllViews()
        for (p in store.profiles) {
            val b = btn((if (p.id == store.activeProfileId) "● " else "○ ") + p.name) {
                store.activeProfileId = p.id
                if (store.tabsOf(p.id).isEmpty()) store.newTab(p.id)
                if (store.tab(store.activeTabId)?.profileId != p.id)
                    store.activeTabId = store.tabsOf(p.id).first().id
                refreshAll()
            }
            b.setBackgroundColor(if (p.id == store.activeProfileId) p.color else panel)
            b.setOnLongClickListener { profileOptions(p); true }
            profileBar.addView(b)
            if (store.tabsOf(p.id).isNotEmpty()) {
                val x = btn("×") { closeProfileUi(p) }
                x.contentDescription = "Fechar perfil ${p.name} (mantém login e dados)"
                profileBar.addView(x)
            }
        }
        profileBar.addView(btn("+ Perfil") { createProfileDialog() })
    }
    private fun refreshTabs() {
        tabBar.removeAllViews()
        val emitted = mutableSetOf<String>()
        for (t in store.tabs) { // abas de todos os perfis, lado a lado
            val profile = store.profiles.firstOrNull { it.id == t.profileId }
            val g = store.group(t.groupId)
            if (g != null && emitted.add(g.id)) {
                val count = store.tabs.count { it.groupId == g.id }
                val gProfile = store.profiles.firstOrNull { it.id == g.profileId }
                val head = btn((if (g.collapsed) "▸ " else "▾ ") + g.name +
                    (if (gProfile != null) " · " + gProfile.name else "") + " (" + count + ")") {
                    store.setGroupCollapsed(g.id); refreshAll()
                }
                head.setBackgroundColor(g.color)
                head.setOnLongClickListener { groupOptions(g); true }
                tabBar.addView(head)
            }
            if (g != null && g.collapsed && t.id != store.activeTabId) continue
            val label = (t.title.ifBlank { "Nova aba" }).take(16)
            val b = btn((if (t.id == store.activeTabId) "● " else "") + label +
                (if (profile != null) " · " + profile.name else "")) {
                store.activeTabId = t.id; refreshAll()
            }
            // cor do perfil da aba; grupo mantém a cor do grupo quando ativa
            b.setBackgroundColor(when {
                t.id == store.activeTabId && g != null -> g.color
                t.id == store.activeTabId && profile != null -> profile.color
                else -> panel
            })
            // ícone: avatar do Muse ou favicon do site
            val iconUrl = store.tabIcon(t)
            val bmp = (iconUrl?.let { iconBitmaps[it] }) ?: iconBitmaps["fav:" + t.id]
            if (bmp != null) {
                val d = BitmapDrawable(resources, Bitmap.createScaledBitmap(bmp, dp(20), dp(20), true))
                b.setCompoundDrawablesWithIntrinsicBounds(d, null, null, null)
                b.compoundDrawablePadding = dp(6)
            } else if (iconUrl != null) loadIconBitmap(iconUrl)
            b.setOnLongClickListener { tabOptions(t); true }
            tabBar.addView(b)
            val x = btn("×") { closeTabUi(t) }
            x.contentDescription = "Fechar aba ${t.title.ifBlank { "Nova aba" }}"
            tabBar.addView(x)
        }
        tabBar.addView(btn("+") { store.newTab(activeProfile().id); refreshAll() })
        tabBar.addView(btn("▦ Grupo") { createGroupDialog(null) })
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
                        store.closeGroup(g.id).forEach { webViews.remove(it.id)?.destroy() }
                        if (store.tabs.isEmpty()) store.newTab(activeProfile().id)
                        if (store.tabs.none { it.id == store.activeTabId })
                            store.activeTabId = store.tabs.first().id
                        refreshAll()
                    }.setNegativeButton("Cancelar", null).show()
            }
        }.show()
    }
    /** × da aba: fecha de verdade; última aba fecha o Orion (dados ficam). */
    private fun closeTabUi(t: TabState) {
        webViews.remove(t.id)?.destroy()
        store.closeTab(t.id)
        if (store.tabs.isEmpty()) { save(); finish(); return }
        if (store.tabs.none { it.id == store.activeTabId })
            store.activeTabId = store.tabs.last().id
        refreshAll()
    }
    /** × do perfil: fecha as abas dele, sem excluir login/dados. */
    private fun closeProfileUi(p: Profile) {
        store.closeProfileTabs(p.id).forEach { webViews.remove(it.id)?.destroy() }
        if (store.tabs.isEmpty()) { save(); finish(); return }
        refreshAll()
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
        val url = Store.normalizeUrl(input, store.settings.searchEngine); tab.url = url
        val wv = currentWeb() ?: return
        if (url == Store.HOME) wv.loadDataWithBaseURL(null, homeHtml(tab.profileId), "text/html", "UTF-8", null) else wv.loadUrl(url)
        save()
    }
    private fun openInNewTab(url: String) { val t = store.newTab(activeProfile().id, url); store.activeTabId = t.id; refreshAll() }
    private fun favoriteCurrent() {
        val tab = activeTab() ?: return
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
                        store.tabsOf(p.id).forEach { webViews.remove(it.id)?.destroy() }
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
        val groups = store.groupsOf(t.profileId)
        val profile = store.profiles.firstOrNull { it.id == t.profileId }
        val items = mutableListOf("Fechar aba", "Duplicar aba", "Novo grupo com esta aba",
            "Trocar perfil desta aba (atual: ${profile?.name ?: "?"})",
            "Abrir nova aba em outro perfil")
        groups.forEach { items.add((if (t.groupId == it.id) "✓ " else "") + "Grupo: " + it.name) }
        if (t.groupId != null) items.add("Tirar do grupo")
        AlertDialog.Builder(this).setTitle(t.title.ifBlank { "Aba" })
            .setItems(items.toTypedArray()) { _, i ->
                when {
                    i == 0 -> closeTabUi(t)
                    i == 1 -> { val copy = store.newTab(t.profileId, t.url)
                        if (t.groupId != null) store.assignTabToGroup(copy.id, t.groupId)
                        refreshAll() }
                    i == 2 -> createGroupDialog(t)
                    i == 3 -> chooseProfile("Trocar perfil desta aba") { target ->
                        if (target.id != t.profileId) {
                            webViews.remove(t.id)?.destroy() // sessão antiga fecha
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
    // Menu ⋮ por categorias com submenu (como o desktop); Configurações abre direto.
    private fun showMenu() {
        val cats = arrayOf("Guias e janelas", "Perfil", "Página", "Ferramentas",
            "Configurações", "Ajuda")
        AlertDialog.Builder(this).setTitle("Orion Navegador").setItems(cats) { _, i ->
            when (i) {
                0 -> submenu("Guias e janelas", arrayOf(
                    "Nova aba (perfil da aba atual)", "Nova aba em outro perfil",
                    "Novo grupo de abas", "Fechar aba atual")) { j -> when (j) {
                    0 -> { store.newTab(activeProfile().id); refreshAll() }
                    1 -> chooseProfile("Nova aba em qual perfil?") { target ->
                        val nt = store.newTab(target.id); store.activeTabId = nt.id; refreshAll() }
                    2 -> createGroupDialog(null)
                    3 -> activeTab()?.let { closeTabUi(it) }
                } }
                1 -> submenu("Perfil — ${activeProfile().name}", arrayOf(
                    "Novo perfil (sem limite)", "Opções do perfil atual",
                    "Favoritos do perfil", "Histórico do perfil")) { j -> when (j) {
                    0 -> createProfileDialog()
                    1 -> profileOptions(activeProfile())
                    2 -> showLinks("Favoritos — ${activeProfile().name}",
                        store.favorites[activeProfile().id].orEmpty())
                    3 -> showLinks("Histórico — ${activeProfile().name}",
                        store.history[activeProfile().id].orEmpty())
                } }
                2 -> submenu("Página", arrayOf(
                    "Favoritar página", "Recarregar", "Compartilhar endereço",
                    "Zoom: diminuir", "Zoom: 100%", "Zoom: aumentar")) { j -> when (j) {
                    0 -> favoriteCurrent()
                    1 -> currentWeb()?.reload()
                    2 -> activeTab()?.let { t ->
                        startActivity(Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"; putExtra(Intent.EXTRA_TEXT, t.url) }) }
                    3 -> setFontScale(store.settings.fontScale - 10)
                    4 -> setFontScale(100)
                    5 -> setFontScale(store.settings.fontScale + 10)
                } }
                3 -> submenu("Ferramentas", arrayOf(
                    "Serviços Orion", "Downloads", "Extensões",
                    "Pausar abas inativas (economia)")) { j -> when (j) {
                    0 -> showServices()
                    1 -> try { startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)) }
                        catch (_: Exception) { toast("Downloads do sistema indisponível.") }
                    2 -> showExtensions()
                    3 -> pauseInactiveTabs()
                } }
                4 -> showSettings()
                5 -> submenu("Ajuda", arrayOf(
                    "Verificar atualização", "Página do criador no GitHub",
                    "Repositório do Orion Navegador", "Relatar um problema",
                    "Sobre o Orion Navegador")) { j -> when (j) {
                    0 -> checkUpdate()
                    1 -> openInNewTab("https://github.com/Munhrar")
                    2 -> openInNewTab("https://github.com/Munhrar/orion-navegador")
                    3 -> openInNewTab("https://github.com/Munhrar/orion-navegador/issues")
                    4 -> showAbout()
                } }
            }
        }.show()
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
        val names = arrayOf("Merlin Driver", "Orion PDF Edit", "Criador de Currículos")
        val icons = intArrayOf(R.drawable.ic_merlin, R.drawable.ic_orion_pdf,
            R.drawable.ic_orion_curriculos)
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
                0 -> { openInNewTab("http://127.0.0.1:8973/")
                    toast("Merlin Driver: painel local — o app precisa estar aberto no PC/rede.") }
                1 -> toast("Orion PDF Edit: painel reservado, ainda sem código no Android.")
                2 -> toast("Criador de Currículos: painel reservado, ainda sem código no Android.")
            }
        }.show()
    }
    // WebView não roda extensões do Chrome: busca na loja abre, instalação não é prometida.
    private fun showExtensions() {
        val input = EditText(this).apply { hint = "Pesquisar na Chrome Web Store" }
        AlertDialog.Builder(this).setTitle("Extensões")
            .setMessage("O motor Android (WebView) não instala extensões do Chrome. " +
                "Você pode pesquisar na loja e abrir a página da extensão; " +
                "para usar extensões, o Orion de computador é o caminho.")
            .setView(input)
            .setPositiveButton("Pesquisar na loja") { _, _ ->
                val q = java.net.URLEncoder.encode(input.text.toString().trim(), "UTF-8")
                openInNewTab("https://chromewebstore.google.com/search/$q")
            }
            .setNeutralButton("Abrir loja") { _, _ ->
                openInNewTab("https://chromewebstore.google.com/") }
            .setNegativeButton("Fechar", null).show()
    }
    private fun showAbout() {
        AlertDialog.Builder(this).setTitle("Sobre o Orion Navegador")
            .setMessage("Orion Navegador ${versionName()} — perfis ilimitados e isolados, " +
                "uma conta em cada aba, serviços Orion integrados.\n\n" +
                "Criador: Daniel (Munhrar)\n" +
                "Código aberto e livre, licença MIT.\n" +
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
        layout.addView(toggle("Bloquear rastreadores conhecidos", { st.blockTrackers },
            { st.blockTrackers = it }))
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
        layout.addView(toggle("Favoritos na nova guia", { st.showFavorites },
            { st.showFavorites = it }))
        layout.addView(toggle("Recentes na nova guia", { st.showRecents },
            { st.showRecents = it }))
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
        layout.addView(btn("Pausar abas inativas agora") { pauseInactiveTabs() })
        layout.addView(btn("Verificar atualização") { checkUpdate() })
        layout.addView(head("Extensões"))
        layout.addView(btn("Pesquisar na Chrome Web Store") { showExtensions() })
        layout.addView(note("O WebView do Android não instala extensões do Chrome."))
        layout.addView(head("Sobre"))
        layout.addView(note("Orion Navegador ${versionName()} • Criador: Daniel (Munhrar) • " +
            "Código aberto e livre (MIT)."))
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
            }
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            toast("Baixando $name")
        } catch (e: Exception) { toast("Não foi possível baixar: ${e.message}") }
    }
    private fun versionName(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "0.3.11"
    } catch (_: Exception) { "0.3.11" }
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
        avatarHandler.removeCallbacks(avatarRunnable)
        if (store.settings.clearHistoryOnExit) { store.clearAllHistory(); save() }
        super.onDestroy()
    }
    @Deprecated("compat") override fun onBackPressed() {
        val wv = currentWeb()
        if (wv != null && wv.canGoBack()) wv.goBack() else super.onBackPressed()
    }

    companion object {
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
