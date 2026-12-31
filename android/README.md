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
- Extensões do Chrome não instalam no WebView do Android; o painel Extensões pesquisa na
  Chrome Web Store e abre a página, sem prometer instalação.
- Atualização do app Android é assistida: o menu verifica a release e abre a página para baixar o APK
  (instalação silenciosa no Android exige loja ou permissão especial — fora desta versão).
- APK distribuído é **release assinada com chave própria estável** (secrets `ANDROID_KEYSTORE_*`);
  APK debug do Actions tem assinatura efêmera e **não atualiza por cima** — só para teste.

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

## v0.3.12 — interface refeita, padrão original Orion

Correções dos prints do Daniel na 0.3.11: interface não sobrepõe mais a barra
de status (insets do sistema tratados), textos e botões em tamanhos normais
(sem maiúsculas forçadas nem largura gigante), ícone do app é o emblema
oficial do Orion Navegador em todos os tamanhos (mipmaps e ícone adaptativo),
× dentro da aba fechando só a aba — fechar a última abre nova guia e nunca
fecha o aplicativo; fechar perfil é ação separada, com confirmação, e também
nunca fecha o app.

Layout próprio da família Orion (roxo/laranja, ícones vetoriais próprios):
abas no topo com favicon/avatar, título, ponto da cor do perfil e ×; barra de
endereço com escudo de privacidade, recarregar, extensões e menu; barra
inferior com painéis (perfis e serviços Orion), voltar, início, avançar e
contador de abas. Menu principal só com itens funcionais: nova aba, nova aba
privada (sessão efêmera isolada via ProfileStore, apagada ao fechar, fora do
histórico/favoritos/recentes e sem persistir no disco; sem multi-profile no
aparelho, o app avisa em vez de fingir), perfis e serviços, pilha de abas
(grupos), abas recentes (fechadas), favoritos, histórico, lista de leitura,
notas por perfil, downloads, extensões, definir como navegador padrão,
configurações e sobre. Página inicial Orion com busca, grade de atalhos
editável (Personalizar/Adicionar), favoritos e recentes; aba privada tem
página inicial própria, sem favoritos/recentes.

## Referências e créditos

Produção Orion é padrão original nosso: identidade, cores, ícones e layout
próprios, sem cópia de outro aplicativo. Como referência de boas práticas de
navegação móvel (abas no topo, menu com ações do navegador, página inicial
com busca e atalhos, barra inferior), foi observado o **Vivaldi Android** —
inspiração de organização apenas, sem cópia de código, ícones, textos ou
marca. Motor de navegação: Chromium via Android System WebView; isolamento
de perfis: `androidx.webkit` (ProfileStore), do Android Open Source Project.
Criador: Daniel (Munhrar). Código aberto e livre sob licença MIT.

## v0.3.13 — assinatura estável e isolamento de verdade

**Causa do erro ao instalar por cima (0.3.12):** o workflow gerava
`assembleDebug` sem `signingConfig`; cada runner do GitHub Actions cria uma
chave debug nova, então cada APK tinha assinatura diferente e o Android
recusava a atualização (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`) — não era
`versionCode` (12, crescente) nem `applicationId` (`com.orion.navegador`).

**Correção:** `signingConfig` própria lida de variáveis de ambiente; o
workflow decodifica o secret `ANDROID_KEYSTORE_BASE64` e gera
`assembleRelease` assinado sempre com a mesma chave. Secrets a cadastrar
**uma vez** em Settings → Secrets and variables → Actions:
`ANDROID_KEYSTORE_BASE64` (arquivo `.jks` em base64),
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
A keystore nunca entra no repositório; guarde o arquivo e as senhas fora
dele (perder a chave = nunca mais atualizar por cima). Sem os secrets, o
workflow gera APK debug de teste e avisa no resumo — não distribuir.
**Primeira versão assinada:** não atualiza sobre a 0.3.12 debug; desinstalar
a antiga uma vez (apaga dados/logins do app) e instalar a nova. Daí em
diante, atualiza por cima preservando tudo.

Também nesta versão, itens pedidos pelo Daniel:
- Atalhos padrão da página inicial removidos (Muse/Google/YouTube/GitHub/
  WhatsApp/Wikipedia), inclusive na migração de quem já tinha; fica só o
  **Orion Music** (identidade Orion) como atalho e no menu/painéis.
- Botão **Cloudflare WARP** no menu e opção de abrir o WARP ao iniciar
  (Configurações): WARP é VPN do sistema e roda no app oficial; o Orion
  abre esse app, sem embutir nada.
- Aba Muse identificada pelo **nome da IA no título** (Mirajane, Freya…),
  coletado do título da página da conta.
- **Isolamento de perfil reforçado:** `setProfile` é conferido depois de
  aplicar; se o WebView não isolar, a aba de outro perfil/privada não
  carrega no login compartilhado (aviso local em vez de herdar a conta).
  Abrir Muse de novo no mesmo perfil oferece **perfil novo isolado**
  (menu: "Nova conta Muse (perfil novo)"), que é como manter várias
  contas Muse num navegador só.
