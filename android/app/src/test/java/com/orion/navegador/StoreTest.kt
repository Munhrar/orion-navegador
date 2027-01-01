package com.orion.navegador

import org.junit.Assert.*
import org.junit.Test

class StoreTest {
    @Test fun perfisIlimitados() {
        val s = Store(); repeat(80) { s.createProfile("P$it", 0) }
        assertEquals(80, s.profiles.size)
        assertEquals(80, s.profiles.map { it.id }.toSet().size)
    }
    @Test fun persistencia() {
        val s = Store(); val p = s.createProfile("Muse 1", 123)
        s.newTab(p.id, "https://example.com"); s.addFavorite(p.id, "Ex", "https://example.com")
        val back = Store.fromJson(s.toJson())
        assertEquals(1, back.profiles.size); assertEquals("Muse 1", back.profiles[0].name)
        assertEquals(1, back.tabs.size); assertEquals(1, back.favorites[p.id]?.size)
    }
    @Test fun estadoCorrompidoNaoQuebra() { assertEquals(0, Store.fromJson("{quebrado").profiles.size) }
    @Test fun normalizeUrl() {
        assertEquals("https://example.com", Store.normalizeUrl("example.com"))
        assertTrue(Store.normalizeUrl("orion navegador").startsWith("https://duckduckgo.com/?q="))
        assertEquals("https://x.com/a", Store.normalizeUrl("https://x.com/a"))
    }
    @Test fun versoes() {
        assertTrue(Store.isNewer("v0.3.0", "0.2.0")); assertFalse(Store.isNewer("0.2.0", "0.2.0"))
        assertFalse(Store.isNewer("0.1.9", "0.2.0"))
    }
    @Test fun gruposDeAbas() {
        val s = Store(); val p = s.createProfile("A", 0)
        val t1 = s.newTab(p.id, "https://a.com"); val t2 = s.newTab(p.id, "https://b.com")
        val g = s.createGroup(p.id, "Estudo", 0x0891B2, t1.id)
        assertEquals(g.id, s.tabs.first { it.id == t1.id }.groupId)
        assertTrue(s.assignTabToGroup(t2.id, g.id))
        assertFalse(s.assignTabToGroup(t2.id, "inexistente"))
        s.renameGroup(g.id, "Trabalho"); assertEquals("Trabalho", s.group(g.id)?.name)
        s.activeTabId = t1.id
        assertFalse(s.setGroupCollapsed(g.id, true)) // ativa dentro: não recolhe
        s.activeTabId = "outra"; assertTrue(s.setGroupCollapsed(g.id, true))
        // persistência
        val back = Store.fromJson(s.toJson())
        assertEquals(1, back.groups.size); assertEquals("Trabalho", back.groups[0].name)
        assertTrue(back.groups[0].collapsed)
        assertEquals(2, back.tabs.count { it.groupId == g.id })
        // fechar grupo
        assertEquals(2, s.closeGroup(g.id).size); assertEquals(0, s.groups.size)
    }
    @Test fun grupoVazioSomeEDesagruparMantem() {
        val s = Store(); val p = s.createProfile("A", 0)
        val t = s.newTab(p.id, "https://a.com")
        val g = s.createGroup(p.id, "Temp", 0, t.id)
        s.ungroup(g.id); assertEquals(1, s.tabs.size); assertEquals(0, s.groups.size)
        val g2 = s.createGroup(p.id, "Temp2", 0, t.id)
        s.closeTab(t.id); assertEquals(0, s.groups.size)
        // grupo é por perfil
        val p2 = s.createProfile("B", 0); assertEquals(0, s.groupsOf(p2.id).size)
    }
    @Test fun abaComPerfilProprio() {
        val s = Store()
        val contas = (1..10).map { s.createProfile("Muse $it", 0) }
        val tabs = contas.map { s.newTab(it.id, "https://muse.ai/chat") }
        assertEquals(10, tabs.map { it.profileId }.toSet().size)
        assertEquals(10, s.tabs.size) // lado a lado, ordem global
        // trocar perfil: mantém posição, limpa avatar/grupo
        val t = tabs[0]
        val g = s.createGroup(contas[0].id, "G", 0, t.id)
        t.icon = "https://cdn.example/avatar1.png"; t.favicon = "https://muse.ai/favicon.ico"
        val pos = s.tabs.indexOf(t)
        val moved = s.setTabProfile(t.id, contas[1].id)
        assertEquals(contas[1].id, moved?.profileId)
        assertNull(moved?.icon); assertEquals("https://muse.ai/favicon.ico", moved?.favicon)
        assertNull(moved?.groupId); assertEquals(pos, s.tabs.indexOf(t))
        assertNull(s.setTabProfile(t.id, "inexistente"))
        // persistência aba-perfil + ícones
        val back = Store.fromJson(s.toJson())
        assertEquals(contas[1].id, back.tab(t.id)?.profileId)
        assertEquals("https://muse.ai/favicon.ico", back.tab(t.id)?.favicon)
    }
    @Test fun iconeAvatarMuse() {
        val avatar = AvatarCandidate("https://cdn.example/avatar-mira.png", "Mirajane avatar",
            "", 48, 48, 256, inHeader = true, rounded = true)
        val logo = AvatarCandidate("https://muse.ai/logo.png", "logo", "", 32, 32, 64)
        assertEquals(avatar.src, Store.chooseAvatarCandidate(listOf(logo, avatar), "https://muse.ai/chat"))
        assertNull(Store.chooseAvatarCandidate(listOf(avatar), "https://example.com/"))
        assertNull(Store.chooseAvatarCandidate(listOf(logo), "https://muse.ai/"))
        assertTrue(Store.isMuseUrl("https://app.muse.ai/x"))
        assertFalse(Store.isMuseUrl("https://muse.ai.evil.com/x"))
        assertNull(Store.sanitizeIconUrl("javascript:alert(1)"))
        assertNull(Store.sanitizeIconUrl("blob:https://muse.ai/x"))
        val s = Store(); val p = s.createProfile("A", 0); val t = s.newTab(p.id)
        t.favicon = "https://muse.ai/favicon.ico"; t.icon = avatar.src
        assertEquals(avatar.src, s.tabIcon(t))
        t.icon = null; assertEquals("https://muse.ai/favicon.ico", s.tabIcon(t))
    }
    @Test fun nomeDePerfilUnico() {
        val s = Store(); s.createProfile("Principal", 0)
        assertEquals("1", s.createProfile("1", 0).name)
        assertEquals("2", s.createProfile("2", 0).name)
        assertEquals("3", s.createProfile("2", 0).name) // 2 existe -> próximo livre
        assertEquals("4", s.createProfile("2", 0).name)
        assertEquals("Muse 2", s.createProfile("Muse 2", 0).name)
        assertEquals("Muse 3", s.createProfile("  Muse   2 ", 0).name)
        assertEquals("Novo perfil", s.createProfile("Novo perfil", 0).name)
        assertEquals("Novo perfil (2)", s.createProfile("Novo perfil", 0).name)
        val one = s.profiles.first { it.name == "1" }
        assertEquals("5", s.renameProfile(one.id, "2")?.name) // renomear numera
        assertEquals("5", s.renameProfile(one.id, "5")?.name) // próprio nome fica
        assertEquals(s.profiles.size, s.profiles.map { it.name.lowercase() }.toSet().size)
        // duplicados antigos vindos do disco renomeiam na abertura, sem apagar ninguém
        val raw = Store.fromJson(s.toJson())
        raw.profiles[1].name = "2"; raw.profiles[2].name = "2"
        val idsBefore = raw.profiles.map { it.id }
        val legacy = Store.fromJson(raw.toJson())
        assertEquals(idsBefore, legacy.profiles.map { it.id }) // ninguém apagado
        assertEquals(1, legacy.profiles.count { it.name == "2" })
        assertEquals(legacy.profiles.size, legacy.profiles.map { it.name.lowercase() }.toSet().size)
        assertEquals("6", legacy.createProfile("2", 0).name) // 2,3,4,5 já existem
    }
    @Test fun configuracoes0311() {
        val s = Store(); val p = s.createProfile("A", 0); s.newTab(p.id)
        s.settings.theme = "light"; s.settings.fontScale = 115
        s.settings.searchEngine = "google"; s.settings.blockThirdPartyCookies = true
        val back = Store.fromJson(s.toJson())
        assertEquals("light", back.settings.theme); assertEquals(115, back.settings.fontScale)
        assertEquals("google", back.settings.searchEngine)
        assertTrue(back.settings.blockThirdPartyCookies); assertTrue(back.settings.blockTrackers)
        // valores inválidos do disco voltam ao padrão, sem quebrar
        val raw = Store.fromJson(s.toJson().replace("\"light\"", "\"neon\""))
        assertEquals("dark", raw.settings.theme)
        assertTrue(Store.normalizeUrl("orion navegador", "google")
            .startsWith("https://www.google.com/search?q="))
        assertTrue(Store.normalizeUrl("orion navegador", "bing")
            .startsWith("https://www.bing.com/search?q="))
        assertTrue(Store.isTrackerHost("www.google-analytics.com"))
        assertTrue(Store.isTrackerHost("connect.facebook.net"))
        assertFalse(Store.isTrackerHost("muse.ai")); assertFalse(Store.isTrackerHost(null))
        assertTrue(Store.isNewer("v0.3.11", "0.3.1")); assertFalse(Store.isNewer("v0.3.11", "0.3.11"))
    }
    @Test fun fecharPerfilMantemDados() {
        val s = Store(); val a = s.createProfile("A", 0); val b = s.createProfile("B", 0)
        s.newTab(a.id, "https://a.com"); s.addFavorite(a.id, "A", "https://a.com")
        val tb = s.newTab(b.id, "https://b.com")
        val removed = s.closeProfileTabs(a.id)
        assertEquals(1, removed.size); assertEquals(1, s.tabs.size)
        assertEquals(2, s.profiles.size) // perfil continua, só fechou
        assertEquals(1, s.favorites[a.id]?.size)
        assertEquals(tb.id, s.activeTabId)
    }
    @Test fun excluirPerfilLimpaAbas() {
        val s = Store(); val p = s.createProfile("A", 0); s.newTab(p.id)
        s.deleteProfile(p.id); assertEquals(0, s.tabs.size)
    }

    @Test fun fecharUltimaAbaNaoFechaApp() {
        val s = Store(); val p = s.createProfile("Principal", 0x7C3AED)
        val t = s.newTab(p.id, "https://example.com")
        val active = s.closeTabEnsuringTab(t.id) // última aba: abre nova guia
        assertEquals(1, s.tabs.size)
        assertEquals(Store.HOME, active.url)
        assertEquals(p.id, active.profileId)
        assertEquals(active.id, s.activeTabId)
        // recentes registrou a fechada
        assertEquals(1, s.closedTabs.size)
        assertEquals("https://example.com", s.closedTabs[0].url)
    }
    @Test fun fecharPerfilNaoFechaAppEMantemDados() {
        val s = Store(); val a = s.createProfile("A", 0); val b = s.createProfile("B", 0)
        s.newTab(a.id, "https://a.com"); s.addFavorite(a.id, "A", "https://a.com")
        val (removed, active) = s.closeProfileTabsEnsuringTab(a.id)
        assertEquals(1, removed.size)
        assertEquals(b.id, active.profileId) // nova guia no outro perfil
        assertEquals(1, s.tabs.size)
        assertEquals(2, s.profiles.size)
        assertEquals(1, s.favorites[a.id]?.size)
        // único perfil: fecha e reabre nova guia nele mesmo, sem esvaziar
        val s2 = Store(); val only = s2.createProfile("Só", 0)
        s2.newTab(only.id, "https://x.com")
        val (_, active2) = s2.closeProfileTabsEnsuringTab(only.id)
        assertEquals(only.id, active2.profileId); assertEquals(Store.HOME, active2.url)
    }
    @Test fun abaPrivadaNaoPersisteNemEntraEmRecentes() {
        val s = Store(); val p = s.createProfile("A", 0)
        s.newTab(p.id, "https://normal.com")
        val priv = s.newTab(p.id, "https://secreto.com", isPrivate = true)
        val json = s.toJson()
        assertFalse(json.contains("secreto.com"))
        val back = Store.fromJson(json)
        assertEquals(1, back.tabs.size)
        assertFalse(back.tabs[0].isPrivate)
        s.closeTabEnsuringTab(priv.id)
        assertTrue(s.closedTabs.none { it.url.contains("secreto") })
        assertEquals(1, s.tabs.size)
    }
    @Test fun atalhosLeituraNotasERecentes() {
        val s = Store(); val p = s.createProfile("A", 0)
        assertTrue(s.shortcuts[p.id]!!.isNotEmpty()) // grade padrão
        assertTrue(s.addShortcut(p.id, "Exemplo", "example.com"))
        assertFalse(s.addShortcut(p.id, "Ruim", ""))
        s.removeShortcut(p.id, "https://example.com")
        assertTrue(s.shortcuts[p.id]!!.none { it.url == "https://example.com" })
        s.addToReadingList(p.id, "Artigo", "https://example.com/artigo")
        s.addNote(p.id, "lembrar disso")
        val t = s.newTab(p.id, "https://example.com/pagina")
        s.closeTab(t.id)
        val back = Store.fromJson(s.toJson())
        assertEquals(1, back.readingList[p.id]?.size)
        assertEquals("lembrar disso", back.notes[p.id]?.first()?.text)
        assertEquals("https://example.com/pagina", back.closedTabs.first().url)
        assertTrue(back.shortcuts[p.id]!!.isNotEmpty())
    }
    @Test fun corDePerfilSempreOpaca() {
        val s = Store()
        val p = s.createProfile("A", 0x7C3AED) // sem alfa na entrada
        assertEquals(-16777216, p.color and -16777216)
        val back = Store.fromJson(s.toJson())
        assertEquals(-16777216, back.profiles[0].color and -16777216)
    }
    @Test fun atalhosPadraoRemovidosSoOrionMusic() {
        val s = Store(); val p = s.createProfile("A", 0)
        assertEquals(listOf("Orion Music"), s.shortcuts[p.id]!!.map { it.title })
        // migração: estado antigo com os 6 atalhos padrão perde os 6, ganha o Music
        val old = Store(); val op = old.createProfile("A", 0)
        old.shortcuts[op.id] = old.legacyDefaultShortcuts().toMutableList()
        val back = Store.fromJson(old.toJson())
        assertEquals(listOf(Store.MUSIC_URL), back.shortcuts[op.id]!!.map { it.url })
    }
    @Test fun nomeDaIaNaAbaClaude() {
        assertEquals("Mirajane", Store.assistantNameFromTitle("Conversa — Mirajane", "https://muse.ai/chat"))
        assertEquals("Freya", Store.assistantNameFromTitle("Conversa — Freya", "https://muse.ai/"))
        assertEquals(null, Store.assistantNameFromTitle("Conversa — Mirajane", "https://example.com"))
        val s = Store(); val p = s.createProfile("A", 0)
        val tab = s.newTab(p.id, "https://muse.ai"); tab.assistantName = "Mirajane"
        assertEquals("Mirajane", Store.tabDisplayTitle(tab))
        val back = Store.fromJson(s.toJson())
        assertEquals("Mirajane", back.tabs[0].assistantName)
        s.setTabProfile(tab.id, s.createProfile("B", 0).id)
        assertEquals(null, tab.assistantName) // outra conta, outro nome
    }
    @Test fun nomeDoAgenteDoCabecalho0315() {
        // Título genérico nunca vira nome nem título da aba.
        assertEquals(null, Store.assistantNameFromTitle(
            "Your Personal AI Agent from Meta", "https://muse.ai/"))
        assertEquals(null, Store.assistantNameFromTitle(
            "Muse — Your Personal AI Agent from Meta", "https://muse.ai/"))
        assertEquals("Freya", Store.assistantNameFromTitle(
            "Freya — Muse", "https://muse.ai/"))
        // Candidatos do cabeçalho: genéricos/UI fora, nome do agente fica.
        assertEquals("Mirajane", Store.chooseAssistantName(
            listOf("Mensagem", "Your Personal AI Agent from Meta", "Mirajane"),
            "https://muse.ai/"))
        assertEquals("Freya", Store.chooseAssistantName(
            listOf("Freya"), "https://muse.ai/"))
        assertEquals(null, Store.chooseAssistantName(
            listOf("Muse", "Menu", "Buscar"), "https://muse.ai/"))
        assertEquals(null, Store.sanitizeAssistantName("Nome Muito Longo Demais Para Ser Agente"))
        // Sem nome coletado ainda: aba mostra "Muse", não o título genérico.
        val s = Store(); val p = s.createProfile("A", 0)
        val tab = s.newTab(p.id, "https://muse.ai")
        tab.title = "Your Personal AI Agent from Meta"
        assertEquals("Muse", Store.tabDisplayTitle(tab))
        tab.assistantName = "Mirajane"
        assertEquals("Mirajane", Store.tabDisplayTitle(tab))
        assertTrue(Store.isNewer("v0.3.15", "0.3.14"))
    }
    @Test fun configuracoes0313() {
        val s = Store(); s.createProfile("A", 0)
        s.settings.warpOnStart = true
        assertTrue(Store.fromJson(s.toJson()).settings.warpOnStart)
        assertTrue(Store.isNewer("v0.3.13", "0.3.12"))
    }
    @Test fun configuracoes0312() {
        val s = Store(); s.createProfile("A", 0)
        s.settings.showShortcuts = false; s.settings.pinExtensions = false
        val back = Store.fromJson(s.toJson())
        assertFalse(back.settings.showShortcuts)
        assertFalse(back.settings.pinExtensions)
        assertTrue(Store.isNewer("v0.3.12", "0.3.11"))
    }
}

class PrivacyTest {
    @Test fun escudoLigadoPorPadrao() {
        val st = Settings()
        assertTrue(st.blockTrackers); assertTrue(st.blockThirdPartyCookies)
        assertTrue(st.upgradeHttps); assertTrue(st.stripTrackingParams)
        assertTrue(st.globalPrivacyControl); assertTrue(st.antiFingerprint)
        assertTrue(st.hideCookiePopups)
    }
    @Test fun bloqueioAnuncioRastreadorTerceiro() {
        assertTrue(Store.shouldBlock("pagead2.googlesyndication.com", "noticias.com", true, false))
        assertTrue(Store.shouldBlock("www.google-analytics.com", "loja.com", true, false))
        assertTrue(Store.shouldBlock("connect.facebook.net", "blog.com", true, false))
        // próprio site nunca bloqueia; escudo desligado/exceção não bloqueia
        assertFalse(Store.shouldBlock("noticias.com", "noticias.com", true, false))
        assertFalse(Store.shouldBlock("cdn.noticias.com", "noticias.com", true, false))
        assertFalse(Store.shouldBlock("doubleclick.net", "noticias.com", false, false))
        assertFalse(Store.shouldBlock("doubleclick.net", "noticias.com", true, true))
        assertFalse(Store.shouldBlock("cdn.example.com", "noticias.com", true, false))
    }
    @Test fun limparParametrosDeRastreamento() {
        assertEquals("https://loja.com/p?id=9",
            Store.stripTrackingParams("https://loja.com/p?utm_source=x&id=9&fbclid=abc"))
        assertEquals("https://loja.com/p#fim",
            Store.stripTrackingParams("https://loja.com/p?gclid=1&utm_medium=m#fim"))
        assertEquals("https://loja.com/p?a=1&b=2",
            Store.stripTrackingParams("https://loja.com/p?a=1&b=2"))
    }
    @Test fun forcarHttpsMenosRedeLocal() {
        assertEquals("https://example.com/x", Store.upgradeToHttps("http://example.com/x"))
        assertEquals("http://127.0.0.1:8973/", Store.upgradeToHttps("http://127.0.0.1:8973/"))
        assertEquals("http://192.168.0.1/", Store.upgradeToHttps("http://192.168.0.1/"))
        assertEquals("http://localhost:8080/", Store.upgradeToHttps("http://localhost:8080/"))
    }
    @Test fun gpcECabecalhos() {
        assertEquals("1", Store.privacyHeaders(Settings())["Sec-GPC"])
        assertTrue(Store.privacyHeaders(Settings(globalPrivacyControl = false)).isEmpty())
        assertTrue(Store.FINGERPRINT_JS.contains("globalPrivacyControl"))
        assertTrue(Store.COOKIE_POPUP_JS.contains("recusar"))
    }
    @Test fun excecaoPorSitePersiste() {
        val s = Store(); s.createProfile("P", 0)
        s.setShieldOffFor("www.Exemplo.com", true)
        assertTrue(s.isShieldOffFor("exemplo.com"))
        val back = Store.fromJson(s.toJson())
        assertTrue(back.isShieldOffFor("exemplo.com"))
        back.setShieldOffFor("exemplo.com", false)
        assertFalse(back.isShieldOffFor("exemplo.com"))
    }
    @Test fun limparTudoMantemPerfilEFavorito() {
        val s = Store(); val p = s.createProfile("P", 0)
        s.newTab(p.id, "https://a.com"); s.newTab(p.id, "https://b.com")
        s.addFavorite(p.id, "A", "https://a.com")
        s.addHistory(p.id, "A", "https://a.com")
        val removed = s.clearAllBrowsingData()
        assertEquals(2, removed.size); assertEquals(1, s.tabs.size)
        assertEquals(Store.HOME, s.tabs[0].url)
        assertEquals(0, s.history[p.id]?.size); assertEquals(1, s.favorites[p.id]?.size)
        assertEquals(1, s.profiles.size)
    }
    @Test fun apagarHistoricoDeUmSite() {
        val s = Store(); val p = s.createProfile("P", 0)
        s.addHistory(p.id, "A", "https://loja.com/1")
        s.addHistory(p.id, "B", "https://outra.com/2")
        assertEquals(1, s.removeHistoryHost(p.id, "loja.com"))
        assertEquals(1, s.history[p.id]?.size)
    }
    @Test fun configuracoesPrivacidadePersistem() {
        val s = Store(); s.createProfile("P", 0)
        s.settings.upgradeHttps = false; s.settings.hideCookiePopups = false
        val back = Store.fromJson(s.toJson())
        assertFalse(back.settings.upgradeHttps); assertFalse(back.settings.hideCookiePopups)
        assertTrue(back.settings.blockTrackers)
    }
}
