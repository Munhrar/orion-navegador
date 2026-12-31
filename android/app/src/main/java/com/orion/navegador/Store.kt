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
    var blockTrackers: Boolean = true,     // hosts rastreadores conhecidos
    var blockThirdPartyCookies: Boolean = false,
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
            .put("startupNewTab", settings.startupNewTab).put("warpOnStart", settings.warpOnStart))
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
                        warpOnStart = c.optBoolean("warpOnStart", d.warpOnStart))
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
        /** Nome da IA a partir do título da página do Muse
         *  ("Conversa — Mirajane" -> "Mirajane"). Null se não der para saber. */
        fun assistantNameFromTitle(title: String?, pageUrl: String?): String? {
            if (!isMuseUrl(pageUrl)) return null
            val t = title?.trim().orEmpty()
            if (t.isEmpty()) return null
            val parts = t.split(" — ", " – ", " | ", " - ").map { it.trim() }.filter { it.isNotEmpty() }
            val candidate = when {
                parts.size >= 2 -> parts.last()
                else -> return null
            }
            val clean = candidate.replace(Regex("(?i)^muse\\s*"), "").trim().take(40)
            if (clean.isEmpty() || clean.equals("Muse", true) ||
                clean.equals("Conversa", true) || clean.length > 40) return null
            return clean
        }
        /** Título exibido na aba: no Muse, o nome da IA identifica a conta. */
        fun tabDisplayTitle(t: TabState): String = when {
            isMuseUrl(t.url) && !t.assistantName.isNullOrBlank() -> t.assistantName!!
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
        /** Rastreador conhecido (sub-recurso): bloqueio de privacidade. */
        fun isTrackerHost(host: String?): Boolean {
            val h = host?.lowercase()?.removePrefix("www.") ?: return false
            return TRACKER_HOSTS.any { h == it || h.endsWith(".$it") }
        }
        private val TRACKER_HOSTS = setOf(
            "doubleclick.net", "googlesyndication.com", "googleadservices.com",
            "google-analytics.com", "googletagmanager.com", "facebook.net",
            "connect.facebook.net", "scorecardresearch.com", "quantserve.com",
            "adnxs.com", "criteo.com", "taboola.com", "outbrain.com",
            "amazon-adsystem.com", "adsrvr.org", "hotjar.com", "mixpanel.com",
            "segment.io", "fullstory.com", "clarity.ms", "mc.yandex.ru")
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
