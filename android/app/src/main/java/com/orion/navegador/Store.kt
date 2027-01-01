package com.orion.navegador

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.UUID

data class Profile(val id: String, var name: String, var color: Int)
// Cada aba pertence a UM perfil: abas de perfis diferentes lado a lado,
// cada uma no ProfileStore (login isolado) do seu perfil.
data class TabState(val id: String, var profileId: String, var url: String, var title: String = "",
                    var groupId: String? = null, var favicon: String? = null, var icon: String? = null,
                    var isPrivate: Boolean = false, // privada: sessão efêmera, não persiste nem entra no histórico
                    var assistantName: String? = null) // nome da IA na aba Muse (Mirajane, Freya…)
data class ClosedTab(val profileId: String, val title: String, val url: String,
                     val at: Long = System.currentTimeMillis())
data class Note(val text: String, val at: Long = System.currentTimeMillis())
/** Candidato a avatar coletado do DOM da página do Muse (só metadados). */
data class AvatarCandidate(val src: String, val alt: String = "", val className: String = "",
                           val width: Int = 0, val height: Int = 0, val naturalWidth: Int = 0,
                           val inHeader: Boolean = false, val rounded: Boolean = false)
data class TabGroup(val id: String, val profileId: String, var name: String, var color: Int, var collapsed: Boolean = false)
data class Link(val title: String, val url: String, val at: Long = System.currentTimeMillis())
/** Configurações (espelho do desktop 0.3.11, só o que o WebView sustenta). */
data class Settings(
    var theme: String = "dark",            // dark | light | system
    var fontScale: Int = 100,              // 90..125 (zoom de texto das páginas)
    var searchEngine: String = "duckduckgo", // duckduckgo | google | bing
    var blockTrackers: Boolean = true,     // anúncios/rastreadores: ligado por padrão (0.3.14)
    var blockThirdPartyCookies: Boolean = true, // ligado por padrão (0.3.14)
    var upgradeHttps: Boolean = true,      // forçar HTTPS (menos rede local)
    var stripTrackingParams: Boolean = true, // tirar utm_*/fbclid/gclid… dos links
    var globalPrivacyControl: Boolean = true, // GPC + DNT na navegação principal
    var antiFingerprint: Boolean = true,   // reduzir sinais do aparelho (WebView)
    var hideCookiePopups: Boolean = true,  // esconder banner de cookies / recusar

    var permissionsAsk: Boolean = false,   // false = negar câmera/mic/localização
    var clearHistoryOnExit: Boolean = false,
    var showFavorites: Boolean = true,
    var showRecents: Boolean = true,
    var showShortcuts: Boolean = true,     // grade de atalhos na página inicial
    var pinExtensions: Boolean = true,     // botão de extensões fixo na barra de endereço
    var startupNewTab: Boolean = false,    // abrir em nova guia (sessão preservada)
    var warpOnStart: Boolean = false       // abrir o app Cloudflare WARP ao iniciar o Orion
)

/** Lógica pura do Orion (testável sem Android). Perfis sem limite. */
class Store {
    val profiles = mutableListOf<Profile>()
    val tabs = mutableListOf<TabState>()
    val groups = mutableListOf<TabGroup>()
    val favorites = mutableMapOf<String, MutableList<Link>>()
    val history = mutableMapOf<String, MutableList<Link>>()
    val shortcuts = mutableMapOf<String, MutableList<Link>>()   // grade da página inicial, por perfil
    val readingList = mutableMapOf<String, MutableList<Link>>() // lista de leitura, por perfil
    val notes = mutableMapOf<String, MutableList<Note>>()       // notas, por perfil
    val closedTabs = mutableListOf<ClosedTab>()                  // abas recentes (fechadas), sem privadas
    /** Sites onde o escudo foi desligado pelo usuário (exceção por site). */
    val shieldExceptions = mutableSetOf<String>()
    var activeProfileId: String = ""
    var activeTabId: String = ""
    var settings = Settings()

    /** Cor sem canal alfa (0x7C3AED) vira opaca; sem isso o fundo fica transparente. */
    fun opaque(color: Int): Int =
        if (color in 0..0xFFFFFF) color or -16777216 else color
    // Atalhos padrão removidos a pedido do Daniel (0.3.13): só o Orion Music,
    // serviço da casa. Os demais o usuário adiciona se quiser.
    fun defaultShortcuts(): MutableList<Link> = mutableListOf(
        Link("Orion Music", MUSIC_URL))
    /** Atalhos padrão antigos (até 0.3.12), removidos na migração. */
    fun legacyDefaultShortcuts(): List<Link> = listOf(
        Link("Muse", "https://muse.ai"), Link("Google", "https://www.google.com"),
        Link("YouTube", "https://www.youtube.com"), Link("GitHub", "https://github.com"),
        Link("WhatsApp", "https://web.whatsapp.com"), Link("Wikipedia", "https://pt.wikipedia.org"))
    private fun cleanProfileName(name: String): String =
        name.trim().replace(Regex("\\s+"), " ").take(40).trim().ifBlank { "Perfil" }
    private fun profileNameKey(name: String): String = cleanProfileName(name).lowercase()
    /** Nome único: 2 -> 3 -> 4, "Muse 2" -> "Muse 3", comum ganha "(2)".
     *  Perfis antigos já duplicados são renomeados na abertura
     *  (dedupeProfileNames), preservando id/login e todos os dados. */
    fun uniqueProfileName(name: String, excludeId: String? = null): String {
        val desired = cleanProfileName(name)
        val taken = profiles.filter { it.id != excludeId }.map { profileNameKey(it.name) }.toSet()
        if (profileNameKey(desired) !in taken) return desired
        var base = desired; var separator = " ("; var suffix = ")"; var next = 2
        val parenthesized = Regex("""^(.*?)\s*\((\d{1,9})\)$""").matchEntire(desired)
        val trailing = Regex("""^(.*\S)\s+(\d{1,9})$""").matchEntire(desired)
        when {
            parenthesized != null -> {
                base = parenthesized.groupValues[1].trim().ifBlank { "Perfil" }
                next = parenthesized.groupValues[2].toInt() + 1
            }
            Regex("""^\d{1,9}$""").matches(desired) -> {
                base = ""; separator = ""; suffix = ""; next = desired.toInt() + 1
            }
            trailing != null -> {
                base = trailing.groupValues[1].trim(); separator = " "; suffix = ""
                next = trailing.groupValues[2].toInt() + 1
            }
        }
        while (true) {
            val tail = separator + next + suffix
            val candidate = (base.take(maxOf(0, 40 - tail.length)).trimEnd() + tail).trim()
            if (profileNameKey(candidate) !in taken) return candidate
            next++
        }
    }
    /** Migração na abertura: o primeiro mantém o nome, repetidos avançam
     *  para nome único (segundo "2" vira "4" se já houver "3"). Só o nome
     *  muda; nada é apagado. Devolve quantos foram renomeados. */
    fun dedupeProfileNames(): Int {
        val seen = mutableSetOf<String>(); var renamed = 0
        for (p in profiles) {
            p.name = cleanProfileName(p.name)
            if (seen.add(profileNameKey(p.name))) continue
            p.name = uniqueProfileName(p.name, p.id)
            seen.add(profileNameKey(p.name)); renamed++
        }
        return renamed
    }
    fun createProfile(name: String, color: Int): Profile {
        val desired = name.ifBlank { "Perfil ${profiles.size + 1}" }
        val p = Profile(UUID.randomUUID().toString(), uniqueProfileName(desired), opaque(color))
        profiles.add(p); favorites[p.id] = mutableListOf(); history[p.id] = mutableListOf()
        shortcuts[p.id] = defaultShortcuts(); readingList[p.id] = mutableListOf(); notes[p.id] = mutableListOf()
        return p
    }
    fun renameProfile(id: String, name: String): Profile? {
        val p = profiles.firstOrNull { it.id == id } ?: return null
        if (name.isNotBlank()) p.name = uniqueProfileName(name, p.id)
        return p
    }
    fun deleteProfile(id: String) {
        profiles.removeAll { it.id == id }; tabs.removeAll { it.profileId == id }; groups.removeAll { it.profileId == id }
        favorites.remove(id); history.remove(id); shortcuts.remove(id); readingList.remove(id); notes.remove(id)
        closedTabs.removeAll { it.profileId == id }
        if (activeProfileId == id) activeProfileId = tabs.firstOrNull()?.profileId ?: profiles.firstOrNull()?.id ?: ""
        if (tabs.none { it.id == activeTabId }) activeTabId = tabs.firstOrNull()?.id ?: ""
    }
    fun tab(id: String?) = tabs.firstOrNull { it.id == id }
    /** Fecha as abas do perfil SEM excluir perfil/login/dados (× do perfil,
     *  como no desktop). Clicar no perfil reabre com aba nova. */
    fun closeProfileTabs(id: String): List<TabState> {
        val removed = tabs.filter { it.profileId == id }
        removed.forEach { recordClosed(it) }
        val gids = removed.mapNotNull { it.groupId }.toSet()
        tabs.removeAll { it.profileId == id }
        groups.removeAll { it.id in gids && tabs.none { t -> t.groupId == it.id } }
        if (tabs.none { it.id == activeTabId }) {
            activeTabId = tabs.firstOrNull()?.id ?: ""
            if (activeTabId.isNotEmpty()) activeProfileId = tabs.first().profileId
        }
        return removed
    }
    fun clearHistory(profileId: String) { history[profileId]?.clear() }
    fun clearAllHistory() { history.values.forEach { it.clear() } }
    fun isShieldOffFor(host: String?): Boolean =
        host != null && shieldExceptions.contains(host.lowercase().removePrefix("www."))
    fun setShieldOffFor(host: String?, off: Boolean) {
        val h = host?.lowercase()?.removePrefix("www.") ?: return
        if (off) shieldExceptions.add(h) else shieldExceptions.remove(h)
    }
    /** Apaga do histórico só as páginas de um site (parte do "apagar dados
     *  deste site"). Devolve quantas saíram. */
    fun removeHistoryHost(profileId: String, host: String?): Int {
        val h = host?.lowercase()?.removePrefix("www.") ?: return 0
        val list = history[profileId] ?: return 0
        val before = list.size
        list.removeAll { hostOf(it.url)?.removePrefix("www.") == h }
        return before - list.size
    }
    /** Botão limpar tudo num toque: fecha as abas, apaga histórico e abas
     *  recentes e volta para uma nova guia. Perfis, favoritos, atalhos e
     *  notas ficam (cookies/cache são limpos na camada Android). */
    fun clearAllBrowsingData(): List<TabState> {
        val removed = tabs.toList()
        tabs.clear(); groups.clear(); closedTabs.clear(); clearAllHistory()
        val p = profiles.firstOrNull { it.id == activeProfileId } ?: profiles.firstOrNull()
            ?: createProfile("Principal", 0x7C3AED)
        activeProfileId = p.id
        newTab(p.id)
        return removed
    }
    /** Troca o perfil da aba (recarrega na sessão do novo perfil). Avatar limpa:
     *  outra conta, outro avatar — coletado de novo na página. Ordem não muda. */
    fun setTabProfile(tabId: String, profileId: String): TabState? {
        val t = tab(tabId) ?: return null
        if (profiles.none { it.id == profileId }) return null
        if (t.profileId == profileId) return t
        val oldGroup = t.groupId
        t.profileId = profileId; t.groupId = null; t.icon = null; t.assistantName = null
        if (oldGroup != null && tabs.none { it.groupId == oldGroup }) groups.removeAll { it.id == oldGroup }
        activeProfileId = profileId; activeTabId = t.id
        return t
    }
    /** Ícone exibido na aba: avatar (Muse) primeiro, senão favicon. */
    fun tabIcon(t: TabState): String? = sanitizeIconUrl(t.icon) ?: sanitizeIconUrl(t.favicon)
    fun tabsOf(profileId: String) = tabs.filter { it.profileId == profileId }
    fun newTab(profileId: String, url: String = HOME, isPrivate: Boolean = false): TabState {
        val t = TabState(UUID.randomUUID().toString(), profileId, url, isPrivate = isPrivate)
        tabs.add(t); activeTabId = t.id; return t
    }
    /** Registra aba fechada em "Abas recentes" (privada e nova guia nunca entram). */
    fun recordClosed(t: TabState) {
        if (t.isPrivate || !t.url.startsWith("http")) return
        closedTabs.removeAll { it.profileId == t.profileId && it.url == t.url }
        closedTabs.add(0, ClosedTab(t.profileId, t.title.ifBlank { t.url }, t.url))
        while (closedTabs.size > 25) closedTabs.removeAt(closedTabs.lastIndex)
    }
    fun closeTab(id: String) {
        val closing = tabs.firstOrNull { it.id == id } ?: return
        recordClosed(closing)
        val gid = closing.groupId
        tabs.removeAll { it.id == id }
        if (gid != null && tabs.none { it.groupId == gid }) groups.removeAll { it.id == gid }
    }
    /** Fecha a aba garantindo que sempre sobra uma: última aba abre nova guia
     *  no mesmo perfil. Fechar aba NUNCA fecha o aplicativo (erro da 0.3.11). */
    fun closeTabEnsuringTab(id: String): TabState {
        val profileId = tab(id)?.profileId ?: activeProfileId
        closeTab(id)
        if (tabs.isEmpty()) {
            val p = profiles.firstOrNull { it.id == profileId } ?: profiles.firstOrNull()
                ?: createProfile("Principal", 0x7C3AED)
            activeProfileId = p.id
            return newTab(p.id)
        }
        if (tabs.none { it.id == activeTabId }) activeTabId = tabs.last().id
        activeProfileId = tab(activeTabId)?.profileId ?: activeProfileId
        return tab(activeTabId)!!
    }
    /** Fecha as abas do perfil (sem excluir) garantindo aba restante: se não
     *  sobrar nenhuma, abre nova guia em outro perfil (ou no mesmo, se for o
     *  único). Nunca fecha o aplicativo. */
    fun closeProfileTabsEnsuringTab(id: String): Pair<List<TabState>, TabState> {
        val removed = closeProfileTabs(id)
        if (tabs.isEmpty()) {
            val p = profiles.firstOrNull { it.id != id } ?: profiles.firstOrNull()
                ?: createProfile("Principal", 0x7C3AED)
            activeProfileId = p.id
            return removed to newTab(p.id)
        }
        if (tabs.none { it.id == activeTabId }) activeTabId = tabs.last().id
        activeProfileId = tab(activeTabId)?.profileId ?: activeProfileId
        return removed to tab(activeTabId)!!
    }
    // --- Grupos de abas (por perfil, persistidos) ---
    fun groupsOf(profileId: String) = groups.filter { it.profileId == profileId }
    fun group(id: String?) = groups.firstOrNull { it.id == id }
    fun createGroup(profileId: String, name: String, color: Int, tabId: String? = null): TabGroup {
        val g = TabGroup(UUID.randomUUID().toString(), profileId, name.ifBlank { "Grupo" }.take(40), opaque(color))
        groups.add(g)
        val t = tabs.firstOrNull { it.id == tabId && it.profileId == profileId }
            ?: tabs.firstOrNull { it.id == activeTabId && it.profileId == profileId }
            ?: tabsOf(profileId).firstOrNull()
        if (t != null) t.groupId = g.id
        return g
    }
    fun renameGroup(id: String, name: String, color: Int? = null) {
        group(id)?.let { if (name.isNotBlank()) it.name = name.take(40); if (color != null) it.color = opaque(color) }
    }
    fun setGroupCollapsed(id: String, collapsed: Boolean? = null): Boolean {
        val g = group(id) ?: return false
        g.collapsed = collapsed ?: !g.collapsed
        // aba ativa nunca fica escondida num grupo recolhido
        if (g.collapsed && tabs.firstOrNull { it.id == activeTabId }?.groupId == g.id) g.collapsed = false
        return g.collapsed
    }
    fun assignTabToGroup(tabId: String, groupId: String?): Boolean {
        val t = tabs.firstOrNull { it.id == tabId } ?: return false
        if (groupId != null && groups.none { it.id == groupId && it.profileId == t.profileId }) return false
        val old = t.groupId; t.groupId = groupId
        if (old != null && tabs.none { it.groupId == old }) groups.removeAll { it.id == old }
        if (groupId != null) { // mantém as abas do grupo juntas
            tabs.remove(t)
            val last = tabs.indexOfLast { it.groupId == groupId }
            tabs.add(last + 1, t)
            group(groupId)?.collapsed = false
        }
        return true
    }
    /** Fecha o grupo inteiro; devolve as abas fechadas. */
    fun closeGroup(id: String): List<TabState> {
        val removed = tabs.filter { it.groupId == id }
        removed.forEach { recordClosed(it) }
        tabs.removeAll { it.groupId == id }; groups.removeAll { it.id == id }
        return removed
    }
    fun ungroup(id: String) {
        tabs.forEach { if (it.groupId == id) it.groupId = null }
        groups.removeAll { it.id == id }
    }
    fun addFavorite(profileId: String, title: String, url: String) {
        val list = favorites.getOrPut(profileId) { mutableListOf() }
        if (list.none { it.url == url }) list.add(0, Link(title.ifBlank { url }, url))
    }
    fun addHistory(profileId: String, title: String, url: String) {
        if (url.startsWith("about:") || url == HOME) return
        val list = history.getOrPut(profileId) { mutableListOf() }
        list.removeAll { it.url == url }; list.add(0, Link(title.ifBlank { url }, url))
        while (list.size > 500) list.removeAt(list.lastIndex)
    }
    fun addShortcut(profileId: String, title: String, url: String): Boolean {
        val clean = normalizeUrl(url)
        if (!clean.startsWith("http")) return false
        val list = shortcuts.getOrPut(profileId) { mutableListOf() }
        if (list.none { it.url == clean }) list.add(Link(title.ifBlank { clean }, clean))
        return true
    }
    fun removeShortcut(profileId: String, url: String) { shortcuts[profileId]?.removeAll { it.url == url } }
    fun addToReadingList(profileId: String, title: String, url: String) {
        if (!url.startsWith("http")) return
        val list = readingList.getOrPut(profileId) { mutableListOf() }
        if (list.none { it.url == url }) list.add(0, Link(title.ifBlank { url }, url))
    }
    fun removeFromReadingList(profileId: String, url: String) {
        readingList[profileId]?.removeAll { it.url == url }
    }
    fun addNote(profileId: String, text: String) {
        val clean = text.trim(); if (clean.isEmpty()) return
        notes.getOrPut(profileId) { mutableListOf() }.add(0, Note(clean.take(4000)))
    }
    fun deleteNote(profileId: String, at: Long) { notes[profileId]?.removeAll { it.at == at } }
    fun toJson(): String {
        val o = JSONObject()
        o.put("profiles", JSONArray().apply { profiles.forEach { put(JSONObject().put("id", it.id).put("name", it.name).put("color", it.color)) } })
        // aba privada não persiste: nem id, nem url, nem título vão para o disco
        o.put("tabs", JSONArray().apply { tabs.filter { !it.isPrivate }.forEach { put(JSONObject().put("id", it.id).put("p", it.profileId).put("url", it.url).put("title", it.title).put("g", it.groupId ?: "").put("fav", it.favicon ?: "").put("icon", it.icon ?: "").put("ai", it.assistantName ?: "")) } })
        o.put("closed", JSONArray().apply { closedTabs.forEach { put(JSONObject().put("p", it.profileId).put("t", it.title).put("u", it.url).put("at", it.at)) } })
        o.put("groups", JSONArray().apply { groups.forEach { put(JSONObject().put("id", it.id).put("p", it.profileId).put("name", it.name).put("color", it.color).put("collapsed", it.collapsed)) } })
        o.put("activeProfile", activeProfileId)
        o.put("activeTab", if (tab(activeTabId)?.isPrivate == true)
            tabs.firstOrNull { !it.isPrivate }?.id ?: "" else activeTabId)
        fun links(m: Map<String, List<Link>>) = JSONObject().apply {
            m.forEach { (k, v) -> put(k, JSONArray().apply { v.forEach { put(JSONObject().put("t", it.title).put("u", it.url).put("at", it.at)) } }) }
        }
        o.put("favorites", links(favorites)); o.put("history", links(history))
        o.put("shortcuts", links(shortcuts)); o.put("reading", links(readingList))
        o.put("notes", JSONObject().apply { notes.forEach { (k, v) ->
            put(k, JSONArray().apply { v.forEach { put(JSONObject().put("t", it.text).put("at", it.at)) } }) } })
        o.put("settings", JSONObject()
            .put("theme", settings.theme).put("fontScale", settings.fontScale)
            .put("searchEngine", settings.searchEngine)
            .put("blockTrackers", settings.blockTrackers)
            .put("blockThirdPartyCookies", settings.blockThirdPartyCookies)
            .put("permissionsAsk", settings.permissionsAsk)
            .put("clearHistoryOnExit", settings.clearHistoryOnExit)
            .put("showFavorites", settings.showFavorites)
            .put("showRecents", settings.showRecents)
            .put("showShortcuts", settings.showShortcuts)
            .put("pinExtensions", settings.pinExtensions)
            .put("startupNewTab", settings.startupNewTab).put("warpOnStart", settings.warpOnStart)
            .put("upgradeHttps", settings.upgradeHttps)
            .put("stripTrackingParams", settings.stripTrackingParams)
            .put("globalPrivacyControl", settings.globalPrivacyControl)
            .put("antiFingerprint", settings.antiFingerprint)
            .put("hideCookiePopups", settings.hideCookiePopups))
        o.put("shieldExceptions", JSONArray(shieldExceptions.toList()))
        return o.toString()
    }
    companion object {
        const val HOME = "about:orion"
        const val MUSIC_URL = "orion://music"
        fun fromJson(s: String?): Store {
            val st = Store()
            try {
                val o = JSONObject(s ?: return st)
                val ps = o.optJSONArray("profiles") ?: JSONArray()
                for (i in 0 until ps.length()) { val p = ps.getJSONObject(i)
                    st.profiles.add(Profile(p.getString("id"), p.optString("name", "Perfil"), st.opaque(p.optInt("color", 0x7C3AED)))) }
                st.dedupeProfileNames() // duplicado antigo renomeia já na abertura
                val ts = o.optJSONArray("tabs") ?: JSONArray()
                for (i in 0 until ts.length()) { val t = ts.getJSONObject(i)
                    st.tabs.add(TabState(t.getString("id"), t.getString("p"), t.optString("url", HOME), t.optString("title", ""),
                        t.optString("g").ifBlank { null },
                        sanitizeIconUrl(t.optString("fav")), sanitizeIconUrl(t.optString("icon")),
                        assistantName = t.optString("ai").trim().take(40).ifBlank { null })) }
                val gs = o.optJSONArray("groups") ?: JSONArray()
                for (i in 0 until gs.length()) { val g = gs.getJSONObject(i)
                    st.groups.add(TabGroup(g.getString("id"), g.getString("p"), g.optString("name", "Grupo"),
                        st.opaque(g.optInt("color", 0xFF8A00)), g.optBoolean("collapsed", false))) }
                // saneamento: aba de perfil inexistente some; grupo fantasma/vazio
                // some; aba em grupo de outro perfil desagrupa
                val pids = st.profiles.map { it.id }.toSet()
                st.tabs.removeAll { it.profileId !in pids }
                st.groups.removeAll { it.profileId !in pids }
                val gById = st.groups.associateBy { it.id }
                st.tabs.forEach { t ->
                    val g = gById[t.groupId]
                    if (t.groupId != null && (g == null || g.profileId != t.profileId)) t.groupId = null
                }
                st.groups.removeAll { g -> st.tabs.none { it.groupId == g.id } }
                fun links(name: String, into: MutableMap<String, MutableList<Link>>) {
                    val m = o.optJSONObject(name) ?: return
                    m.keys().forEach { k -> val arr = m.optJSONArray(k) ?: JSONArray(); val list = mutableListOf<Link>()
                        for (i in 0 until arr.length()) { val l = arr.getJSONObject(i); list.add(Link(l.optString("t"), l.optString("u"), l.optLong("at"))) }
                        into[k] = list }
                }
                links("favorites", st.favorites); links("history", st.history)
                links("shortcuts", st.shortcuts); links("reading", st.readingList)
                st.profiles.forEach { p ->
                    if (st.shortcuts[p.id] == null) st.shortcuts[p.id] = st.defaultShortcuts()
                    // 0.3.13: tira os atalhos padrão antigos e garante o Orion Music
                    val legacy = st.legacyDefaultShortcuts().map { it.title to it.url }.toSet()
                    st.shortcuts[p.id]?.removeAll { (it.title to it.url) in legacy }
                    if (st.shortcuts[p.id]?.none { it.url == MUSIC_URL } == true)
                        st.shortcuts[p.id]?.add(0, Link("Orion Music", MUSIC_URL))
                    if (st.readingList[p.id] == null) st.readingList[p.id] = mutableListOf()
                    if (st.notes[p.id] == null) st.notes[p.id] = mutableListOf()
                }
                val closedArr = o.optJSONArray("closed") ?: JSONArray()
                for (i in 0 until closedArr.length()) { val c = closedArr.getJSONObject(i)
                    if (c.optString("p") in pids) st.closedTabs.add(ClosedTab(
                        c.optString("p"), c.optString("t"), c.optString("u"), c.optLong("at"))) }
                val notesObj = o.optJSONObject("notes")
                notesObj?.keys()?.forEach { k -> val arr = notesObj.optJSONArray(k) ?: JSONArray()
                    val list = mutableListOf<Note>()
                    for (i in 0 until arr.length()) { val n = arr.getJSONObject(i)
                        list.add(Note(n.optString("t"), n.optLong("at"))) }
                    st.notes[k] = list }
                val exc = o.optJSONArray("shieldExceptions") ?: JSONArray()
                for (i in 0 until exc.length()) exc.optString(i).trim().lowercase()
                    .removePrefix("www.").takeIf { it.isNotEmpty() }?.let { st.shieldExceptions.add(it) }
                st.activeProfileId = o.optString("activeProfile"); st.activeTabId = o.optString("activeTab")
                o.optJSONObject("settings")?.let { c ->
                    val d = Settings()
                    st.settings = Settings(
                        theme = c.optString("theme", d.theme).takeIf { it in setOf("dark", "light", "system") } ?: d.theme,
                        fontScale = c.optInt("fontScale", d.fontScale).coerceIn(90, 125),
                        searchEngine = c.optString("searchEngine", d.searchEngine)
                            .takeIf { it in setOf("duckduckgo", "google", "bing") } ?: d.searchEngine,
                        blockTrackers = c.optBoolean("blockTrackers", d.blockTrackers),
                        blockThirdPartyCookies = c.optBoolean("blockThirdPartyCookies", d.blockThirdPartyCookies),
                        permissionsAsk = c.optBoolean("permissionsAsk", d.permissionsAsk),
                        clearHistoryOnExit = c.optBoolean("clearHistoryOnExit", d.clearHistoryOnExit),
                        showFavorites = c.optBoolean("showFavorites", d.showFavorites),
                        showRecents = c.optBoolean("showRecents", d.showRecents),
                        showShortcuts = c.optBoolean("showShortcuts", d.showShortcuts),
                        pinExtensions = c.optBoolean("pinExtensions", d.pinExtensions),
                        startupNewTab = c.optBoolean("startupNewTab", d.startupNewTab),
                        warpOnStart = c.optBoolean("warpOnStart", d.warpOnStart),
                        upgradeHttps = c.optBoolean("upgradeHttps", d.upgradeHttps),
                        stripTrackingParams = c.optBoolean("stripTrackingParams", d.stripTrackingParams),
                        globalPrivacyControl = c.optBoolean("globalPrivacyControl", d.globalPrivacyControl),
                        antiFingerprint = c.optBoolean("antiFingerprint", d.antiFingerprint),
                        hideCookiePopups = c.optBoolean("hideCookiePopups", d.hideCookiePopups))
                }
            } catch (_: Exception) { /* estado corrompido: começa limpo, sem quebrar */ }
            return st
        }
        /** Só https ou data:image (nada de blob/file/javascript da página). */
        fun sanitizeIconUrl(url: String?): String? {
            val s = url?.trim().orEmpty()
            if (s.isEmpty() || s.length > 262144) return null
            if (s.startsWith("https://") && !s.contains(' ')) return s
            if (Regex("^data:image/(png|jpe?g|gif|webp|svg\\+xml);").containsMatchIn(s)) return s
            return null
        }
        fun isMuseUrl(url: String?): Boolean {
            val host = try { java.net.URI(url ?: "").host?.lowercase() } catch (_: Exception) { null } ?: return false
            return host == "muse.ai" || host.endsWith(".muse.ai")
        }
        // Textos genéricos/de UI que nunca são o nome do agente.
        private val GENERIC_AGENT_TEXTS = setOf(
            "muse", "meta", "conversa", "nova aba", "aba privada", "mensagem",
            "your personal ai agent from meta", "your personal ai agent",
            "personal ai agent", "ai agent", "agente de ia", "assistente",
            "buscar", "pesquisar", "search", "menu", "início", "inicio",
            "home", "configurações", "configuracoes", "settings", "perfil",
            "profile", "entrar", "login", "sign in", "sair", "voltar",
            "fechar", "cancelar", "enviar", "send", "online", "digitando")
        /** Limpa e valida um candidato a nome do agente vindo do cabeçalho
         *  da página do Muse. Null = genérico, UI ou implausível. */
        fun sanitizeAssistantName(raw: String?): String? {
            var clean = raw?.trim().orEmpty()
                .lineSequence().firstOrNull()?.trim().orEmpty()
            clean = clean.replace(Regex("(?i)^muse\\s*[—–|:-]\\s*"), "")
                .replace(Regex("\\s+"), " ").trim(' ', '·', '•', '-', '—', '|')
            if (clean.length !in 2..40) return null
            if (clean.lowercase() in GENERIC_AGENT_TEXTS) return null
            if (clean.contains("personal ai", true) ||
                clean.contains("from meta", true)) return null
            // Nome de agente: 1 a 3 palavras, letras/espaço/hífen/apóstrofo.
            if (clean.split(' ').size > 3) return null
            if (!clean.all { it.isLetter() || it == ' ' || it == '-' || it == '\'' })
                return null
            if (clean.none { it.isLetter() }) return null
            return clean
        }
        /** Primeiro candidato válido (o JS já devolve em ordem de
         *  probabilidade: cabeçalho, centro, perto do avatar). */
        fun chooseAssistantName(candidates: List<String>, pageUrl: String?): String? {
            if (!isMuseUrl(pageUrl)) return null
            return candidates.take(40).firstNotNullOfOrNull { sanitizeAssistantName(it) }
        }
        /** Nome da IA a partir do título da página do Muse
         *  ("Conversa — Mirajane" -> "Mirajane"). Null se não der para saber.
         *  O título genérico ("Your Personal AI Agent from Meta") é rejeitado. */
        fun assistantNameFromTitle(title: String?, pageUrl: String?): String? {
            if (!isMuseUrl(pageUrl)) return null
            val t = title?.trim().orEmpty()
            if (t.isEmpty()) return null
            val parts = t.split(" — ", " – ", " | ", " - ").map { it.trim() }.filter { it.isNotEmpty() }
            if (parts.size < 2) return null
            // Tenta da última parte para a primeira ("Mirajane — Muse" e
            // "Conversa — Mirajane" funcionam; genérico é descartado).
            return chooseAssistantName(parts.reversed(), pageUrl)
        }
        /** Título exibido na aba: no Muse, o nome da IA identifica a conta;
         *  sem nome coletado ainda, "Muse" — nunca o título genérico. */
        fun tabDisplayTitle(t: TabState): String = when {
            isMuseUrl(t.url) && !t.assistantName.isNullOrBlank() -> t.assistantName!!
            isMuseUrl(t.url) -> "Muse"
            t.isPrivate && (t.title.isBlank() || t.title == "Nova aba") -> "Aba privada"
            t.title.isBlank() || t.title == "about:blank" -> "Nova aba"
            else -> t.title
        }
        /** Melhor avatar entre candidatos do DOM; null = fica o favicon. */
        fun chooseAvatarCandidate(candidates: List<AvatarCandidate>, pageUrl: String?): String? {
            if (!isMuseUrl(pageUrl)) return null
            var best: String? = null; var bestScore = 40
            for (c in candidates.take(120)) {
                val src = sanitizeIconUrl(c.src) ?: continue
                if (c.width > 220 || c.height > 220 || (c.width in 1..13) || (c.height in 1..13)) continue
                val hint = (c.alt + " " + c.className + " " + src).lowercase()
                if (Regex("logo|icon|sprite|emoji|badge|favicon").containsMatchIn(hint) && "avatar" !in hint) continue
                var score = 0
                if ("avatar" in hint) score += 55
                if (Regex("profile|perfil|foto|photo|picture").containsMatchIn(hint)) score += 30
                if (c.inHeader) score += 15
                if (c.width > 0 && c.height > 0 && kotlin.math.abs(c.width - c.height) <= maxOf(4, c.width / 5)) score += 15
                if (c.width in 24..110) score += 20 else if (c.width in 16..170) score += 8
                if (c.naturalWidth >= 48) score += 10
                if (c.rounded) score += 10
                if (score > bestScore) { bestScore = score; best = src }
            }
            return best
        }
        /** Texto da barra de endereço -> URL ou busca no buscador escolhido. */
        fun normalizeUrl(input: String, engine: String = "duckduckgo"): String {
            val t = input.trim()
            if (t.isEmpty() || t == HOME) return HOME
            if (t.startsWith("http://") || t.startsWith("https://") || t.startsWith("about:")) return t
            val looksDomain = !t.contains(' ') && t.contains('.') && t.substringAfterLast('.').length >= 2
            if (looksDomain) return "https://$t"
            val q = URLEncoder.encode(t, "UTF-8")
            return when (engine) {
                "google" -> "https://www.google.com/search?q=$q"
                "bing" -> "https://www.bing.com/search?q=$q"
                else -> "https://duckduckgo.com/?q=$q"
            }
        }
        fun hostOf(url: String?): String? =
            try { java.net.URI(url ?: "").host?.lowercase() } catch (_: Exception) { null }
        /** Anúncio/rastreador conhecido (sub-recurso): lista embutida leve,
         *  sem baixar nada, ligada por padrão. Domínios de redes de anúncio
         *  e medição — nunca o site que a pessoa abriu (ver shouldBlock). */
        fun isTrackerHost(host: String?): Boolean {
            val h = host?.lowercase()?.removePrefix("www.") ?: return false
            return TRACKER_HOSTS.any { h == it || h.endsWith(".$it") }
        }
        /** Decide o bloqueio de um sub-recurso: escudo ligado, fora da
         *  exceção do site e terceiro (não é o próprio site da página). */
        fun shouldBlock(requestHost: String?, pageHost: String?,
                        shieldOn: Boolean, shieldOffForSite: Boolean): Boolean {
            if (!shieldOn || shieldOffForSite) return false
            val rh = requestHost?.lowercase()?.removePrefix("www.") ?: return false
            val ph = pageHost?.lowercase()?.removePrefix("www.")
            if (ph != null && (rh == ph || rh.endsWith(".$ph") || ph.endsWith(".$rh"))) return false
            return isTrackerHost(rh)
        }
        private val TRACKER_HOSTS = setOf(
            // anúncios
            "doubleclick.net", "googlesyndication.com", "googleadservices.com",
            "googleads.g.doubleclick.net", "pagead2.googlesyndication.com",
            "amazon-adsystem.com", "adnxs.com", "criteo.com", "criteo.net",
            "taboola.com", "outbrain.com", "mgid.com", "revcontent.com",
            "zergnet.com", "media.net", "pubmatic.com", "rubiconproject.com",
            "openx.net", "smartadserver.com", "yieldmo.com", "sharethrough.com",
            "teads.tv", "adsrvr.org", "bidswitch.net", "casalemedia.com",
            "contextweb.com", "gumgum.com", "sovrn.com", "indexww.com",
            "propellerads.com", "popads.net", "exoclick.com", "adsterra.com",
            "monetag.com", "hilltopads.net", "clickadu.com", "adcash.com",
            "evadav.com", "trafficjunky.net", "juicyads.com", "adform.net",
            "flashtalking.com", "serving-sys.com", "2mdn.net", "innovid.com",
            "spotxchange.com", "spotx.tv", "springserve.com", "connatix.com",
            // medição / rastreamento
            "google-analytics.com", "googletagmanager.com", "facebook.net",
            "connect.facebook.net", "scorecardresearch.com", "quantserve.com",
            "hotjar.com", "mixpanel.com", "segment.io", "segment.com",
            "fullstory.com", "clarity.ms", "mc.yandex.ru", "amplitude.com",
            "heapanalytics.com", "logrocket.com", "logrocket.io",
            "mouseflow.com", "luckyorange.com", "crazyegg.com", "chartbeat.com",
            "parsely.com", "onesignal.com", "pushengage.com", "sailthru.com",
            "bluekai.com", "demdex.net", "krxd.net", "exelator.com",
            "eyeota.net", "tapad.com", "rlcdn.com", "agkn.com", "adsymptotic.com",
            "adroll.com", "mathtag.com", "turn.com", "serving-sys.com",
            "adjust.com", "appsflyer.com",
            "kochava.com", "singular.net", "tenjin.io",
            "analytics.twitter.com", "static.ads-twitter.com", "snap.licdn.com",
            "px.ads.linkedin.com", "bat.bing.com", "ads.yahoo.com",
            "analytics.yahoo.com", "fls.doubleclick.net", "ad.doubleclick.net")
        /** Parâmetros de rastreamento tirados dos links (o resto fica). */
        private val TRACKING_PARAMS = setOf(
            "fbclid", "gclid", "dclid", "gclsrc", "msclkid", "mc_eid", "mc_cid",
            "igshid", "yclid", "twclid", "ttclid", "li_fat_id", "vero_id",
            "rb_clickid", "s_cid", "_ga", "_gl", "hsa_acc", "hsa_cam",
            "hsa_grp", "hsa_ad", "hsa_src", "hsa_tgt", "hsa_kw", "hsa_mt",
            "hsa_net", "hsa_ver", "mkt_tok", "oly_anon_id", "oly_enc_id",
            "__s", "wickedid", "pk_campaign", "pk_kwd", "piwik_campaign",
            "piwik_kwd", "mtm_campaign", "mtm_keyword", "matomo_campaign",
            "matomo_keyword", "spm", "scm", "ref_src", "ref_url")
        fun stripTrackingParams(url: String): String {
            if (!url.startsWith("http")) return url
            val hashAt = url.indexOf('#')
            val fragment = if (hashAt >= 0) url.substring(hashAt) else ""
            val base = if (hashAt >= 0) url.substring(0, hashAt) else url
            val qAt = base.indexOf('?')
            if (qAt < 0) return url
            val kept = base.substring(qAt + 1).split('&').filter { part ->
                if (part.isEmpty()) return@filter false
                val key = part.substringBefore('=').lowercase()
                !key.startsWith("utm_") && key !in TRACKING_PARAMS
            }
            val path = base.substring(0, qAt)
            return if (kept.isEmpty()) path + fragment
                   else path + "?" + kept.joinToString("&") + fragment
        }
        /** Rede local continua em http (painel do Merlin, roteador etc.). */
        fun isLocalHost(host: String?): Boolean {
            val h = host?.lowercase() ?: return false
            if (h == "localhost" || h.endsWith(".local") || h == "::1") return true
            val parts = h.split('.').map { it.toIntOrNull() }
            if (parts.size != 4 || parts.any { it == null }) return false
            val a = parts[0]!!; val b = parts[1]!!
            return a == 127 || a == 10 || (a == 192 && b == 168) ||
                (a == 172 && b in 16..31) || (a == 169 && b == 254)
        }
        fun upgradeToHttps(url: String): String {
            if (!url.startsWith("http://")) return url
            if (isLocalHost(hostOf(url))) return url
            return "https://" + url.removePrefix("http://")
        }
        /** URL pronta para navegar: limpa rastreamento e força HTTPS,
         *  conforme as configurações. */
        fun prepareUrl(url: String, st: Settings): String {
            var u = url
            if (st.stripTrackingParams) u = stripTrackingParams(u)
            if (st.upgradeHttps) u = upgradeToHttps(u)
            return u
        }
        /** Cabeçalhos de privacidade da navegação principal (GPC + DNT).
         *  Sub-recursos do WebView não aceitam cabeçalho extra sem proxy,
         *  então o sinal vai na página e no navigator (JS). */
        fun privacyHeaders(st: Settings): Map<String, String> =
            if (st.globalPrivacyControl) mapOf("Sec-GPC" to "1", "DNT" to "1")
            else emptyMap()
        /** Anti-fingerprinting viável no WebView (injeção pós-carga, tudo
         *  em try/catch para nunca quebrar a página): GPC no navigator e
         *  sinais do aparelho nivelados (núcleos, memória, GPU genérica).
         *  Não é farbling de motor como no Brave — é o que o WebView deixa. */
        const val FINGERPRINT_JS = "(function(){try{" +
            "Object.defineProperty(navigator,'globalPrivacyControl',{get:function(){return true;}});" +
            "Object.defineProperty(navigator,'hardwareConcurrency',{get:function(){return 4;}});" +
            "if('deviceMemory' in navigator)Object.defineProperty(navigator,'deviceMemory',{get:function(){return 4;}});" +
            "var gp=window.WebGLRenderingContext&&WebGLRenderingContext.prototype.getParameter;" +
            "if(gp){WebGLRenderingContext.prototype.getParameter=function(p){" +
            "if(p===37445)return 'Orion';if(p===37446)return 'Orion Graphics';" +
            "return gp.call(this,p);};}" +
            "}catch(e){}})()"
        /** Esconde banner de cookies e clica só em recusar/necessários
         *  (nunca em aceitar). Seletores comuns, sem quebrar a página. */
        const val COOKIE_POPUP_JS = "(function(){try{" +
            "var words=['recusar','rejeitar','reject','only necessary','apenas necessários'," +
            "'somente necessários','necessary only','decline','não aceitar','continuar sem aceitar'];" +
            "var btns=document.querySelectorAll('button,a,[role=button]');" +
            "for(var i=0;i<btns.length;i++){var t=(btns[i].textContent||'').trim().toLowerCase();" +
            "if(t.length>40)continue;" +
            "for(var j=0;j<words.length;j++){if(t===words[j]||t.indexOf(words[j])===0){" +
            "try{btns[i].click();}catch(e){}return;}}}" +
            "var sel='[id*=cookie i],[class*=cookie i],[id*=consent i],[class*=consent i]," +
            "[id*=gdpr i],[class*=gdpr i],[id*=privacy-banner i],[class*=privacy-banner i]';" +
            "var els=document.querySelectorAll(sel);" +
            "for(var k=0;k<els.length;k++){var el=els[k];var r=el.getBoundingClientRect();" +
            "var pos='';try{pos=getComputedStyle(el).position;}catch(e){}" +
            "if((pos==='fixed'||pos==='sticky')&&r.height>0&&r.height<window.innerHeight*0.6)" +
            "el.style.setProperty('display','none','important');}" +
            "}catch(e){}})()"
        /** Compara versões "0.3.1" x "0.3.11" (release do GitHub). */
        fun isNewer(remote: String, local: String): Boolean {
            fun parts(v: String) = v.trim().removePrefix("v").split('.').map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
            val r = parts(remote); val l = parts(local)
            for (i in 0 until maxOf(r.size, l.size)) {
                val a = r.getOrElse(i) { 0 }; val b = l.getOrElse(i) { 0 }
                if (a != b) return a > b
            }
            return false
        }
    }
}
