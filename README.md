![Orion Navegador](banner.png)

# Orion Navegador

Navegador desktop com **perfis ilimitados e isolados** — cada perfil tem login, cookies, cache, histórico, favoritos e extensões próprios, sem precisar instalar vários navegadores para usar várias contas do mesmo site. Os projetos Orion entram como painéis leves na barra lateral.

Plano completo: [PLANO.md](PLANO.md). Estado atual: **Fase 1 (v0.2.0)**.

## Como rodar

Pré-requisito: Node.js 20+.

```bash
npm install
npm start
```

## O que funciona na Fase 1

- **Perfis ilimitados** com isolamento real pelo motor (session partition `persist:perfil-<id>`): criar, renomear, cor, excluir (apaga os dados do perfil), menu de contexto do perfil. Nome repetido é numerado automaticamente para um nome único (2 → 3 → 4; "Novo perfil" → "Novo perfil (2)"), com aviso no formulário antes de salvar; perfis antigos já duplicados são renomeados automaticamente na abertura para nome único (ex.: Principal, 1, 2, 2, 3 abre como Principal, 1, 2, 4, 3), preservando login e todos os dados — nada é apagado.
- **Abas por perfil**: preguiçosas e **dormentes** (view descartada após 10 min de inatividade, economia de RAM), fixar, duplicar, fechar outras, mover para outro perfil (menu de contexto da aba).
- **Favoritos e histórico por perfil** (estrela/Ctrl+D, gavetas ★/🕘), página de **nova aba** com identidade Orion, favoritos e recentes do perfil.
- **Downloads** com lista, progresso, cancelar, abrir arquivo/pasta (gaveta ⬇), salvos na pasta Downloads sem sobrescrever.
- **Buscar na página** (Ctrl+F), **zoom** por aba (botões, Ctrl+/−/0), imprimir, tela cheia, salvar página.
- **Bloqueio básico de rastreadores** por lista de domínios embutida, ligado por padrão e desligável por perfil (⚙ ou menu do perfil).
- **Extensões por perfil, sem trabalho, num lugar só**: a gaveta **🧩 Extensões** (barra lateral) reúne tudo — abrir a Chrome Web Store, instalar a extensão da página aberta, colar URL/ID, arquivo `.crx`/`.zip`, listar e remover. Na página de uma extensão também aparece a faixa **Instalar no Orion** no topo — um clique, confirmação simples na própria faixa e instala neste perfil. Aviso honesto: o motor suporta parte das extensões do Chrome; as que dependem de APIs exclusivas do Chrome podem não funcionar.
- **Painéis Orion** na barra lateral, sob demanda e em view isolada:
  - **Merlin Driver** — abre o painel web local (`127.0.0.1:8973`, app do Merlin precisa estar aberto e pede o token dele).
  - **Orion PDF Edit** e **Criador de Currículos** — espaço reservado (sem código neste workspace).
  - Fora por decisão do Daniel: Orion Player/vídeo e Orion Email (em produção com a Freya) — nem reservados.
- **Fechar/excluir perfil nunca trava**: limpeza de sessão com prazo, modal fecha antes da limpeza, Esc fecha o modal sempre e modal que não aparece é removido sozinho.
- **Menu … (três pontinhos)** em pt-BR como nos outros navegadores (um caminho só por função; menu nativo escondido, só atalhos; barra lateral só com painéis Orion), contexto da página (voltar, recarregar, salvar, copiar link, abrir em nova aba/outro perfil), da aba e do perfil. Foco visível, teclado e alvos de toque ≥ 40px.
- **Atualização silenciosa** (padrão Merlin): verificação automática a cada 30 min e pelo menu, download em segundo plano com conferência de tamanho e **SHA-256**, aviso antes de fechar com opção **adiar 1 hora**, instalação silenciosa (`.exe` NSIS `/S`, `.msi` `/qn`, AppImage substituído no lugar) **preservando perfis, logins e dados**, reabertura automática. Falha de instalação adia nova tentativa automática por 24h (manual continua no menu). Fonte: GitHub Releases — repositório configurado num único lugar, `REPO` em `src/main/updater.js` (hoje `Munhrar/orion-navegador`, ainda não publicado; até lá a verificação informa "sem release publicada"). `.deb`/macOS: instalador é aberto para conclusão assistida.
- **Widevine/DRM**: dependência trocada para o **castLabs Electron for Content Security** (`v45.5.0+wvcus`, via GitHub — não está no registro npm), com chamada protegida a `components.whenReady()`. A conta EVS do Daniel já existe para a assinatura de produção no build Windows. Neste ambiente o binário ECS não foi executado; o smoke test rodou com Electron comum. Validar Netflix/streaming no PC do Daniel após `npm install`.

## Testes

```bash
npm test
```

21 testes de lógica pura: perfis ilimitados, persistência, favoritos, histórico, rastreadores, ID de extensão, extração `.zip`/`.crx` com rejeição de fuga de caminho, zoom, dormência, abas (fixar/duplicar/fechar outras/mover), decisão de atualização (nova/antiga, adiar, falha, desligada), asset/SHA-256/scripts de instalação e painéis (sem Player/Email). Smoke headless do app também executado (janela abre, estado criado, painéis listados).

## Build (instaladores)

```bash
npm run dist         # Windows: .exe (NSIS) e .msi em release/
npm run dist:linux   # Linux: AppImage e .deb em release/
```

O build do Windows deve rodar no Windows (com assinatura EVS para Widevine de produção) e o do Linux no Linux, ou via GitHub Actions como no Merlin Driver.

## Arquitetura leve

- **Electron puro** (castLabs ECS), sem framework de interface, **zero dependências de runtime** — só `electron` (ECS) e `electron-builder` como devDependencies.
- Estado em JSON no `userData`, gravação atômica; atualizações baixam para `userData/updates` e nunca tocam nos dados dos perfis.
- Segurança: sites e painéis com `sandbox`, `contextIsolation`, `nodeIntegration` desligado; IPC nomeado e validado; permissões negadas por padrão.

## Limitações reais

- Extensões: compatibilidade parcial (ver aviso acima); content scripts/service workers de MV3 têm suporte limitado no Electron.
- Bloqueio de rastreadores é básico (lista embutida de domínios), não substitui um bloqueador completo tipo uBlock.
- Atualização silenciosa só funciona de verdade quando o repositório GitHub existir com releases e instaladores nomeados por plataforma; `.deb` exige instalação assistida.
- Widevine ainda não validado em reprodução real; Linux sem VMP pode limitar qualidade de streaming.
- Android em `android/` (adiantado a pedido do Daniel): perfis ilimitados, minSdk 21, matriz de compatibilidade em `android/README.md`; APK pelo workflow Build Android. Sem gerenciador de senhas (Fase 2) e sem sincronização (pelo meio do próprio usuário) ainda.
- Nova janela compartilha o mesmo estado/perfis; abas são as mesmas entre janelas.
## Novidades da v0.4.0

- **Melhor dos navegadores, padrão Orion**: escudo por site (contador, exceção só naquele site, apagar dados do site), anti-rastreamento ligado, cookies de terceiros bloqueados, DNT+GPC, forçar HTTPS (rede local fora) e remover parâmetros de rastreamento — tudo desligável em Configurações > Privacidade. Modo leitor, notas por perfil, lista de leitura, reabrir aba fechada (Ctrl+Shift+T), vídeo flutuante (PiP) e silenciar aba, nas categorias existentes do menu … (layout/design do menu inalterados).
- **Conta Muse isolada por aba/perfil**: menu … > Perfil > Nova conta Muse (perfil novo) abre sessão separada, sem herdar login; abrir muse.ai num perfil que já tem aba Muse oferece perfil novo isolado. Título da aba mostra o nome do agente coletado do cabeçalho (ex.: Mirajane/Freya), nunca o título genérico.
- **Barra lateral auto-hide**: some sozinha (faixa fina na borda), aparece ao passar o mouse na borda e enquanto um painel Orion está aberto; botão ‹/› fixa/desfixa. Botões dos painéis preservados.
- Referências de boas práticas (sem cópia de código/design): Brave, Vivaldi, Opera e DuckDuckGo. Sem VPN embutida nem promessa incompatível.

## Novidades da v0.3.16

- **Fechar aba/perfil não fecha mais o Orion**: com um perfil e uma aba, o × da aba e o × do perfil fechavam o navegador inteiro (relato com print em 2027-01-01). Agora fechar a última aba abre uma nova guia no mesmo perfil e fechar o único perfil reabre com nova guia, preservando login e dados. Só o × da janela ou Sair fecha o aplicativo.

## Novidades da v0.3.11

- **Privacidade robusta por perfil**: bloquear cookies de terceiros, enviar “Não rastrear” (DNT), limpar cookies/cache/histórico ao fechar o perfil, limpar histórico/cache/cookies/tudo com confirmação, permissões de sites (câmera, localização, notificações, área de transferência, tela) em Perguntar/Bloquear, buscador à escolha e DNS seguro (DoH Cloudflare/Google/Quad9).
- **Aparência de verdade**: tema escuro/claro/sistema, densidade confortável/compacta, tamanho da fonte da interface, mostrar/esconder a barra lateral, abas verticais e favoritos/recentes na nova guia.
- **Ícones Orion em SVG nas Configurações**, sem emoji — Acessibilidade ganhou a pessoa em órbita da marca, no contexto do navegador.
- **Sistema e desempenho útil**: dormir abas inativas em 5/10/30/60 min ou nunca, dormir agora, pré-carregar abas vizinhas, aceleração de hardware e atualização com estado e hora da última verificação.
- **Extensões direto na página**: pesquisar na Chrome Web Store no perfil atual, abrir a loja, instalar por URL/ID ou arquivo e remover as instaladas, sem gaveta intermediária.
- **Barra lateral com o ícone de cada serviço**: marca real do Merlin Driver e ícones fiéis do Orion PDF Edit e do Criador de Currículos, com o nome na dica ao passar o mouse.
- **Código aberto e livre (MIT)**: criado por Daniel ([Munhrar](https://github.com/Munhrar)); use, copie, modifique e redistribua mantendo o aviso de licença.

## Novidades da v0.3.10

- **Atalho na área de trabalho garantido**: o instalador NSIS apagava o atalho que ele mesmo acabava de criar (customInstall roda depois) e não recriava — agora recria sempre um único atalho do usuário (área de trabalho + menu Iniciar), e ao abrir o app confere de novo: nenhum → cria; duplicado público × usuário → fica um só; alvo antigo → atualiza para o exe atual.
- **Fixar na barra de tarefas**: na primeira abertura de cada versão o Orion oferece com a instrução exata (botão direito no ícone na barra → “Fixar na barra de tarefas” — o Windows não deixa o app se fixar sozinho), com opção “Não mostrar de novo”.
- **× da aba/perfil fecha de verdade**: a ação roda já no apertar (pointerdown), sem o arrasto da aba nem re-renderização engolirem o clique, e sem executar duas vezes no mesmo gesto. Fechar a última aba ou o único perfil aberto fecha o Orion (preservando login/dados; a próxima abertura recria a aba inicial) em vez de recriar uma “Nova aba” idêntica ou bloquear o ×.
- **Configurações direto no menu …**: clicar em Configurações abre a tela cheia na hora, sem submenu de um item só; fechar o menu não fecha mais as Configurações recém-abertas.

## Novidades da v0.3.9

- **Menu … com submenu**: categorias à esquerda, opções da categoria ao lado (hover/clique/foco), sem lista longa rolável.
- **× da aba fecha de verdade** (inclusive a última, que reabre uma nova): era span dentro de botão arrastável e o clique era engolido; agora é botão próprio.
- **Barra lateral estilo Brave**: estreita (44px), ícones menores (34×34) empilhados no topo, com identidade visual Orion (SVG roxo/ciano/laranja por produto), sem texto.
- **Instalação limpa**: NSIS desinstala o registro MSI antigo e apaga atalhos dos dois escopos; ao abrir, duplicado na área de trabalho é removido e recriado um único atalho para o executável atual.

## Novidades da v0.3.8

- **Configurações abre pelo menu …**: o item fechava a view do menu antes de executar a ação, e o pedido de abrir era rejeitado — nada acontecia. Agora a ação roda antes de fechar (vale para todos os itens do menu e para “Abrir nova guia agora” nas Configurações).

## Novidades da v0.3.7

- **Menu … organizado por categorias**: Guias e janelas · Perfil (novo perfil, reabrir perfil, nova guia em perfil, novo grupo de abas) · Página (favoritar, zoom, imprimir, traduzir, captura, localizar, salvar) · Ferramentas (favoritos, histórico, downloads, extensões, abrir arquivo, excluir dados) · Configurações · Ajuda — sem item solto nem duplicado.
- **Cabeçalho compacto e limpo**: perfis e abas na mesma linha, barra de endereços logo abaixo (sem o espaço vazio), sem logo/nome Orion na barra (já está na barra de título), sem botões + Perfil/Grupo e só o **…** ao lado do endereço (favoritar/zoom dentro do menu).
- **Painéis Orion menores e só com ícone** (44×44, mais para cima, lateral de 56px; nome no title/leitor de tela).
- **Fechar/excluir perfil nunca trava a tela**: limpeza com prazo, modal fecha antes e Esc sempre destrava.
- **Atualização silenciosa MSI corrigida**: caminho com espaço entre aspas; instala sem abrir a ajuda do Windows Installer.
- **Atalho único na área de trabalho**: MSI e NSIS no mesmo escopo (por usuário) e mesmo nome, sobrescrevendo o mesmo atalho; duplicado antigo (público × usuário) é removido na instalação NSIS e ao abrir o app.

## Novidades da v0.3.6

- **× do perfil fecha o perfil** (sai da barra, preserva login/dados, reabre em Arquivo/Configurações > Perfis); excluir é opção separada no botão direito do perfil, com confirmação.
- **Configurações em tela cheia** com menu lateral estilo referência (Perfis, Privacidade, Aparência, Navegador padrão, Início/página inicial/nova guia, Downloads, Acessibilidade, Sistema, Extensões, Sobre) e **Ao inicializar**: nova guia, abas da sessão anterior ou sites personalizados.
- **Fechar/excluir perfil nunca trava**: limpeza com prazo, modal fecha antes, Esc sempre fecha e modal invisível é removido sozinho.
- **Menu … (três pontinhos)** no lugar de Arquivo/Ajuda/☰: nova guia/janela/janela privativa, zoom, favoritos, histórico, grupos de guias, downloads, extensões, excluir dados de navegação, imprimir, traduzir, tela dividida, captura de tela, localizar na página, mais ferramentas, configurações, ajuda e comentários e fechar o Orion — sem duplicar com a barra lateral.

## Novidades da v0.3.5

- Perfil com nome duplicado é renomeado automaticamente ao abrir (segundo "2" vira "4"), preservando login e dados.

## Novidades da v0.3.4

- **Auditoria profunda antes de enviar**: menus Arquivo/Ajuda/☰ abrem por cima da página (antes ficavam escondidos atrás dela) e sem duplicar — Arquivo/Ajuda só no cabeçalho, ☰ só exibição/busca, menu nativo escondido.
- **Perfil duplicado fechado na origem**: clique duplo/Enter repetido não cria dois perfis, nome repetido vira nome único e duplicado antigo é renomeado automaticamente na abertura (segundo "2" vira "4"), preservando login/dados e sem depender de faixa na tela — perfil com dados nunca é apagado.
- **Atualização silenciosa sem loop**: falha de instalação é registrada e adia 24h, instalador amarrado à versão e conferido por SHA-256, sem reabertura duplicada e com o formato certo para cada instalação (.exe/.msi/AppImage/.deb).
- **Navegação e segurança**: página que falha mostra erro com tentar de novo, site não navega para arquivo local, permissões (câmera/localização/notificações) perguntam, certificado inválido avisa e ícones/avatar das abas voltam a carregar.

## Novidades da v0.3.3

- Menus Arquivo e Ajuda no cabeçalho, com o mesmo conteúdo dos outros navegadores.
- Extensões num lugar só: gaveta com loja, instalar da página, URL/ID, arquivo, listar e remover.
- Botão × visível em cada aba (fecha a aba) e em cada perfil na barra de
  perfis (exclui o perfil com confirmação, apagando só os dados dele; o
  último perfil não pode ser excluído).

## Novidades da v0.3.2

- Botões **Arquivo** e **Ajuda** visíveis no cabeçalho, com o conteúdo dos outros navegadores (nova aba/janela, abrir arquivo, salvar, imprimir, configurações, sair; sobre/versão, atualizações, atalhos, relatar problema) — só itens que funcionam.
- Cabeçalho como navegador normal: perfis no topo, abas em linha própria ocupando a largura toda sem barra de rolagem, endereço abaixo.

## Novidades da v0.3.1

- Atualização silenciosa reabre o Orion ao terminar (launcher com log em `updates/atualizacao.log` e novas tentativas).
- Instalador Windows cria atalho no desktop e no menu Iniciar; atualização silenciosa mantém/recria os atalhos.
- Barra lateral corrigida: painéis e gavetas (favoritos, histórico, downloads,
  extensões, configurações) abrem ao lado da página sem esconder a barra
  superior; a nova aba fica sempre centralizada na área visível da página.
- "Buscar na página" só aparece com Ctrl+F; o × e o Esc fecham a barra e
  limpam o destaque na página.
- Sites veem o Orion como Chrome atual (User-Agent com a versão real do
  Chromium do motor, sem Electron/Orion) — sem pop-up "Use o Chrome" no
  Google; logins e cookies dos perfis não são tocados.
- Página ocupa a largura toda quando nenhum painel/gaveta está aberto
  (sem faixa escura à direita), inclusive ao maximizar/restaurar.
- "+ Perfil" (e grupo de abas) abre o diálogo claro sobre a página, em view
  própria no topo; cancelar/concluir/Esc/clique fora restaura a tela.
- Cabeçalho como navegador normal: perfis no topo, abas em linha própria
  ocupando a largura toda (encolhem até o mínimo legível, sem barra de
  rolagem, botão + no fim) e navegação/endereço abaixo.

## Novidades da v0.3.0

- **Aba com perfil próprio**: abas de perfis diferentes abertas lado a lado na mesma
  janela, cada uma na sessão/login do seu perfil (ex.: 10 abas, 10 contas Muse).
  Nova aba nasce no perfil da aba atual; botão direito (toque longo no Android)
  troca o perfil da aba — recarrega na nova sessão — ou abre nova aba em outro
  perfil. Cor e nome do perfil aparecem em cada aba.
- **Ícone da aba**: favicon do site; no Muse (muse.ai), a foto de avatar da
  assistente exibida na página vira o ícone da aba (coleta só de leitura no DOM
  da própria aba, sem credenciais e sem enviar nada para fora), atualizando ao
  trocar de conversa/avatar, com fallback para o favicon.

## Novidades da v0.2.1

- Abas agrupáveis com nome e cor por perfil, recolher/expandir e abas verticais opcionais.
- Orion Navegador Android com perfis ilimitados, compatível com Android 5.0 em diante.

## Novidades da v0.2.0

- **Perfis ilimitados e isolados**, cada um com login, cookies, histórico, favoritos e extensões próprios.
- Abas preguiçosas e dormentes, favoritos, histórico, downloads, busca na página e zoom.
- Bloqueio básico de rastreadores ligado por padrão, desligável por perfil.
- Extensões por perfil, instaladas da Chrome Web Store ou de arquivo local.
- Painéis Orion na barra lateral, incluindo o Merlin Driver.
- Menus originais Orion em português, atualização silenciosa e Widevine para streaming.

## Lançar versão nova em 1 clique (GitHub Actions)

Actions > **Lançar versão (Windows + Linux)** > Run workflow. Os testes rodam primeiro; depois os instaladores Windows (.exe/.msi) e Linux (AppImage/.deb) são gerados e a release é publicada com notas curtas desta seção. A assinatura Widevine de produção (EVS) ainda NÃO entra no build automático — falta ligar o passo de assinatura no workflow; sem ela, streaming com DRM pode limitar a qualidade.

## Licença e créditos

Criado por **Daniel ([Munhrar](https://github.com/Munhrar))**. O Orion Navegador é **código aberto e livre**, sob a **licença MIT** — use, copie, modifique e redistribua mantendo o aviso de licença; ver [LICENSE](LICENSE). Repositório: [Munhrar/orion-navegador](https://github.com/Munhrar/orion-navegador). Motor Chromium via castLabs Electron for Content Security, Widevine do Google, Electron/electron-builder (MIT) — créditos de terceiros no fim do LICENSE. Conceitos inspirados em navegadores públicos, sem código, design ou marca copiados.


## Abas agrupáveis (desktop e Android)

Grupos de abas com nome e cor, por perfil e persistidos: criar pelo botão
"▦ Grupo", pelo menu ou pelo botão direito/toque longo numa aba; arrastar a
aba para um grupo (desktop); recolher/expandir pelo cabeçalho do grupo
(contagem de abas); renomear/trocar cor, desagrupar mantendo as abas ou
fechar o grupo inteiro pelo menu do grupo. A aba ativa nunca fica escondida
num grupo recolhido. No desktop, **abas verticais opcionais** (menu Exibir,
menu ☰ ou Configurações) mostram abas e grupos num trilho lateral.
