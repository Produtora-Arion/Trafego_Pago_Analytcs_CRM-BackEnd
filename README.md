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

As tabelas são criadas sozinhas no primeiro uso: `estudio_avaliacoes`, `estudio_coletas`, `estudio_midias` e
`estudio_vinculos`. Têm RLS ligado e nenhuma política: só o servidor lê e grava.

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

Sem Drive nem `ESTUDIO_DIR`, o painel mostra que o Estúdio ainda não está ligado (com as instruções, só para o admin).

### Testes

`npx jest src/estudio`: regras das avaliações, vínculos, janela da coleta e versões, com uma pasta de exemplo e um
banco de mentira.
