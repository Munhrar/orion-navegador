# Orion Navegador — Plano do projeto

Data: 31/12/2026. Autor do projeto: Daniel. Plano montado pela Mirajane a pedido dele.

## 1. O problema que ele resolve
Daniel usa 5 contas Muse no telefone e precisou instalar 5 navegadores diferentes, porque os navegadores atuais não oferecem perfis de verdade (login/cookies isolados com troca rápida) no Android. O Orion Navegador unifica isso: **perfis sem limite**, cada um com login, cookies, histórico e configurações próprios, num único app — e traz os projetos Orion integrados de forma leve, sem instalar cada aplicativo separado.

## 2. Referências estudadas (o melhor de cada um)
- **Brave:** bloqueio de rastreadores/anúncios nativo, privacidade por padrão.
- **Opera:** barra lateral de apps, economia de dados, visual.
- **Firefox:** containers (isolamento por contexto), extensões, código aberto.
- **Chrome:** velocidade, compatibilidade, sincronização.
- **Edge:** abas verticais, coleções, eficiência de memória (abas dormentes).
- **Vivaldi:** personalização profunda, painéis laterais, organização de abas — referência mais próxima do Orion.
- **Zen/Floorp (base Firefox):** espaços de trabalho e perfis bem resolvidos.
- **Ungoogled Chromium/Thorium:** Chromium limpo e rápido.

## 3. Decisão de arquitetura (a mais importante)
**Não fazer fork completo do Chromium.** Manter um fork exige rebases a cada versão (ciclo de ~2 semanas), máquinas de build pesadas (100 GB+ de disco, 16–64 GB RAM) e equipe dedicada a correções de segurança — inviável para um desenvolvedor solo e perigoso se atrasar (falhas públicas sem correção). Fontes: Vivaldi (processo de manutenção de fork) e guias de manutenção de forks Chromium.

**Caminho escolhido: motor Chromium embutido, app próprio.**
- **Desktop (Windows/Linux): Electron** — mesmo stack dos outros Orions e do Merlin. Perfis via **session partitions** (`persist:perfil-<id>`): cada perfil tem cookies, localStorage, IndexedDB, cache e service workers isolados pelo próprio motor. Abas via `WebContentsView`, uma por aba, carregamento preguiçoso (só cria a view ao abrir a aba).
- **Android: WebView do sistema com multi-profile** (`androidx.webkit` ProfileStore/Profile — API oficial do Google: perfis nomeados, cada um com cookies/armazenamento próprios) quando o aparelho suportar; detecção em tempo de execução e aviso claro quando não suportar. Alternativa avaliada: GeckoView (motor Firefox, perfis por diretório, como o WebLibre faz), que aumenta o tamanho do app e muda o motor — fica como plano B se o WebView do Moto G35 não suportar multi-profile.
- **Núcleo compartilhado:** modelo de dados (perfis, abas, favoritos, histórico, configurações) em formato único (JSON/SQLite), para desktop e Android falarem a mesma língua e sincronização futura ser possível.

## 4. Skills do pacote da Freya aplicadas
Instaladas 65 skills (19 novas; total 66). Úteis diretas para este projeto:
- **codigo-minimo** — escada antes de escrever: reusar o que já existe nos Orions, dependência nova só com ganho claro. Regra do projeto enxuto.
- **interrogatorio-de-plano** — decisões caras interrogadas antes de construir (este plano já nasceu assim).
- **engenharia-reversa-produto** — estudar Brave/Vivaldi/Opera por navegação pública e prints, sem copiar código/design/marca.
- **acessibilidade-design + polimento-interface + ui-sem-cara-de-ia + principios-ux-animacao** — interface legível no Moto G35, contraste medido, estados vazio/erro/carregando, sem visual genérico.
- **pesquisa_com_fontes / pesquisa-ultimos-30-dias** — fontes confiáveis para decisões técnicas.
- **verify_export_before_presenting** — conferir instalador/versão antes de anunciar pronta.
- **ferramenta_html_local** — os painéis Orion reaproveitam o padrão HTML leve já dominado.
Nenhuma skill do pacote trata de navegador/Chromium diretamente — a parte técnica veio de fontes externas oficiais (Electron, Android Developers) e referências públicas (Vivaldi, projetos open source de navegador multi-conta em Electron).

## 5. Funcionalidades por fase

### Fase 0 — Prova de conceito (desktop)
- Janela com barra de perfis (criar, renomear, cor/ícone, excluir), abas por perfil, barra de endereço, voltar/avançar/recarregar.
- Teste de aceitação: 5 perfis logados em 5 contas do mesmo site ao mesmo tempo, sem vazar login entre eles; fechar e reabrir mantém os logins.
- Critério de parada: se o isolamento falhar, não avançar — é o coração do produto.

### Fase 1 — Navegador utilizável (desktop)
- Favoritos, histórico por perfil, downloads, busca na página, zoom, tela cheia.
- Bloqueio básico de rastreadores (listas públicas, ex.: EasyList) ligado por padrão, desligável por perfil.
- Abas dormentes (descartar view de aba inativa para economizar RAM — lição do Edge).
- Atalhos de teclado, restaurar sessão, página inicial/ nova aba com identidade Orion.
- Autoatualização silenciosa reaproveitando o sistema já feito no Merlin Driver.
- Instaladores Windows (.exe/.msi) e Linux (AppImage/.deb) pelo GitHub Actions em 1 clique, como no Merlin.

### Fase 2 — Painéis Orion integrados
- Barra lateral (lição do Opera/Vivaldi) com os projetos Orion como painéis leves: Player, Email, Merlin, PDF Edit etc. — carregam só ao abrir, sem instalar apps separados.
- Cada painel roda isolado (view própria, sem acesso ao perfil de navegação), para um painel com defeito não derrubar o navegador.

### Fase 3 — Android (a dor original)
- App Android com seletor de perfis, abas por perfil, usando multi-profile do WebView.
- Teste no Moto G35 do Daniel: 5 perfis, 5 contas Muse, troca rápida, logins persistem.
- Se o WebView do aparelho não suportar multi-profile: avaliar GeckoView (app maior, motor Firefox) antes de prometer.

### Fase 4 — Refinos (só com uso real pedindo)
- Sincronização de perfis/favoritos entre PC e telefone (exige servidor/conta — decisão separada, com custo).
- Extensões: Electron suporta parte das extensões do Chrome, com limitações conhecidas — prometer só o que testar.
- Gerenciador de senhas próprio: **fora do escopo inicial** (segurança crítica; usar o do sistema/conta por perfil).

## 6. Riscos e como o plano se protege
- **Segurança do motor:** atualizações do Chromium chegam via novas versões do Electron/WebView — manter o app atualizado é obrigatório; autoatualização desde a Fase 1.
- **Sites que bloqueiam WebView/Electron** (login Google, bancos): alguns serviços recusam navegador embutido. Mitigação: user-agent de navegador comum e abertura externa opcional por site; testar cedo com Muse, Google e YouTube.
- **DRM (Netflix etc.):** Widevine em Electron exige licença/componente próprio — fora do escopo inicial, avisar na interface.
- **Peso:** Electron é pesado (~100 MB+). Mitigação: abas preguiçosas/dormentes, painéis sob demanda, nada de dependência sem ganho (codigo-minimo).
- **Escopo crescer sem fim:** cada fase só começa com a anterior aceita pelo Daniel; funcionalidade nova entra na lista, não no código, até a fase dela.

## 7. Organização do repositório (proposta)
```
orion-navegador/
  src/main/        processo principal (perfis, abas, downloads, atualizações)
  src/renderer/    interface (barra de perfis, abas, painéis)
  src/shared/      modelo de dados compartilhado desktop/Android
  android/         app Android (Fase 3)
  docs/            decisões e este plano
  scripts/         testes e build
```
Licença e nome: Orion Navegador, identidade visual Orion (emblema padrão). Nada de código, design ou marca copiados dos navegadores de referência — só conceitos, com créditos quando aplicável.

## 8. Fontes consultadas
- Electron — session partitions e WebContentsView (documentação e análises técnicas públicas; projetos open source multi-conta em Electron confirmam o padrão `persist:<id>`).
- Android Developers — androidx.webkit multi-profile (ProfileStore/Profile, cookies isolados por perfil).
- Vivaldi — relato do mantenedor sobre o custo de manter um fork do Chromium.
- Guias públicos de manutenção de forks Chromium (ciclo de versões e segurança).

## 9. Próximo passo sugerido
Fase 0: protótipo desktop mínimo com perfis isolados, para o Daniel testar com as 5 contas. Só depois de aprovado, Fase 1.

## 10. Adendo 31/12/2026 — pedido do Daniel
Entram no escopo: **loja de extensões** (instalar extensões do Chrome compatíveis, por perfil), **sincronização com conta** (perfis/favoritos/histórico entre PC e telefone; exige conta e servidor — decisão de custo separada) e **gerenciador de senhas** próprio (criptografado, por perfil, com senha mestra). Ordem sugerida: extensões na Fase 1, senhas na Fase 2, sincronização junto do Android (Fase 3).
**DRM de streaming (Widevine):** necessário só para serviços como Netflix/Disney+/Prime Video em qualidade normal; sem ele, esses sites recusam ou limitam a qualidade. Widevine em app próprio exige licença do Google e componente certificado — não é só código. YouTube e a maioria dos vídeos funcionam sem DRM. Decisão pendente do Daniel: buscar licença Widevine ou deixar streaming protegido para abrir no navegador padrão.
Decisão do Daniel (31/12/2026): sincronização pela **opção 2** — meio próprio do usuário (Google Drive ou Telegram, como no Merlin), sem servidor novo e sem custo mensal. Dados sincronizados criptografados antes de sair do aparelho.
Decisão do Daniel (31/12/2026): buscar Widevine. Caminho encontrado: **castLabs Electron for Content Security (ECS)** — fork do Electron com CDM Widevine, substituto direto; assinatura de produção pelo serviço **EVS da castLabs, gratuito com cadastro** (dispensa acordo direto com o Google). Cadastro EVS usa e-mail do Daniel — fazer com ele na Fase 1, nunca senha pelo chat. Linux sem VMP (streaming pode limitar); Windows/macOS com assinatura EVS.
Cadastro EVS concluído pelo Daniel em 31/12/2026 (conta orion-navegador, e-mail confirmado). Assinatura VMP de produção disponível para a Fase 1.

## 11. Estado da Fase 1 (31/12/2026, v0.2.0)
Produzida: favoritos/histórico/downloads/busca/zoom/abas dormentes/nova aba Orion, bloqueio básico de rastreadores por perfil, extensões por perfil (Web Store por URL/ID e .crx/.zip local, compatibilidade parcial avisada), menus originais Orion (principal ☰, app, contexto de página/aba/perfil; fixar/duplicar/fechar outras/mover de perfil, imprimir, tela cheia, salvar página), barra lateral de painéis sob demanda em view isolada.
Atualização silenciosa implementada de verdade (padrão Merlin): menu Sobre/Verificar/Atualizar agora, verificação a cada 30 min, download em segundo plano com tamanho+SHA-256, aviso com adiar 1h, instalação silenciosa preservando perfis/logins, reabertura; fonte GitHub Releases configurável em REPO (src/main/updater.js), repositório ainda não publicado. .deb/macOS com instalação assistida.
Motor: dependência trocada para castLabs ECS v45.5.0+wvcus (GitHub, fora do registro npm) com components.whenReady() protegido; binário ECS não executado neste ambiente (smoke com Electron comum), validar Widevine no PC do Daniel. Assinatura EVS de produção no build Windows.
Testes: 21/21 de lógica pura + smoke headless. Nada publicado no GitHub.


## 11. Android adiantado (31/12/2026, pedido do Daniel)
Fase 3 iniciada em paralelo: app em `android/` (Kotlin leve, minSdk 21 = Android 5.0+),
perfis ilimitados via ProfileStore com detecção em runtime e fallback com aviso quando o
WebView do aparelho não suporta multi-profile. Matriz de compatibilidade e limitações em
`android/README.md`. APK gerado pelo workflow `build-android.yml` (artefato ou anexo da
release como `OrionNavegador-android.apk`) — é esse o link para o celular do Daniel.

Decisão do Daniel (31/12/2026): abas agrupáveis estilo Vivaldi (conceito, desenho original Orion) no desktop e no Android — grupos com nome/cor por perfil, recolher/expandir, fechar grupo, arrastar aba para o grupo e abas verticais opcionais no desktop. Implementado na cópia `orion-navegador-abas/` para fundir após o lançamento.

## Adendo v0.3.1 (correção de reabertura pós-atualização e atalhos) / v0.3.0 — aba com perfil próprio (2026-12-31)

Pedido do Daniel: 10 abas com 10 logins diferentes lado a lado, como um
navegador em cada aba. Implementado desktop e Android:

- Cada aba guarda `profileId`; a barra mostra abas de todos os perfis juntas
  (ordem global), com cor/nome do perfil em cada aba. Desktop: view na
  `session partition` do perfil da aba. Android: WebView no `ProfileStore`
  do perfil da aba.
- Nova aba nasce no perfil da aba ativa; menu da aba troca o perfil dela
  (descarta a view/WebView e recarrega na nova sessão, avatar limpo) e abre
  nova aba em outro perfil. Grupos continuam por perfil.
- Ícone da aba: favicon do site; em muse.ai, coleta genérica e segura do
  avatar da assistente no DOM da página carregada (só metadados de `img`,
  pontuação por alt/classe/tamanho/formato, só https/data:image), com
  reconferência periódica e fallback para favicon. Nada é enviado para fora.

- Próxima atualização Android (pedido Daniel 2026-12-31): remover atalhos padrão da página inicial (Muse/Google/YouTube/GitHub/WhatsApp/Wikipedia). Não remover agora.
- Próxima atualização: botão/atalho para ligar o Cloudflare WARP ao abrir o Orion (WARP é VPN do sistema, não embutir sem permissão da Cloudflare). Pedido Daniel 2026-12-31.
- Aba Muse identificada pelo nome da IA no título (ex.: Mirajane, Freya), coletado do avatar/nome da assistente da conta. Pedido Daniel 2026-12-31.
- Próxima atualização: Orion Music como atalho na página inicial (ícone próprio) e no menu/painéis. Pedido Daniel 2026-12-31.
- CORRIGIR Android: perfil não separou no teste real (segunda aba muse.ai abriu chat já logado). Isolamento de perfil/aba é o extra principal. Relato Daniel 2026-12-31.
- 0.3.13 Android preparada (31/12/2026): assinatura estável via secrets ANDROID_KEYSTORE_* (causa do erro de atualizar por cima: chave debug efêmera do Actions), atalhos padrão removidos, Orion Music atalho+menu, botão WARP, nome da IA na aba Muse, isolamento de perfil conferido + oferta de perfil novo para outra conta Muse. Falta cadastrar secrets no GitHub e publicar.
- Privacidade estilo Brave (pesquisa 2026-12-31): implementar no Orion o que Brave Android tem e Vivaldi não/mais fraco: bloqueio anúncios/rastreadores ligado por padrão com listas, fingerprinting, upgrade HTTPS, remover parâmetros de rastreamento, GPC, apagar dados de um site (shred), bloqueio de scripts/elementos por site, escudo por site. Identidade Orion, créditos no Sobre/GitHub.
- DuckDuckGo (pesquisa 2026-12-31): botão fogo limpar tudo num toque, bloquear rastreadores antes de carregar, forçar HTTPS, GPC, esconder pop-up de cookies, nota de privacidade por site. E-mail @duck e proteção em outros apps dependem de serviço/VPN deles, não embutir. Implementar o viável no padrão Orion com créditos.
- 0.3.14 Android preparada (31/12/2026, sem publicar): privacidade por padrão — bloqueio anúncios/rastreadores ligado (lista embutida, shouldInterceptRequest, contador no escudo, exceção por site), cookies de terceiros bloqueados, forçar HTTPS (rede local fora, fallback http), remover parâmetros de rastreamento, GPC+DNT, anti-fingerprinting viável no WebView, esconder pop-up de cookies (só recusar), apagar dados de um site, limpar tudo num toque. Créditos Brave/DuckDuckGo/Vivaldi no Sobre e README. E-mail protegido/proteção em outros apps fora (decisão Daniel: só grátis que funciona).
- Corrigir título aba Muse Android: mostrar nome da IA (Freya na 1ª, Mirajane na 2ª no teste de Daniel 2026-12-31), não "Your Personal AI Agent". Coletar nome do cabeçalho da página, não só do title.
- 0.3.15 Android preparada (31/12/2026, sem publicar): seletor de arquivos WebView (onShowFileChooser múltiplo + câmera/galeria FileProvider, cancelar limpa callback) — causa: faltava o método, + do muse.ai morto; permissões câmera/mic/localização com permissão Android real; nome do agente coletado do cabeçalho da página Muse (título genérico rejeitado, fallback "Muse").
- Corrigir Android: ao tocar na barra de endereço, about:blank deve sumir/selecionar tudo, sem deletar manualmente. Relato Daniel 2026-12-31.
- Aba Muse ainda mostra "Muse", não nome do agente (Mirajane visível no cabeçalho). Coleta falhou; investigar seletor/tempo. Print Daniel 2026-12-31 22:03.
- Trocar ícone Orion Music pelo ícone da identidade visual Orion (o atual nota/órbita não agradou). Print Daniel 2026-12-31 22:04.
- Extensões Android: Daniel aprovou, melhorar se puder (ex.: userscripts próprios Orion como alternativa real no WebView). 2026-12-31.
- 0.3.16 desktop (2027-01-01): fechar última aba/único perfil não fecha mais o Orion, abre nova guia (print Daniel). Publicar release desktop.
- 0.4.0 desktop (2027-01-01, versão final incorporando tudo, sem publicar): escudo por site, HTTPS/tracking/GPC ligados, leitor, notas, lista leitura, reabrir aba, PiP, silenciar; Nova conta Muse perfil novo isolado + nome agente no título; menu … layout/design e cores Orion intocados; lateral auto-hide (hover na borda/painel aberto aparece, idle some, botão fixa). Referências Brave/Vivaldi/Opera/DuckDuckGo no README.
