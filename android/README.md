# Orion Navegador — Android

App nativo leve (Kotlin, sem framework de UI) com **perfis ilimitados**: cada perfil com
login/cookies isolados via multi-profile oficial do WebView (`androidx.webkit` ProfileStore),
abas por perfil, favoritos/histórico por perfil, downloads, menu Orion em pt-BR e
verificação de atualização pelas releases do GitHub (`Munhrar/orion-navegador`).

## Compatibilidade por versão do Android

`minSdk 21` — instala do **Android 5.0 em diante**, em qualquer celular. O que muda é o
isolamento de perfis, que depende do **Android System WebView instalado no aparelho**,
detectado em tempo de execução (`WebViewFeature.MULTI_PROFILE`); não existe versão mínima
publicada do WebView para esse recurso — por isso o app testa no aparelho, nunca assume.

| Android | Instala | Perfis isolados (várias contas) | Observação |
|---|---|---|---|
| 5–6 | Sim | Improvável | WebView parou de receber atualizações do Google; app avisa e funciona com login compartilhado |
| 7–9 | Sim | Depende do Chrome/WebView | Quem fornece o WebView é o Chrome; manter Chrome atualizado. Google encerrou atualizações nessas versões |
| 10+ | Sim | **Sim, com WebView atualizado** | Atualizar "Android System WebView" na Play Store se o aviso aparecer |
| Aparelho sem Play Store | Sim | Depende do WebView do fabricante | WebView antigo = aviso + login compartilhado, sem quebrar |

**Fallback sem multi-profile:** o app abre normalmente, mostra aviso claro com botão para
atualizar o WebView, e os perfis continuam existindo (abas/favoritos/histórico separados),
mas compartilham cookies/login. Nada quebra e nenhum dado é apagado.

Outras limitações reais:
- Sites que bloqueiam WebView (alguns logins/bancos) podem recusar; abrir no navegador padrão nesses casos.
- Permissões de câmera/microfone/localização dos sites são negadas por padrão; em
  Configurações > Privacidade dá para ligar "perguntar" (o site pede, você decide).
- Extensões do Chrome não instalam no WebView do Android; o menu Extensões pesquisa na
  Chrome Web Store e abre a página, sem prometer instalação.
- Atualização do app Android é assistida: o menu verifica a release e abre a página para baixar o APK
  (instalação silenciosa no Android exige loja ou permissão especial — fora desta versão).
- APK de debug é instalável para teste; para distribuição ampla, gerar release assinada com chave própria.

## Compilar

Requer JDK 17 e Android SDK (API 35). Sem SDK local, o GitHub Actions gera o APK:
workflow **Build Android (APK)** (`.github/workflows/build-android.yml`), manual ou ao
publicar release — o APK sai como artefato e, em release, é anexado nela como
`OrionNavegador-android.apk` (é esse o link para o celular).

Local, com SDK:
```bash
cd android
gradle testDebugUnitTest
gradle assembleDebug   # app/build/outputs/apk/debug/app-debug.apk
```

## Fontes oficiais
- Android Developers — ProfileStore / multi-profile do androidx.webkit (desde a 1.9.0):
  https://developer.android.com/reference/androidx/webkit/ProfileStore e
  https://developer.android.com/jetpack/androidx/releases/webkit
- androidx.webkit funciona do Android 5 em diante; recurso multi-profile é detectado em
  runtime via `WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)` e lança
  `UnsupportedOperationException` se usado sem suporte — por isso a checagem antes do uso.

## v0.3.0 — aba com perfil próprio

Abas de perfis diferentes lado a lado na mesma barra, cada uma no
`ProfileStore` do seu perfil, com nome/cor do perfil e ícone da aba
(favicon; no Muse, avatar da assistente coletado do DOM, com fallback).
Toque longo na aba: trocar o perfil dela (recarrega na nova sessão) ou
abrir nova aba em outro perfil.

## v0.3.11 — alinhado ao desktop

Mesma versão do desktop (0.3.11, versionCode 11), com o que cabe no Android:
menu ⋮ por categorias com submenu (Guias e janelas, Perfil, Página, Ferramentas,
Configurações direto, Ajuda); × em cada aba e em cada perfil (fecha sem excluir
login/dados; última aba fecha o Orion); Configurações diretas com privacidade
(bloquear rastreadores conhecidos e cookies de terceiros, permissões perguntar/negar,
limpar histórico/cache/cookies, buscador DuckDuckGo/Google/Bing), aparência
(tema escuro/claro/sistema, favoritos/recentes na nova guia), acessibilidade
(zoom de texto 90–125%), início em nova guia, pausar abas inativas e Extensões
(busca na Chrome Web Store, sem instalação no WebView). Serviços Orion com o
ícone correto de cada produto (Merlin Driver com a marca real; PDF Edit e
Currículos reservados). Sobre com o criador Daniel (Munhrar), código aberto e
livre sob licença MIT e links do GitHub.
