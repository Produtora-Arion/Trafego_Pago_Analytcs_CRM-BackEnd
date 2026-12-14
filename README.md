# Trafego_Pago-Analytcs_CRM
Trafego_Pago-Analytcs_CRM

## Estúdio de criativos no painel

O módulo `src/estudio` lê a pasta **Estúdio de Criativos** do Google Drive (só leitura) e entrega ao painel:

| Endpoint | Quem | O que faz |
|---|---|---|
| `GET /estudio/:customerId` (e `/criativos`, `/postagens`, `/instagram`, `/radar`) | admin | resumo, peças, postagens, números do Instagram e radar de conteúdo |
| `POST /estudio/:customerId/avaliacoes` | admin | grava a resposta a uma peça ou postagem: aprovado, ajuste ou recusado, com comentário |
| `GET` e `POST /estudio/:customerId/coleta` | admin | como está a coleta semanal e "Atualizar agora" |
| `GET /estudio-pastas` e `POST /estudio/:customerId/vinculo` | admin | escolher qual pasta do Estúdio é a deste cliente |
| `GET /analises/:customerId/paginas?dias=28` | admin | acessos, cliques e formulários das URLs monitoradas (só números) |
| `GET /estudio-arquivo?...` | link assinado | imagens, por um link que vale 6 h (sem login) |

Por enquanto só o admin acessa este módulo (o cliente vê no painel apenas campanhas, CRM e relatórios). As regras do
papel `client` já estão prontas para quando for liberado: só o próprio `customerId`, só as peças e postagens aprovadas
no Estúdio, e só responde sobre elas. Para liberar, ver o comentário em `src/estudio/estudio.controller.ts`.

### Qual pasta é de qual cliente

A pasta escolhida no painel vale primeiro (tabela `estudio_vinculos`). Sem escolha, vale o `contas.crm` do
`cliente.json` da pasta; sem ele, a mesma conta do Google Ads.

### Avaliações

- A resposta vale para a peça inteira (todos os formatos dela) ou para a postagem. "Ajuste" exige comentário.
- O registro feito por um admin fica como "equipe"; o feito pelo cliente, como "cliente".
- Cada resposta guarda a versão dos arquivos. Se a peça muda depois, a resposta antiga aparece como
  `desatualizada` e o cliente pode responder de novo.

### Coleta semanal (Instagram e Radar)

Toda segunda-feira, a partir das 6h de Brasília, para cada cliente com a Meta conectada e pasta ligada (um por
vez): lê o Instagram (perfil, posts, comentários sem nomes e perfis do nicho) e, com a chave do Claude, escreve o
Radar. Com erro, tenta de novo 20 horas depois. Tudo fica no banco; o Drive nunca é alterado. O painel mostra o
mais novo entre o que o servidor coletou e o que está no Drive.

O token da Meta do cliente (em Conexões) precisa de `pages_show_list`, `pages_read_engagement`, `instagram_basic`,
`instagram_manage_insights` e `instagram_manage_comments`, além das permissões de anúncio, e o usuário do sistema
precisa de acesso à Página e ao Instagram do cliente.

### Banco

As tabelas são criadas sozinhas no primeiro uso: `estudio_avaliacoes`, `estudio_coletas`, `estudio_midias`,
`estudio_vinculos` e `estudio_trabalhos`. Têm RLS ligado e nenhuma política: só o servidor lê e grava.

### Variáveis

| Variável | Para quê |
|---|---|
| `ESTUDIO_DRIVE_PASTA_ID` | id da pasta "Estúdio de Criativos" no Google Drive |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | chave JSON da conta de serviço (pura ou em base64). Ative a Google Drive API no projeto e compartilhe a pasta com o e-mail da conta como **Leitor** |
| `ANTHROPIC_API_KEY` | chave da API do Claude. Sem ela, a coleta semanal atualiza os números, mas não escreve o Radar |
| `ESTUDIO_DIR` | alternativa para desenvolvimento: caminho local da pasta (usado só se o Drive não estiver configurado) |
| `ESTUDIO_URL_SECRET` | opcional: segredo dos links de imagem (sem ele, usa o `SUPABASE_SECRET_KEY`) |
| `ESTUDIO_CLAUDE_MODELO` | opcional: modelo do Radar (padrão `claude-opus-5-5`) |
| `ESTUDIO_COLETA_AUTOMATICA` | opcional: `false` desliga a coleta semanal no Render; `true` liga fora dele |
| `ESTUDIO_GOOGLE_CLIENT_ID` e `ESTUDIO_GOOGLE_CLIENT_SECRET` | cliente OAuth "Aplicativo da Web" do Google Cloud, para o Estúdio completo gravar no Drive (sem eles, usa `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`). URI de redirecionamento: `https://<api>/estudio-drive/retorno` |
| `ESTUDIO_TRABALHADOR_TOKEN` | segredo (48+ caracteres) que o computador do estúdio usa para pegar a fila; o mesmo vai em `Criativos/painel/config.json › portal.token` |

Sem Drive nem `ESTUDIO_DIR`, o painel mostra que o Estúdio ainda não está ligado (com as instruções, só para o admin).

### Estúdio completo no site (criar e editar, só admin) · desde 14/12/2026

O painel local do Estúdio (`Criativos/painel`) roda também dentro do site, por cliente: a página Estúdio de
criativos › "Estúdio completo" abre as mesmas telas (frontend `public/estudio-app/`) e elas falam com
`/estudio-app/:customerId/api/...` (`estudio-app.controller.ts` + `estudio-app.service.ts`, o `servidor.mjs` portado
rota por rota). Cada rota confere o slug contra o vínculo do customerId: um cliente nunca abre a pasta de outro.

- **Gravar no Drive**: a conta de serviço só lê (não tem espaço para criar arquivo num Drive pessoal). Em Conexões ›
  Estúdio de Criativos › "Conectar Google Drive", o admin entra com a conta dona da pasta; o refresh token fica
  cifrado (AES-256-GCM, `META_TOKEN_ENCRYPTION_KEY`) em `estudio_coletas` (`_estudio`/`drive-oauth`). Sem isso, só leitura.
- **Fila do computador do estúdio** (tabela `estudio_trabalhos`): render, prévias dos modelos, coletores e o Claude Code
  (ajustes e radar) viram pedido. O painel local (`Criativos/painel/trabalhador.mjs`) pega em
  `POST /estudio-trabalhador/pegar` e conta o andamento em `POST /estudio-trabalhador/:id/andamento`, com
  `Authorization: Bearer <ESTUDIO_TRABALHADOR_TOKEN>`. Antes de rodar, ele espera o Google Drive do computador baixar os
  arquivos do pedido (md5). Um pedido por cliente por vez; sem aviso há 15 min, o pedido vira erro.
- **Arquivos grandes**: `/estudio-arquivo` serve vídeo e PDF em partes (Range, 206); o envio de arquivo é cru
  (`application/octet-stream`, nome no cabeçalho `x-nome`) e vai direto para o Drive, até 500 MB.
- Mudou uma rota ou um formato em `Criativos/painel/servidor.mjs`? Ajustar `estudio-app.*` também. O catálogo de
  modelos e formatos (`estudio-catalogo-dados.ts`) sai de `node Criativos/scripts/exportar-catalogo.mjs`.

### Testes

`npx jest src/estudio`: regras das avaliações, vínculos, janela da coleta e versões, com uma pasta de exemplo e um
banco de mentira.
