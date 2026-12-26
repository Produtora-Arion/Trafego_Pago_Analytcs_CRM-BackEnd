import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Readable, Transform } from 'stream';
import { EntradaEstudio, FonteEstudio, junta, segmentos } from './estudio-fonte';
import { FORMATOS_ESTUDIO, LEGADO_ESTUDIO, MODELOS_ESTUDIO } from './estudio-catalogo-dados';
import { EsperaArquivo, EstudioTrabalhosService } from './estudio-trabalhos.service';
import { DATA, PASTA_SEMANA, SIGLA, SLUG, codigoPeca, hojeBrasil, rotuloSemana, semanaDe as semanaBase } from './estudio-util';
import { ClienteEstudio, EstudioService } from './estudio.service';
import { RITMOS, frequenciaDoRitmo, ritmoDe } from './radar-ritmo';

/**
 * O Estúdio de Criativos inteiro dentro do site, por cliente: o mesmo que o painel local
 * (Criativos/painel/servidor.mjs) faz, mas lendo e gravando a pasta do cliente no Google Drive
 * pela API. As telas são as mesmas do painel local (frontend: public/estudio-app/).
 *
 * - Cada cliente do site (customerId) vê só a pasta dele (o vínculo do Estúdio): o slug de
 *   toda rota é conferido contra o vínculo.
 * - Gravar precisa do Google Drive conectado no site (Conexões); sem isso, só leitura.
 * - O que precisa do computador do estúdio (Claude Code, render, coletores) vira um pedido na
 *   fila (EstudioTrabalhosService) que o painel local pega e faz.
 *
 * Mudou o formato de algum arquivo no painel local? Ajustar aqui também (e em estudio.service.ts).
 */

// ── pastas e regras (iguais às do painel local) ──────────────────────────────

const PASTAS = {
  referencias: '1. Referências',
  modelos: '1. Referências/Modelos de criativos',
  pessoas: '1. Referências/Pessoas',
  materiais: '2. Materiais do cliente',
  aprovados: '3. Criativos aprovados',
  criativos: 'criativos',
  aprendizados: 'aprendizados',
  marca: 'marca',
  produtos: 'produtos',
  postagens: 'postagens',
  postagensAprovadas: '4. Postagens aprovadas',
};
const PASTA_MODELOS_GERAIS = '_modelos';
const LIMITE_UPLOAD = 500 * 1024 * 1024;
const TIPOS_ARQ = ['referencias', 'materiais', 'pessoas', 'prints'];
const TEXTOS: Record<string, string> = { perfil: 'perfil.md', aprendizados: 'aprendizados.md', comunicacao: 'comunicacao.md' };
const RESERVADOS = new Set(['novo', 'empresa', 'geral', 'todos', 'institucional', 'pessoas']);
const IMAGEM = /\.(png|jpe?g|webp|gif|svg|avif)$/i;
const VIDEO = /\.(mp4|mov|webm)$/i;
const REGRAS = ['OAB', 'CFM', 'CFO', 'CRP', 'CRN', 'COFFITO', 'Meta'];
const CAMPOS_CLIENTE = ['nome', 'nomeCurto', 'razao', 'cnpj', 'segmento', 'responsavel', 'registro', 'cidade', 'atendimento', 'endereco', 'referencia',
  'horario', 'urls', 'whatsapp', 'telefone', 'email', 'instagram', 'facebook', 'googleMeuNegocio', 'conformidade', 'cores', 'fontes', 'logo', 'icone',
  'logoFundo', 'identificadores', 'kit', 'contas', 'plataformas', 'observacoes'];

const SECOES_EMPRESA: [string, string][] = [
  ['Quem é', 'O que a empresa é e faz, em poucas linhas: especialidade, tempo de mercado e como se apresenta.'],
  ['Equipe e quem aparece', 'Quem trabalha e quem pode aparecer nas peças (nome, cargo, registro), e as fotos e vídeos que existem.'],
  ['Onde e como atende', 'Endereço, cidades, presencial ou online, horários e canais (WhatsApp, telefone).'],
  ['Produtos e serviços', 'Os principais produtos e serviços e qual é o carro-chefe. Cada produto anunciado tem perfil próprio.'],
];
const SECOES_PRODUTO: [string, string][] = [
  ['O que é', 'Em poucas frases, do jeito que o público entende: o que é, o que a pessoa recebe e o que acontece depois do clique.'],
  ['Para quem é', 'Quem tem interesse ou direito: a situação, o perfil, o que qualifica.'],
  ['Para quem não é', 'Quem não é público (vira lead ruim): os anúncios não falam com essas pessoas.'],
  ['Público e personas', 'Idade, região, profissão e momento de vida, e 1 a 3 personas.'],
  ['Dores e desejos', 'O que a pessoa sente e vive antes de procurar, e o que ela quer (sem prometer resultado).'],
  ['Objeções e respostas', 'O que trava a pessoa e a resposta permitida para cada dúvida.'],
  ['Jornada e destino', 'Anúncio → página → formulário → WhatsApp: os links e o que a pessoa faz em cada etapa.'],
];
const SECOES_SOCIAL: [string, string][] = [
  ['Como está o perfil', 'Bio, foto, link, destaques e fixados; seguidores, frequência e o que mais engaja hoje (com números e a data).'],
  ['Objetivo e metas', 'O que o perfil precisa fazer para trazer clientes (conversas no Direct e no WhatsApp, cliques no link) e as metas do mês.'],
  ['Pilares de conteúdo', '3 a 5 assuntos fixos, cada um ligado à empresa ou a um produto, e para que serve (atrair, nutrir ou converter).'],
  ['Formatos e frequência', 'Quantos Reels, carrosséis, posts, stories e TikToks por semana, em quais dias e horários, e quem grava.'],
  ['Plano de ação', 'O que mudar no perfil e o que fazer nas próximas semanas, em ordem de prioridade (⟶ no que depende do cliente).'],
  ['O que funciona', 'O que os dados e os prints mostram: melhores posts, formatos e horários, e os próximos testes.'],
];
type TipoSecao = 'empresa' | 'produto' | 'social';
const DEF_SECOES: Record<TipoSecao, { titulo: string; dica: string; grupo: string }[]> = {
  empresa: SECOES_EMPRESA.map(([titulo, dica]) => ({ titulo, dica, grupo: '' })),
  produto: SECOES_PRODUTO.map(([titulo, dica]) => ({ titulo, dica, grupo: '' })),
  social: SECOES_SOCIAL.map(([titulo, dica]) => ({ titulo, dica, grupo: '' })),
};
const APELIDOS: Record<TipoSecao, Record<string, string>> = {
  empresa: { 'o que faz': 'Produtos e serviços', 'o que anunciamos': 'Produtos e serviços', 'onde atende': 'Onde e como atende', 'equipe': 'Equipe e quem aparece' },
  produto: { 'publico': 'Público e personas', 'personas': 'Público e personas', 'oferta e jornada': 'Jornada e destino', 'jornada': 'Jornada e destino',
    'chamadas e destino': 'Jornada e destino', 'dores': 'Dores e desejos', 'dores, desejos e objecoes': 'Dores e desejos', 'objecoes': 'Objeções e respostas' },
  social: { 'diagnostico': 'Como está o perfil', 'perfil hoje': 'Como está o perfil', 'metas': 'Objetivo e metas', 'pilares': 'Pilares de conteúdo',
    'frequencia': 'Formatos e frequência', 'acoes': 'Plano de ação', 'aprendizados': 'O que funciona' },
};
const STATUS_PRODUTO: Record<string, string> = { ativo: 'No ar', preparando: 'Em preparação', pausado: 'Pausado', arquivado: 'Arquivado' };
const CAMPOS_PRODUTO = ['nome', 'resumo', 'status', 'links', 'whatsapp', 'campanha', 'campanhas', 'responsavel', 'registro', 'plataformas', 'verba', 'observacoes'];
const TIPOS_POST: Record<string, string> = { reels: 'Reels', carrossel: 'Carrossel', post: 'Post', stories: 'Stories', tiktok: 'TikTok' };
const OBJETIVOS_POST: Record<string, string> = {
  clientes: 'Trazer clientes: conversas no Direct e no WhatsApp e cliques no link da bio',
  alcance: 'Alcançar gente nova do público certo (crescer com seguidores que podem virar clientes)',
  confianca: 'Aquecer quem já segue: confiança, bastidores, prova permitida e lembrança',
  divulgar: 'Divulgar algo específico da semana (novidade, evento, serviço)',
};
const ID_POST = /^P\d{1,2}$/;
const ID_ROTEIRO = /^R\d{1,3}$/;
const TIPOS_MODELO = ['imagem', 'carrossel', 'video'];
const RESERVADOS_MODELO = new Set(['previas', 'novo']);
const MODELO: Record<string, any> = Object.fromEntries(MODELOS_ESTUDIO.map((m) => [m.id, m]));

// ── utilidades ───────────────────────────────────────────────────────────────

const erro = (status: number, mensagem: string) => new HttpException({ erro: mensagem, message: mensagem }, status);
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
const texto1 = (v: unknown) => String(v ?? '').trim();
const visivel = (n: string) => !n.startsWith('.') && !n.startsWith('_') && !/^desktop\.ini$/i.test(n);
const semAcento = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const slugify = (t: unknown) => semAcento(t).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
const nomePasta = (t: unknown) => String(t ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 80);
const lista = (v: unknown) => (Array.isArray(v) ? v : []).map(String);
const arrobaRede = (v: unknown) => {
  const u = texto1(v).replace(/^(https?:\/\/)?(www\.)?(instagram|tiktok)\.com\/@?/i, '').replace(/[/?#].*$/, '').replace(/^@+/, '');
  return u ? `@${u}` : '';
};
const diasDesde = (data: unknown) => (DATA.test(String(data ?? '')) ? Math.round((Date.parse(hojeBrasil()) - Date.parse(String(data))) / 864e5) : null);
const contarPendentes = (feedback: string | null) => (feedback?.match(/^- \[ \]/gm) ?? []).length;
const quandoBr = (opts: Intl.DateTimeFormatOptions) => new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', ...opts });
const json = (obj: unknown) => JSON.stringify(obj, null, 2) + '\n';
const parseJson = (t: string | null) => {
  if (t == null) return undefined;
  try {
    return JSON.parse(t.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
};

function semanaDe(data: string = hojeBrasil()) {
  const s = semanaBase(data);
  return { ...s, pasta: `${s.inicio} a ${s.fim}` };
}

const PALAVRAS_VAZIAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os', 'em', 'para', 'por', 'com', 'no', 'na', 'nos', 'nas', 'um', 'uma', 'ao']);
function siglaPadrao(nome: string, usadas: string[] = []) {
  const original = String(nome ?? '');
  const caixaAlta = original.split(/[^A-Za-zÀ-ÿ]+/).find((p) => /^[A-Z]{2,5}$/.test(p));
  const palavras = original.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter((p) => p && !PALAVRAS_VAZIAS.has(p));
  let base = caixaAlta ?? palavras.slice(0, 3).map((p) => p[0]).join('').toUpperCase();
  if (base.length < 2) base = (palavras[0] ?? 'produto').slice(0, 3).toUpperCase();
  const livres = [base, ...'BCDEFGHJKLMNPQRSTUVWXYZ'.split('').map((l) => (base + l).slice(0, 5))];
  return livres.find((s) => !usadas.includes(s)) ?? base;
}

const nomeDoModelo = (m: any, conformidade: string) => {
  const x = typeof m === 'string' ? MODELO[m] : m;
  return x ? (x.nomes?.[conformidade] ?? x.nome) : (LEGADO_ESTUDIO[m] ?? m);
};
function regraDoModelo(modelo: any, conformidade: string) {
  const r = (typeof modelo === 'string' ? MODELO[modelo] : modelo)?.regras?.[conformidade];
  return r ? { status: r[0], motivo: r[1] } : { status: 'ok', motivo: '' };
}
function modelosDoCatalogo(cliente: any, textos: any) {
  const img = textos?._imagens ?? {};
  return MODELOS_ESTUDIO.filter((m) => regraDoModelo(m, cliente.conformidade).status !== 'proibido')
    .filter((m) => m.id !== 'antes-depois' || (img.antes && img.depois))
    .filter((m) => m.id !== 'oferta' || img.produto || textos?.oferta);
}

// perfil por seções
export function lerSecoes(md: string | null, tipo: TipoSecao = 'empresa') {
  const def = DEF_SECOES[tipo], apelidos = APELIDOS[tipo];
  const texto = String(md ?? '').replace(/\r/g, '');
  const partes = texto.split(/^## +(.+)$/m);
  const cabeca = partes[0];
  const titulo = cabeca.match(/^# +(.+)$/m)?.[1]?.trim() ?? '';
  const intro = cabeca.replace(/^# +.+$/m, '').trim();
  const achadas = new Map<string, string>(), extras: { titulo: string; texto: string }[] = [];
  for (let i = 1; i < partes.length; i += 2) {
    const t = partes[i].trim(), corpo = (partes[i + 1] ?? '').trim();
    const chave = semAcento(t).replace(/\s*\(.*\)\s*/g, ' ').trim();
    const padrao = def.find((s) => semAcento(s.titulo) === semAcento(t) || semAcento(s.titulo) === chave)?.titulo
      ?? apelidos[chave] ?? def.find((s) => chave.startsWith(semAcento(s.titulo)))?.titulo;
    if (padrao && !achadas.has(padrao)) achadas.set(padrao, corpo);
    else extras.push({ titulo: t, texto: corpo });
  }
  const secoes = def.map(({ titulo: t, dica, grupo }) => {
    const corpo = achadas.get(t) ?? '';
    const vazio = !corpo.replace(/[-*\s⟶]/g, '');
    return { titulo: t, dica, grupo, texto: corpo, falta: (corpo.match(/⟶/g) ?? []).length, completa: !vazio && !corpo.includes('⟶'), vazia: vazio };
  });
  return { titulo, intro, secoes, extras };
}
const pronto = (secoes: { completa: boolean }[]) => (secoes.length ? Math.round((secoes.filter((s) => s.completa).length / secoes.length) * 100) : 0);
function montarPerfil({ titulo, intro, secoes, extras }: { titulo: string; intro: string; secoes: { titulo: string; texto: string }[]; extras: { titulo: string; texto: string }[] }) {
  const blocos = [`# ${titulo}`.trim()];
  if (intro) blocos.push(intro);
  for (const s of secoes) blocos.push(`## ${s.titulo}\n${(s.texto || '- ⟶').trim()}`);
  for (const s of extras) blocos.push(`## ${s.titulo}\n${s.texto.trim()}`);
  return blocos.join('\n\n') + '\n';
}
const MODELO_PERFIL = (nome: string) => montarPerfil({ titulo: nome,
  intro: '> Perfil da empresa: o básico, vale para todos os produtos. O que muda de um produto para outro fica em produtos/<produto>/perfil.md. Complete o que estiver marcado com ⟶.',
  secoes: DEF_SECOES.empresa.map((s) => ({ titulo: s.titulo, texto: '- ⟶' })), extras: [] });
const MODELO_PERFIL_PRODUTO = (nome: string) => montarPerfil({ titulo: nome,
  intro: '> Perfil do produto, independente dos outros produtos do cliente. Junto com o perfil da empresa, é o que o Claude lê antes de criar. Complete o que estiver marcado com ⟶.',
  secoes: DEF_SECOES.produto.map((s) => ({ titulo: s.titulo, texto: '- ⟶' })), extras: [] });
const MODELO_APRENDIZADOS_PRODUTO = (nome: string) => `# Aprendizados · ${nome}\n\n` +
  '> Só deste produto: o Claude escreve aqui o que os dados das campanhas e das páginas dele mostram, os próximos testes e o registro de cada teste.\n\n' +
  '## O que os dados mostram\n- ⟶\n\n## Próximos testes\n| Semana | Teste | Hipótese | Como medir |\n|---|---|---|---|\n\n' +
  '## Registro de testes\n| Data | Peça (código) | Plataforma | Resultado | Conclusão |\n|---|---|---|---|---|\n';

function normalizarPlano(p: any) {
  if (!p || typeof p !== 'object') return null;
  const vistos = new Set<string>();
  const posts = (Array.isArray(p.posts) ? p.posts : []).filter((x: any) => x && typeof x === 'object').map((x: any, i: number) => {
    let id = ID_POST.test(String(x.id ?? '').toUpperCase()) ? String(x.id).toUpperCase() : `P${i + 1}`;
    if (vistos.has(id)) id = `P${i + 1}`;
    vistos.add(id);
    const tipo = TIPOS_POST[x.tipo] ? x.tipo : 'post';
    const redes = (Array.isArray(x.redes) ? x.redes : []).filter((r: string) => ['instagram', 'tiktok'].includes(r));
    return { ...x, id, tipo, redes: redes.length ? redes : [tipo === 'tiktok' ? 'tiktok' : 'instagram'], dia: DATA.test(x.dia ?? '') ? x.dia : '' };
  });
  return { ...p, posts };
}
function normalizarRadar(r: any) {
  if (!r || typeof r !== 'object') return null;
  const objs = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
  const vistos = new Set<string>();
  const roteiros = objs(r.roteiros).map((x, i) => {
    let id = ID_ROTEIRO.test(String(x.id ?? '').toUpperCase()) ? String(x.id).toUpperCase() : `R${i + 1}`;
    if (vistos.has(id)) id = `R${i + 1}`;
    vistos.add(id);
    const partes = (Array.isArray(x.partes) ? x.partes : []).map((p: any) => (typeof p === 'string' ? { tela: p } : p)).filter((p: any) => p && typeof p === 'object')
      .map((p: any) => ({ rotulo: p.rotulo ?? p.tempo ?? '', fala: p.fala ?? '', tela: p.tela ?? p.texto ?? '', cena: p.cena ?? p.imagem ?? p.visual ?? '', figurinha: p.figurinha ?? '' }));
    return { ...x, id, formato: TIPOS_POST[x.formato] ? x.formato : 'post', produto: x.produto || 'empresa', partes };
  });
  const seg = r.seguidores && typeof r.seguidores === 'object' ? r.seguidores : {};
  return { ...r, atualizado: DATA.test(r.atualizado ?? '') ? r.atualizado : '',
    concorrentes: objs(r.concorrentes).map((x) => ({ ...x, arroba: arrobaRede(x.arroba), destaques: objs(x.destaques) })).filter((x) => x.arroba),
    seguidores: { resumo: seg.resumo ?? '', posts: objs(seg.posts) }, perguntas: objs(r.perguntas), roteiros,
    fontes: (Array.isArray(r.fontes) ? r.fontes : []).map(String) };
}
function roteiroMarkdown(x: any, nomeProduto: string) {
  const cols = ([['fala', 'Fala'], ['tela', 'Texto na tela'], ['cena', 'Cena ou imagem'], ['figurinha', 'Figurinha']] as const).filter(([k]) => x.partes.some((p: any) => p[k]));
  const cel = (v: unknown) => String(v ?? '').replace(/\|/g, '/').replace(/\n+/g, ' ');
  const tabela = x.partes.length && cols.length ? `| Parte | ${cols.map((c) => c[1]).join(' | ')} |\n|---|${cols.map(() => '---').join('|')}|\n` +
    x.partes.map((p: any, i: number) => `| ${cel(p.rotulo || i + 1)} | ${cols.map(([k]) => cel(p[k])).join(' | ')} |`).join('\n') + '\n' : '';
  return `#### ${x.id} · ${TIPOS_POST[x.formato]} · ${nomeProduto} · ${x.titulo ?? ''}\n\n` + (x.gancho ? `**Gancho:** ${x.gancho}\n\n` : '') + tabela +
    (x.roteiro ? `\n${x.roteiro}\n` : '') + (x.legenda ? `\n**Legenda:** ${String(x.legenda).replace(/\n+/g, ' / ')}\n` : '') + (x.cta ? `\n**CTA:** ${x.cta}\n` : '') +
    (x.hashtags ? `\n**Hashtags:** ${x.hashtags}\n` : '') + (x.fonte ? `\n**De onde veio:** ${x.fonte}\n` : '') + (x.porque ? `\n**Por que:** ${x.porque}\n` : '');
}

/** Nome de arquivo seguro (como o painel local): sem acento nem espaço, extensão em minúsculas. */
function nomeSeguro(original: string) {
  const base = String(original || 'arquivo').split(/[\\/]/).pop() || 'arquivo';
  const ponto = base.lastIndexOf('.');
  const nome = ponto > 0 ? base.slice(0, ponto) : base;
  const ext = ponto > 0 ? base.slice(ponto).toLowerCase().replace(/[^.a-z0-9]/g, '') : '';
  return (slugify(nome) || 'arquivo') + ext;
}
const partesNome = (nome: string) => {
  const ponto = nome.lastIndexOf('.');
  return ponto > 0 ? { name: nome.slice(0, ponto), ext: nome.slice(ponto) } : { name: nome, ext: '' };
};
const baseNome = (rel: string) => String(rel ?? '').split(/[\\/]/).pop() ?? '';

/** Um cliente aberto: a pasta dele no Drive e a ficha (cliente.json) lida agora. */
interface Ctx {
  customerId: string;
  slug: string;
  dir: string;
  pasta: string;
  dados: any;
}

@Injectable()
export class EstudioAppService {
  private readonly logger = new Logger('EstudioApp');

  constructor(
    private readonly estudio: EstudioService,
    private readonly trabalhos: EstudioTrabalhosService,
  ) {}

  private get f(): FonteEstudio {
    return this.estudio.arquivos;
  }

  // ── leitura e gravação ─────────────────────────────────────────────────────

  private itens(rel: string): Promise<EntradaEstudio[]> {
    return this.f.listar(rel).catch(() => []);
  }

  private async existe(rel: string): Promise<boolean> {
    const partes = segmentos(rel);
    const nome = partes.pop();
    return (await this.itens(partes.join('/'))).some((e) => e.nome === nome);
  }

  private async lerTexto(rel: string): Promise<string | null> {
    return this.f.lerTexto(rel).catch(() => null);
  }

  private async lerJson<T = any>(rel: string, padrao: T): Promise<T> {
    const v = parseJson(await this.lerTexto(rel));
    return v === undefined ? padrao : (v as T);
  }

  private exigirGravacao() {
    if (!this.f.podeGravar) {
      throw erro(503, 'O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive" e entre com a conta dona da pasta do Estúdio.');
    }
  }

  private async gravarJson(rel: string, obj: unknown) {
    this.exigirGravacao();
    await this.f.gravar(rel, json(obj));
  }

  private async gravarTexto(rel: string, texto: string) {
    this.exigirGravacao();
    await this.f.gravar(rel, texto);
  }

  private url(ctx: Ctx, rel: string, versao = 0) {
    return this.estudio.urlArquivo(ctx.customerId, rel, versao);
  }

  // ── cliente ────────────────────────────────────────────────────────────────

  /** O cliente do Estúdio ligado a este customerId; com slug, confere que é o mesmo (isolamento). */
  async contexto(customerId: string, slug?: string): Promise<Ctx> {
    const c: ClienteEstudio | null = await this.estudio.clienteDo(customerId);
    if (!c) throw erro(404, 'Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    if (slug != null && slug !== c.slug) throw erro(404, 'Cliente não encontrado.');
    const dados = (await this.lerJson<any>(junta(c.pasta, 'cliente.json'), null)) ?? c.ficha ?? {};
    return { customerId, slug: c.slug, dir: c.pasta, pasta: c.pasta, dados };
  }

  /** Semana (início AAAA-MM-DD) de um produto; sem produto, a institucional ou a única com esse início. */
  private async pastaSemana(ctx: Ctx, inicio: string, produto = '') {
    if (!DATA.test(inicio ?? '')) throw erro(400, 'Semana inválida.');
    if (produto && !SLUG.test(produto)) throw erro(400, 'Produto inválido.');
    const todas = (await this.listarSemanas(ctx.dir)).filter((s) => s.nome.startsWith(`${inicio} a `));
    const s = todas.find((x) => x.produto === produto) ?? (!produto && todas.length === 1 ? todas[0] : null);
    if (!s) throw erro(404, 'Semana não encontrada.');
    return s;
  }

  /** Pasta dos arquivos de um tipo: da empresa (sem produto) ou de um produto (subpasta com o slug dele). */
  private async pastaArquivos(ctx: Ctx, tipo: string, produto = '', conferir = true) {
    if (!TIPOS_ARQ.includes(tipo)) throw erro(400, 'Tipo de arquivo inválido.');
    if (tipo === 'prints') return junta(ctx.dir, PASTAS.postagens, 'prints');
    if (produto && (!SLUG.test(produto) || (conferir && !(await this.existe(junta(ctx.dir, PASTAS.produtos, produto)))))) throw erro(404, 'Produto não encontrado.');
    const base = tipo === 'materiais' ? PASTAS.materiais : PASTAS.referencias;
    return junta(ctx.dir, base, produto, tipo === 'pessoas' ? 'Pessoas' : '');
  }

  private async listarSemanas(dirCliente: string) {
    const base = junta(dirCliente, PASTAS.criativos);
    const topo = (await this.itens(base)).filter((d) => d.pasta);
    const grupos = await Promise.all(topo.map(async (d) => {
      if (PASTA_SEMANA.test(d.nome)) return [{ produto: '', nome: d.nome, dir: junta(base, d.nome) }];
      if (!SLUG.test(d.nome)) return [];
      return (await this.itens(junta(base, d.nome))).filter((s) => s.pasta && PASTA_SEMANA.test(s.nome))
        .map((s) => ({ produto: d.nome, nome: s.nome, dir: junta(base, d.nome, s.nome) }));
    }));
    return grupos.flat();
  }

  private async listarSemanasPostagens(dirCliente: string) {
    const base = junta(dirCliente, PASTAS.postagens);
    return (await this.itens(base)).filter((d) => d.pasta && PASTA_SEMANA.test(d.nome)).map((d) => ({ nome: d.nome, dir: junta(base, d.nome) }));
  }

  private async listarArquivos(ctx: Ctx, dir: string) {
    const [notas, entradas] = await Promise.all([this.lerJson<Record<string, string>>(junta(dir, '_notas.json'), {}), this.itens(dir)]);
    return entradas
      .filter((d) => !d.pasta && visivel(d.nome) && !/^textos\.json$/i.test(d.nome))
      .map((d) => ({ nome: d.nome, url: this.url(ctx, junta(dir, d.nome), d.modificado), tamanho: d.tamanho, data: d.modificado,
        imagem: IMAGEM.test(d.nome), video: VIDEO.test(d.nome), nota: notas[d.nome] ?? '' }))
      .sort((a, b) => b.data - a.data);
  }

  private async contarArquivos(dir: string) {
    return (await this.itens(dir)).filter((d) => !d.pasta && visivel(d.nome) && !/^textos\.json$/i.test(d.nome)).length;
  }

  /** Peças da semana (PNG nas pastas png, png-variacoes...). */
  private async pecasDe(ctx: Ctx, dir: string, codigoSemana: string, sigla = '') {
    const ordem = Object.keys(FORMATOS_ESTUDIO);
    const subs = (await this.itens(dir)).filter((s) => s.pasta && /^png/i.test(s.nome));
    const listas = await Promise.all(subs.map(async (sub) => (await this.itens(junta(dir, sub.nome))).map((f) => ({ sub: sub.nome, f }))));
    const pecas: any[] = [];
    for (const { sub, f } of listas.flat()) {
      if (f.pasta || !/\.png$/i.test(f.nome) || !visivel(f.nome)) continue;
      const partes = f.nome.replace(/\.png$/i, '').split('__');
      const formato = partes.length > 1 ? partes[partes.length - 1] : '';
      const base = partes[0];
      const variacao = partes.length > 2 ? partes.slice(1, -1).join('-') : '';
      const n = base.match(/^c(\d+)([a-z])?(?=-|$)/i);
      const conceito = n ? `C${n[1]}${n[2] ? n[2].toUpperCase() : ''}` : base;
      pecas.push({ id: `${sub}/${f.nome}`, grupo: sub, base, conceito, variacao, formato,
        codigo: `${conceito}${variacao ? '-' + variacao : ''} ${formato}`.trim(),
        anuncio: n && codigoSemana ? codigoPeca(codigoSemana, conceito, sub === 'png-variacoes' ? variacao : '', formato, sigla) : null,
        rotulo: FORMATOS_ESTUDIO[formato]?.rotulo ?? formato, w: FORMATOS_ESTUDIO[formato]?.w, h: FORMATOS_ESTUDIO[formato]?.h,
        url: this.url(ctx, junta(dir, sub, f.nome), f.modificado), data: f.modificado });
    }
    return pecas.sort((a, b) => a.grupo.localeCompare(b.grupo) || a.base.localeCompare(b.base) ||
      a.variacao.localeCompare(b.variacao) || ordem.indexOf(a.formato) - ordem.indexOf(b.formato));
  }

  private async semana(ctx: Ctx, info: { produto: string; nome: string; dir: string }) {
    const { produto, nome, dir } = info;
    const [, inicio, fim] = nome.match(PASTA_SEMANA) as RegExpMatchArray;
    const s = semanaDe(inicio);
    const status = await this.lerJson<any>(junta(dir, 'status.json'), {});
    const sigla = SIGLA.test(status.sigla ?? '') ? status.sigla : '';
    const [briefing, conceitos, copy, roteiros, feedback, pedido, aprovados, pecas] = await Promise.all([
      this.lerTexto(junta(dir, 'briefing.md')), this.lerTexto(junta(dir, 'conceitos.md')), this.lerTexto(junta(dir, 'copy.md')),
      this.lerTexto(junta(dir, 'roteiros.md')), this.lerTexto(junta(dir, 'feedback.md')),
      this.lerJson<any>(junta(dir, 'pedido.json'), null), this.lerJson<string[]>(junta(dir, 'aprovados.json'), []), this.pecasDe(ctx, dir, s.codigo, sigla)]);
    const validos = (Array.isArray(aprovados) ? aprovados : []).filter((id) => pecas.some((p) => p.id === id));
    const etapa = validos.length && validos.length >= pecas.filter((p) => p.grupo === 'png').length ? 'aprovado'
      : pecas.length ? 'pecas' : conceitos ? 'conceitos' : 'pedido';
    return { chave: `${produto || '_'}:${inicio}`, produto, sigla, prefixo: [s.codigo, sigla].filter(Boolean).join('-'),
      pasta: nome, pastaAprovados: [PASTAS.aprovados, produto, nome].filter(Boolean).join(' / '),
      inicio, fim, codigo: s.codigo, rotulo: rotuloSemana(inicio, fim), atual: s.inicio === semanaDe().inicio,
      titulo: status.titulo || null, tema: pedido?.pedidos?.at(-1)?.tema || status.titulo || null, origem: status.origem ?? null,
      etapa, briefing, conceitos, copy, roteiros, feedback, pendentes: contarPendentes(feedback), pedido, aprovados: validos, pecas,
      automacoes: Array.isArray(status.automacoes) ? status.automacoes : [] };
  }

  private async produtosDe(dirCliente: string) {
    const base = junta(dirCliente, PASTAS.produtos);
    const ordem = Object.keys(STATUS_PRODUTO);
    const pastas = (await this.itens(base)).filter((d) => d.pasta && visivel(d.nome) && SLUG.test(d.nome));
    const lista = await Promise.all(pastas.map(async (d) => {
      const dir = junta(base, d.nome);
      const [ficha, perfil] = await Promise.all([this.lerJson<any>(junta(dir, 'produto.json'), {}), this.lerTexto(junta(dir, 'perfil.md'))]);
      const ps = lerSecoes(perfil, 'produto');
      return { ...ficha, slug: d.nome, nome: texto1(ficha.nome) || ps.titulo || d.nome, status: STATUS_PRODUTO[ficha.status] ? ficha.status : 'preparando',
        sigla: SIGLA.test(ficha.sigla ?? '') ? ficha.sigla : '',
        links: Array.isArray(ficha.links) ? ficha.links.filter((u: any) => u?.url) : [], campanha: ficha.campanha || d.nome,
        perfil: perfil ?? '', perfilSecoes: ps, pronto: pronto(ps.secoes) };
    }));
    const usadas = lista.map((p) => p.sigla).filter(Boolean);
    for (const p of lista) if (!p.sigla) { p.sigla = siglaPadrao(p.nome, usadas); usadas.push(p.sigla); }
    return lista.sort((a, b) => ordem.indexOf(a.status) - ordem.indexOf(b.status) || a.nome.localeCompare(b.nome, 'pt'));
  }

  private async semanasDe(ctx: Ctx) {
    const lista = (await this.listarSemanas(ctx.dir)).sort((a, b) => b.nome.localeCompare(a.nome) || a.produto.localeCompare(b.produto));
    return Promise.all(lista.map((s) => this.semana(ctx, s)));
  }

  // ── modelos de anúncio ─────────────────────────────────────────────────────

  /** Modelos criados pelo usuário: _modelos/ (todos os clientes) e os da pasta do cliente. */
  private async modelosDoUsuario(dirCliente: string | null) {
    const ler = async (base: string, dono: 'todos' | 'cliente') => {
      const pastas = (await this.itens(base)).filter((d) => d.pasta && !d.nome.startsWith('_') && !d.nome.startsWith('.'));
      const lidos = await Promise.all(pastas.map(async (d) => {
        const dir = junta(base, d.nome);
        const ficha = parseJson(await this.lerTexto(junta(dir, 'modelo.json')));
        if (!ficha || typeof ficha !== 'object') return null;
        const arquivos = (await this.itens(dir)).filter((x) => !x.pasta && /\.(png|jpe?g|webp|gif|avif)$/i.test(x.nome) && !x.nome.startsWith('_'))
          .sort((x, y) => x.nome.localeCompare(y.nome, 'pt', { numeric: true }));
        return { ...ficha, id: d.nome, dono, dir, imagens: arquivos.map((x) => x.nome), versoes: Object.fromEntries(arquivos.map((x) => [x.nome, x.modificado])) };
      }));
      return lidos.filter(Boolean) as any[];
    };
    const [gerais, doCliente] = await Promise.all([ler(PASTA_MODELOS_GERAIS, 'todos'), dirCliente ? ler(junta(dirCliente, PASTAS.modelos), 'cliente') : []]);
    return [...gerais, ...doCliente];
  }

  private async modelosDoCliente(ctx: Ctx) {
    const pasta = junta(ctx.dir, PASTAS.modelos);
    const [previas, textos, meusBrutos] = await Promise.all([this.listarArquivos(ctx, pasta), this.lerJson<any>(junta(pasta, 'textos.json'), {}), this.modelosDoUsuario(ctx.dir)]);
    const ocultos = new Set(Array.isArray(textos._ocultar) ? textos._ocultar : []);
    const conf = ctx.dados.conformidade;
    const doEstudio = modelosDoCatalogo(ctx.dados, textos).map((m) => {
      const urls = m.tipo === 'carrossel'
        ? Array.from({ length: m.slides }, (_, i) => previas.find((a) => a.nome.startsWith(`${m.id}-${i + 1}__`))?.url).filter(Boolean)
        : previas.filter((a) => a.nome.startsWith(`${m.id}__`)).map((a) => a.url).slice(0, 1);
      return { id: m.id, nome: nomeDoModelo(m, conf), tipo: m.tipo, funil: m.funil, formatos: m.formatos, resumo: m.resumo, quando: m.quando,
        estrutura: m.estrutura, regra: regraDoModelo(m, conf), dono: 'estudio', previas: urls, oculto: ocultos.has(m.id) };
    });
    const meus = meusBrutos.map((m) => ({ id: m.id, nome: texto1(m.nome) || m.id, tipo: TIPOS_MODELO.includes(m.tipo) ? m.tipo : 'imagem',
      resumo: texto1(m.resumo), dono: m.dono, criadoEm: m.criadoEm ?? null, regra: { status: 'ok', motivo: '' }, formatos: [], estrutura: [],
      imagens: m.imagens, previas: m.imagens.map((f: string) => this.url(ctx, junta(m.dir, f), m.versoes[f])), oculto: ocultos.has(m.id) }));
    const proibidos = MODELOS_ESTUDIO.filter((m) => regraDoModelo(m, conf).status === 'proibido').map((m) => ({ nome: nomeDoModelo(m, conf), motivo: regraDoModelo(m, conf).motivo }));
    return { lista: [...doEstudio, ...meus], proibidos };
  }

  private pastaMeusModelos(ctx: Ctx, escopo: string) {
    return escopo === 'cliente' ? junta(ctx.dir, PASTAS.modelos) : PASTA_MODELOS_GERAIS;
  }

  private async idsDeModelos(ctx: Ctx | null) {
    const clientes = ctx ? [ctx.dir] : (await this.estudio.todosOsClientes()).map((x) => x.pasta);
    const porCliente = await Promise.all(clientes.map((d) => this.modelosDoUsuario(d)));
    return new Set<string>([...MODELOS_ESTUDIO.map((m) => m.id), ...Object.keys(LEGADO_ESTUDIO), ...RESERVADOS_MODELO,
      ...porCliente.flat().map((m) => m.id)]);
  }

  private async modeloDoUsuario(ctx: Ctx, id: string) {
    if (!SLUG.test(id ?? '')) throw erro(400, 'Modelo inválido.');
    const m = (await this.modelosDoUsuario(ctx.dir)).find((x) => x.id === id);
    if (!m) throw erro(404, 'Modelo não encontrado. Recarregue o painel.');
    return m;
  }

  async novoModelo(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const nome = texto1(d.nome).replace(/\s+/g, ' ').slice(0, 60);
    if (!nome) throw erro(400, 'Dê um nome ao modelo (ex.: Estilo tweet, Bastidores).');
    const escopo = d.escopo === 'cliente' ? 'cliente' : 'todos';
    const base = this.pastaMeusModelos(ctx, escopo);
    const usados = await this.idsDeModelos(escopo === 'todos' ? null : ctx);
    const existentes = new Set((await this.itens(base)).map((x) => x.nome));
    const raiz = slugify(nome) || 'modelo';
    let id = raiz;
    for (let i = 2; usados.has(id) || existentes.has(id); i++) id = `${raiz}-${i}`;
    await this.gravarJson(junta(base, id, 'modelo.json'), { nome, resumo: texto1(d.resumo).slice(0, 800), tipo: TIPOS_MODELO.includes(d.tipo) ? d.tipo : 'imagem',
      criadoEm: hojeBrasil() });
    return { id, escopo };
  }

  async editarModelo(ctx: Ctx, id: string, d: any) {
    this.exigirGravacao();
    const m = await this.modeloDoUsuario(ctx, id);
    const arq = junta(m.dir, 'modelo.json');
    const ficha = await this.lerJson<any>(arq, {});
    if ('nome' in d) {
      const nome = texto1(d.nome).replace(/\s+/g, ' ').slice(0, 60);
      if (!nome) throw erro(400, 'O nome do modelo não pode ficar vazio.');
      ficha.nome = nome;
    }
    if ('resumo' in d) ficha.resumo = texto1(d.resumo).slice(0, 800);
    if (TIPOS_MODELO.includes(d.tipo)) ficha.tipo = d.tipo;
    await this.gravarJson(arq, ficha);
    const escopo = ['todos', 'cliente'].includes(d.escopo) ? d.escopo : m.dono;
    if (escopo !== m.dono) {
      const destino = junta(this.pastaMeusModelos(ctx, escopo), id);
      let outros = false;
      if (escopo === 'todos') {
        const clientes = (await this.estudio.todosOsClientes()).filter((x) => x.slug !== ctx.slug);
        const deles = await Promise.all(clientes.map((x) => this.modelosDoUsuario(x.pasta)));
        outros = deles.flat().some((y) => y.dono === 'cliente' && y.id === id);
      }
      if ((await this.existe(destino)) || outros) throw erro(409, 'Outro cliente já tem um modelo com esse nome. Mude o nome antes de valer para todos.');
      await this.f.mover(m.dir, destino);
    }
    return { ok: true };
  }

  async imagemDoModelo(ctx: Ctx, id: string, nomeOriginal: string, corpo: Readable) {
    this.exigirGravacao();
    const m = await this.modeloDoUsuario(ctx, id);
    if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(nomeOriginal)) throw erro(400, 'Envie uma imagem (PNG, JPG, WEBP ou GIF).');
    return this.gravarEnvio(m.dir, nomeOriginal, corpo);
  }

  async imagemDoModeloParaLixeira(ctx: Ctx, id: string, d: any) {
    this.exigirGravacao();
    const m = await this.modeloDoUsuario(ctx, id);
    const nome = baseNome(d.arquivo);
    if (!m.imagens.includes(nome)) throw erro(404, 'Imagem não encontrada.');
    await this.f.mover(junta(m.dir, nome), junta(m.dir, '_lixeira', `${Date.now()}-${nome}`));
    return { ok: true };
  }

  async modeloParaLixeira(ctx: Ctx, id: string) {
    this.exigirGravacao();
    const m = await this.modeloDoUsuario(ctx, id);
    const mae = segmentos(m.dir).slice(0, -1).join('/');
    await this.f.mover(m.dir, junta(mae, '_lixeira', `${Date.now()}-${id}`));
    return { ok: true };
  }

  async ocultarModelo(ctx: Ctx, id: string, d: any) {
    this.exigirGravacao();
    if (!MODELO[id] && !(await this.modelosDoUsuario(ctx.dir)).some((x) => x.id === id)) throw erro(404, 'Modelo não encontrado.');
    const arq = junta(ctx.dir, PASTAS.modelos, 'textos.json');
    const t = await this.lerJson<any>(arq, {});
    const ocultos = new Set(Array.isArray(t._ocultar) ? t._ocultar : []);
    if (d.oculto) ocultos.add(id); else ocultos.delete(id);
    t._ocultar = [...ocultos];
    await this.gravarJson(arq, t);
    return { ok: true };
  }

  // ── resumo e detalhe (o que as telas mostram) ──────────────────────────────

  private async resumo(ctx: Ctx, completo = false, pre?: { semanas?: any[]; produtos?: any[] }) {
    const { slug, dir, pasta, dados } = ctx;
    const [semanas, perfil, dadosAprend, produtos] = await Promise.all([pre?.semanas ?? this.semanasDe(ctx), this.lerTexto(junta(dir, 'perfil.md')),
      this.lerJson<any>(junta(dir, PASTAS.aprendizados, 'dados.json'), null), pre?.produtos ?? this.produtosDe(dir)]);
    const { secoes } = lerSecoes(perfil, 'empresa');
    const todas = [...secoes, ...produtos.filter((p) => p.status !== 'arquivado').flatMap((p) => p.perfilSecoes.secoes)];
    const somar = async (tipo: string) => (await Promise.all(['', ...produtos.map((p) => p.slug)].map(async (p) =>
      this.contarArquivos(await this.pastaArquivos(ctx, tipo, p, false))))).reduce((a, b) => a + b, 0);
    const [referencias, materiais] = await Promise.all([somar('referencias'), somar('materiais')]);
    const atuais = semanas.filter((s) => s.atual);
    const linkDrive = (id: unknown) => (id ? `https://drive.google.com/drive/folders/${id}` : null);
    const arquivoDaFicha = (nome: unknown) => (typeof nome === 'string' && nome ? this.url(ctx, junta(dir, nome)) : null);
    const leve = ({ slug: s, nome, resumo, status, sigla, pronto: pct, links, campanha }: any) => ({ slug: s, nome, resumo: resumo ?? '', status, sigla, pronto: pct, links, campanha });
    return { ...dados, slug, pastaDrive: pasta,
      logoUrl: arquivoDaFicha(dados.logo), iconeUrl: arquivoDaFicha(dados.icone),
      perfilPronto: pronto(todas), perfilEmpresa: pronto(secoes),
      produtos: completo ? produtos : produtos.map(leve),
      contagem: { semanas: semanas.length, pecas: (semanas as any[]).reduce((n: number, s: any) => n + s.pecas.length, 0), aprovadas: (semanas as any[]).reduce((n: number, s: any) => n + s.aprovados.length, 0),
        referencias, materiais },
      semanaAtual: atuais.length ? { inicio: atuais[0].inicio, pecas: atuais.reduce((n: number, s: any) => n + s.pecas.length, 0),
        aprovadas: atuais.reduce((n: number, s: any) => n + s.aprovados.length, 0), etapa: atuais[0].etapa, produtos: atuais.map((s) => s.produto) } : null,
      aprendizadosEm: dadosAprend?.coletado ?? null,
      links: { drive: linkDrive(dados.drive?.pasta) ?? (await this.f.linkPasta(dir).catch(() => null)), referencias: linkDrive(dados.drive?.referencias),
        materiais: linkDrive(dados.drive?.materiais), aprovados: linkDrive(dados.drive?.aprovados), driveAntigo: dados.driveAntigo ?? null } };
  }

  catalogo() {
    return {
      modelos: [...MODELOS_ESTUDIO.map(({ id, nome, tipo }) => ({ id, nome, tipo })), ...Object.entries(LEGADO_ESTUDIO).map(([id, nome]) => ({ id, nome, legado: true }))],
      formatos: FORMATOS_ESTUDIO, secoes: DEF_SECOES, statusProduto: STATUS_PRODUTO, regras: REGRAS,
    };
  }

  /** A "lista de clientes" do painel: no site, só o cliente aberto. */
  async clientes(customerId: string) {
    const base = { catalogo: this.catalogo(), semanaAgora: semanaDe(), dados: '', drive: null as string | null, erroDados: null as string | null,
      grava: this.f.podeGravar };
    try {
      const ctx = await this.contexto(customerId);
      return { ...base, clientes: [await this.resumo(ctx)], drive: await this.f.linkPasta(ctx.dir).catch(() => null) };
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 404) return { ...base, clientes: [], semVinculo: true };
      throw e;
    }
  }

  async detalhe(customerId: string, slug: string) {
    const ctx = await this.contexto(customerId, slug);
    const dir = ctx.dir;
    const [semanas, produtos] = await Promise.all([this.semanasDe(ctx), this.produtosDe(dir)]);
    const [base, perfil, aprendizados, comunicacao, pesquisa, referencias, pessoas, modelos, materiais, assets, dadosAprend, postagens, trabalhos, computador] = await Promise.all([
      this.resumo(ctx, true, { semanas, produtos }), this.lerTexto(junta(dir, 'perfil.md')), this.lerTexto(junta(dir, 'aprendizados.md')), this.lerTexto(junta(dir, 'comunicacao.md')),
      this.lerJson<any>(junta(dir, 'pesquisa.json'), null), this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'referencias')),
      this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'pessoas')), this.modelosDoCliente(ctx),
      this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'materiais')), this.listarArquivos(ctx, junta(dir, PASTAS.marca, 'assets')),
      this.lerJson<any>(junta(dir, PASTAS.aprendizados, 'dados.json'), null), this.postagensDe(ctx, produtos),
      this.trabalhos.lista(customerId), this.trabalhos.computador()]);
    await Promise.all(base.produtos.map(async (p: any) => {
      const [apr, refs, pes, mats] = await Promise.all([this.lerTexto(junta(dir, PASTAS.produtos, p.slug, 'aprendizados.md')),
        this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'referencias', p.slug, false)), this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'pessoas', p.slug, false)),
        this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'materiais', p.slug, false))]);
      Object.assign(p, { aprendizados: apr ?? '', referencias: refs, pessoas: pes, materiais: mats });
    }));
    for (const d of [dadosAprend, ...Object.values<any>(dadosAprend?.produtos ?? {})]) {
      for (const a of d?.meta?.anuncios ?? []) if (a.imagem) a.imagemUrl = this.url(ctx, junta(dir, PASTAS.aprendizados, a.imagem));
    }
    for (const p of pesquisa?.personas ?? []) {
      const doProduto = base.produtos.find((x: any) => x.slug === p.produto)?.pessoas ?? [];
      const f = p.foto && [...doProduto, ...pessoas].find((x: any) => x.nome === p.foto);
      p.fotoUrl = f?.url ?? null;
    }
    const desempenho: Record<string, any> = {};
    for (const a of dadosAprend?.meta?.anuncios ?? []) if (a.peca) {
      const x = (desempenho[a.peca] ??= { gasto: 0, resultados: 0, cliques: 0, impressoes: 0 });
      x.gasto += a.gasto; x.resultados += a.resultados; x.cliques += a.cliques; x.impressoes += a.impressoes;
    }
    for (const [k, v] of Object.entries<any>(dadosAprend?.crm?.pecas ?? {})) Object.assign((desempenho[k] ??= {}), { leads: v.leads, ganhos: v.ganhos });
    return { ...base, perfil: perfil ?? '', perfilSecoes: lerSecoes(perfil, 'empresa'), aprendizados: aprendizados ?? '', comunicacao: comunicacao ?? '',
      pesquisa, referencias, pessoas, modelos: modelos.lista, modelosProibidos: modelos.proibidos, materiais, assets, semanas, postagens, dadosAprendizados: dadosAprend, desempenho,
      trabalhos, claudeDisponivel: computador.configurado, computador, grava: this.f.podeGravar,
      semanaAgora: semanaDe(), proximaSemana: semanaDe(new Date(Date.now() + 7 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })) };
  }

  // ── produtos ───────────────────────────────────────────────────────────────

  private async criarProduto(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const nome = texto1(d.nome).replace(/\s+/g, ' ').slice(0, 80);
    const slugP = slugify(nome);
    if (!slugP) throw erro(400, 'Informe o nome do produto.');
    if (RESERVADOS.has(slugP) || DATA.test(slugP)) throw erro(400, `"${nome}" é um nome que o painel usa. Escolha outro nome para o produto.`);
    const dir = junta(ctx.dir, PASTAS.produtos, slugP);
    if (await this.existe(dir)) throw erro(409, 'Este cliente já tem um produto com esse nome.');
    const sigla = siglaPadrao(nome, (await this.produtosDe(ctx.dir)).map((p) => p.sigla));
    await this.gravarJson(junta(dir, 'produto.json'), { slug: slugP, nome, resumo: texto1(d.resumo), status: STATUS_PRODUTO[d.status] ? d.status : 'preparando', sigla,
      links: [], whatsapp: '', campanha: slugP, campanhas: '', responsavel: '', registro: '', plataformas: '', verba: '', observacoes: '', criadoEm: hojeBrasil() });
    await this.gravarTexto(junta(dir, 'perfil.md'), MODELO_PERFIL_PRODUTO(nome));
    await this.gravarTexto(junta(dir, 'aprendizados.md'), MODELO_APRENDIZADOS_PRODUTO(nome));
    return { produto: slugP };
  }

  private async pastaProduto(ctx: Ctx, produto: string) {
    if (!SLUG.test(produto ?? '')) throw erro(400, 'Produto inválido.');
    const dir = junta(ctx.dir, PASTAS.produtos, produto);
    const nomes = new Set((await this.itens(dir)).map((x) => x.nome));
    if (!nomes.has('produto.json') && !nomes.has('perfil.md')) throw erro(404, 'Produto não encontrado.');
    return dir;
  }

  novoProduto(ctx: Ctx, d: any) {
    return this.criarProduto(ctx, d);
  }

  async atualizarProduto(ctx: Ctx, produto: string, d: any) {
    this.exigirGravacao();
    const dir = await this.pastaProduto(ctx, produto);
    const arq = junta(dir, 'produto.json');
    const p = await this.lerJson<any>(arq, {});
    const nomeAntes = p.nome;
    for (const k of CAMPOS_PRODUTO) if (k in d) p[k] = k === 'links' ? d[k] : String(d[k] ?? '').replace(/\r/g, '').trim();
    p.nome = texto1(p.nome).replace(/\s+/g, ' ').slice(0, 80);
    if (!p.nome) throw erro(400, 'O nome do produto não pode ficar vazio.');
    if (!STATUS_PRODUTO[p.status]) p.status = 'preparando';
    p.links = (Array.isArray(p.links) ? p.links : []).map((u: any) => ({ rotulo: texto1(u?.rotulo) || 'Link', url: texto1(u?.url) })).filter((u: any) => u.url);
    p.campanha = slugify(p.campanha || produto);
    p.slug = produto;
    const outras = (await this.produtosDe(ctx.dir)).filter((x) => x.slug !== produto).map((x) => x.sigla);
    if ('sigla' in d) {
      const s = semAcento(texto1(d.sigla)).replace(/[^a-z]/g, '').toUpperCase();
      if (s && !SIGLA.test(s)) throw erro(400, 'A sigla precisa ter de 2 a 5 letras (ex.: IR, AE).');
      if (s && outras.includes(s)) throw erro(409, `A sigla ${s} já é de outro produto deste cliente.`);
      p.sigla = s;
    }
    if (!SIGLA.test(p.sigla ?? '')) p.sigla = siglaPadrao(p.nome, outras);
    await this.gravarJson(arq, p);
    if (nomeAntes !== p.nome) {
      const arqPerfil = junta(dir, 'perfil.md');
      const md = await this.lerTexto(arqPerfil);
      if (md != null) await this.gravarTexto(arqPerfil, /^# .*$/m.test(md) ? md.replace(/^# .*$/m, `# ${p.nome}`) : `# ${p.nome}\n\n${md}`);
    }
    return { ok: true };
  }

  async produtoParaLixeira(ctx: Ctx, produto: string) {
    this.exigirGravacao();
    const dir = await this.pastaProduto(ctx, produto);
    const semanas = (await this.listarSemanas(ctx.dir)).filter((s) => s.produto === produto).length;
    const arquivos = (await Promise.all(TIPOS_ARQ.map(async (t) => this.contarArquivos(await this.pastaArquivos(ctx, t, produto, false))))).reduce((a, b) => a + b, 0);
    if (semanas || arquivos) {
      const tem = [semanas && plural(semanas, 'semana de criativos', 'semanas de criativos'), arquivos && plural(arquivos, 'arquivo', 'arquivos')].filter(Boolean).join(' e ');
      throw erro(409, `Este produto já tem ${tem}. Para tirá-lo dos pedidos sem perder nada, mude a situação para "Arquivado".`);
    }
    await this.f.mover(dir, junta(ctx.dir, PASTAS.produtos, '_lixeira', `${Date.now()}-${produto}`));
    return { ok: true };
  }

  // ── cliente, perfil e textos ───────────────────────────────────────────────

  /** Cria a pasta de um cliente novo no Estúdio (no site, já fica ligada ao cliente aberto). */
  async novoCliente(d: any) {
    this.exigirGravacao();
    const nome = texto1(d.nome);
    const slug = slugify(nome);
    const pasta = nomePasta(nome);
    if (!slug || !pasta) throw erro(400, 'Informe o nome do cliente.');
    const clientes = await this.estudio.todosOsClientes();
    if (clientes.some((c) => c.slug === slug) || (await this.existe(pasta))) throw erro(409, 'Já existe um cliente com esse nome.');
    for (const sub of [PASTAS.referencias, PASTAS.modelos, PASTAS.pessoas, PASTAS.materiais, PASTAS.aprovados, PASTAS.criativos, PASTAS.aprendizados, junta(PASTAS.marca, 'assets'), PASTAS.produtos]) {
      await this.f.criarPasta(junta(pasta, sub));
    }
    const cor = /^#[0-9a-f]{6}$/i.test(d.cor ?? '') ? d.cor : '#8b8f98';
    const site = texto1(d.site);
    await this.gravarJson(junta(pasta, 'cliente.json'), { slug, nome, nomeCurto: nome, razao: '', segmento: texto1(d.segmento), responsavel: '', registro: '',
      cidade: texto1(d.cidade), atendimento: '', endereco: '', referencia: '', horario: '', urls: site ? [{ rotulo: 'Site', url: site }] : [],
      whatsapp: '', email: '', instagram: texto1(d.instagram), facebook: '', googleMeuNegocio: '',
      conformidade: REGRAS.includes(d.conformidade) ? d.conformidade : 'Meta',
      cores: { principal: cor, destaque: '#d9d9de', fundo: '#1b1c20', texto: '#ffffff', painel: cor }, fontes: { titulo: '', texto: '' },
      logo: '', logoFundo: '#ffffff', identificadores: [nome], kit: 'vazio',
      contas: { googleAds: '', metaAds: '', crm: '', crmExterno: '', ga4: '', gtm: '', pixelMeta: '' }, plataformas: [], observacoes: '', drive: {}, criadoEm: hojeBrasil() });
    await this.gravarTexto(junta(pasta, 'perfil.md'), MODELO_PERFIL(nome));
    await this.gravarTexto(junta(pasta, 'aprendizados.md'), `# Aprendizados · ${nome}\n\n> O Claude escreve aqui as conclusões depois de ler os dados (aba Aprendizados).\n`);
    this.estudio.esquecerClientes();
    let produto: string | null = null;
    if (texto1(d.produto)) {
      const ctx: Ctx = { customerId: '', slug, dir: pasta, pasta, dados: { nome } };
      produto = (await this.criarProduto(ctx, { nome: d.produto, status: 'preparando' })).produto;
    }
    return { slug, produto };
  }

  async atualizarCliente(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const arq = junta(ctx.dir, 'cliente.json');
    const c = await this.lerJson<any>(arq, {});
    for (const k of CAMPOS_CLIENTE) if (k in d) c[k] = d[k];
    if (Array.isArray(c.urls)) c.urls = c.urls.map((u: any) => ({ rotulo: texto1(u.rotulo) || 'Link', url: texto1(u.url) })).filter((u: any) => u.url);
    await this.gravarJson(arq, c);
    this.estudio.esquecerClientes();
    return { ok: true };
  }

  async salvarTexto(ctx: Ctx, qual: string, d: any) {
    if (!TEXTOS[qual]) throw erro(400, 'Texto desconhecido.');
    await this.gravarTexto(junta(ctx.dir, TEXTOS[qual]), String(d.texto ?? ''));
    return { ok: true };
  }

  async salvarTextoProduto(ctx: Ctx, produto: string, d: any) {
    await this.gravarTexto(junta(await this.pastaProduto(ctx, produto), 'aprendizados.md'), String(d.texto ?? ''));
    return { ok: true };
  }

  async salvarSecao(ctx: Ctx, d: any, produto: string | null = null) {
    const dir = produto ? await this.pastaProduto(ctx, produto) : ctx.dir;
    const arq = junta(dir, 'perfil.md');
    const atual = lerSecoes(await this.lerTexto(arq), produto ? 'produto' : 'empresa');
    const s = atual.secoes.find((x) => x.titulo === d.titulo);
    if (!s) throw erro(400, 'Seção desconhecida.');
    s.texto = String(d.texto ?? '').replace(/\r/g, '').trim();
    if (!atual.titulo) atual.titulo = produto ? (await this.lerJson<any>(junta(dir, 'produto.json'), {})).nome || produto : ctx.dados.nome;
    await this.gravarTexto(arq, montarPerfil(atual));
    return { ok: true };
  }

  // ── arquivos ───────────────────────────────────────────────────────────────

  /** Grava um envio do navegador na pasta, com nome seguro e sem sobrescrever outro arquivo. */
  private async gravarEnvio(dir: string, nomeOriginal: string, corpo: Readable) {
    this.exigirGravacao();
    const limpo = nomeSeguro(nomeOriginal);
    const { name, ext } = partesNome(limpo);
    const usados = new Set((await this.itens(dir)).map((x) => x.nome));
    let alvo = limpo;
    for (let i = 2; usados.has(alvo); i++) alvo = `${name}-${i}${ext}`;
    let bytes = 0;
    const limite = new Transform({
      transform(parte, _enc, cb) {
        bytes += parte.length;
        if (bytes > LIMITE_UPLOAD) cb(erro(413, 'Arquivo grande demais (máximo 500 MB).'));
        else cb(null, parte);
      },
    });
    corpo.on('error', (e) => limite.destroy(e));
    let falha: unknown = null;
    limite.on('error', (e) => { falha = e; });
    try {
      await this.f.gravarEnvio(junta(dir, alvo), corpo.pipe(limite));
    } catch (e) {
      throw falha ?? e;
    }
    if (falha) throw falha;
    return { arquivo: alvo };
  }

  async receberArquivo(ctx: Ctx, tipo: string, produto: string, nomeOriginal: string, corpo: Readable) {
    return this.gravarEnvio(await this.pastaArquivos(ctx, tipo, produto), nomeOriginal, corpo);
  }

  async salvarNota(ctx: Ctx, tipo: string, d: any) {
    this.exigirGravacao();
    const dir = await this.pastaArquivos(ctx, tipo, texto1(d.produto));
    const nome = baseNome(d.arquivo);
    if (!nome || !(await this.existe(junta(dir, nome)))) throw erro(404, 'Arquivo não encontrado.');
    const arq = junta(dir, '_notas.json');
    const notas = await this.lerJson<Record<string, string>>(arq, {});
    const nota = texto1(d.nota);
    if (nota) notas[nome] = nota; else delete notas[nome];
    await this.gravarJson(arq, notas);
    return { ok: true };
  }

  async paraLixeira(ctx: Ctx, tipo: string, d: any) {
    this.exigirGravacao();
    const dir = await this.pastaArquivos(ctx, tipo, texto1(d.produto));
    const nome = baseNome(d.arquivo);
    if (!nome || !visivel(nome) || !(await this.existe(junta(dir, nome)))) throw erro(404, 'Arquivo não encontrado.');
    await this.f.mover(junta(dir, nome), junta(dir, '_lixeira', `${Date.now()}-${nome}`));
    return { ok: true };
  }

  /** Arquivo que mudou de pasta: as peças (HTML/CSS) e os textos dos modelos que apontam para ele são corrigidos. */
  private async corrigirReferencias(ctx: Ctx, antigo: string, novo: string) {
    const relativo = (de: string, para: string) => {
      const a = segmentos(de), b = segmentos(para);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
    };
    const web = (rel: string) => rel.split('/').map(encodeURIComponent).join('/');
    let n = 0;
    const andar = async (dir: string): Promise<void> => {
      for (const d of await this.itens(dir)) {
        const p = junta(dir, d.nome);
        if (d.pasta) { if (d.nome !== '_lixeira') await andar(p); continue; }
        if (!/\.(html?|css)$/i.test(d.nome)) continue;
        const txt = await this.lerTexto(p);
        if (txt == null) continue;
        const velho = relativo(dir, antigo), certo = web(relativo(dir, novo));
        let out = txt;
        for (const forma of new Set([web(velho), velho])) out = out.split(forma).join(certo);
        if (out !== txt) { await this.gravarTexto(p, out); n++; }
      }
    };
    await andar(junta(ctx.dir, PASTAS.criativos));
    const arqTextos = junta(ctx.dir, PASTAS.modelos, 'textos.json');
    const t = await this.lerTexto(arqTextos);
    const tirarCliente = (p: string) => segmentos(p).slice(segmentos(ctx.dir).length).join('/');
    const [velho, certo] = [antigo, novo].map((p) => JSON.stringify(tirarCliente(p)));
    if (t?.includes(velho)) { await this.gravarTexto(arqTextos, t.split(velho).join(certo)); n++; }
    return n;
  }

  async moverArquivo(ctx: Ctx, tipo: string, d: any) {
    this.exigirGravacao();
    const de = await this.pastaArquivos(ctx, tipo, texto1(d.de)), para = await this.pastaArquivos(ctx, tipo, texto1(d.para));
    const nome = baseNome(d.arquivo);
    if (!nome || !visivel(nome) || !(await this.existe(junta(de, nome)))) throw erro(404, 'Arquivo não encontrado.');
    if (de === para) return { ok: true, arquivo: nome, corrigidas: 0 };
    const { name, ext } = partesNome(nome);
    const usados = new Set((await this.itens(para)).map((x) => x.nome));
    let alvo = nome;
    for (let i = 2; usados.has(alvo); i++) alvo = `${name}-${i}${ext}`;
    await this.f.mover(junta(de, nome), junta(para, alvo));
    const notasDe = await this.lerJson<Record<string, string>>(junta(de, '_notas.json'), {});
    if (notasDe[nome]) {
      const notasPara = await this.lerJson<Record<string, string>>(junta(para, '_notas.json'), {});
      notasPara[alvo] = notasDe[nome];
      delete notasDe[nome];
      await this.gravarJson(junta(para, '_notas.json'), notasPara);
      await this.gravarJson(junta(de, '_notas.json'), notasDe);
    }
    const corrigidas = await this.corrigirReferencias(ctx, junta(de, nome), junta(para, alvo));
    return { ok: true, arquivo: alvo, corrigidas };
  }

  // ── criativos: pedido, ajustes e aprovação ─────────────────────────────────

  async pedidoSemana(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const s = semanaDe(DATA.test(d.semana ?? '') ? d.semana : hojeBrasil());
    const porId = new Map((await this.modelosDoCliente(ctx)).lista.filter((m: any) => m.regra.status !== 'proibido').map((m: any) => [m.id, m]));
    const tipos = [...new Set(lista(d.tipos))].filter((t) => porId.has(t));
    const formatos = lista(d.formatos).filter((f) => FORMATOS_ESTUDIO[f]);
    if (!tipos.length) throw erro(400, 'Escolha pelo menos um modelo de anúncio.');
    if (!formatos.length && tipos.some((t) => porId.get(t).tipo !== 'video')) throw erro(400, 'Escolha pelo menos um formato.');
    const prod = texto1(d.produto) ? (await this.produtosDe(ctx.dir)).find((p) => p.slug === texto1(d.produto)) : null;
    if (texto1(d.produto) && !prod) throw erro(400, 'Produto não encontrado. Recarregue o painel.');
    const matsProduto = prod ? await this.listarArquivos(ctx, await this.pastaArquivos(ctx, 'materiais', prod.slug, false)) : [];

    const dir = junta(ctx.dir, PASTAS.criativos, prod?.slug ?? '', s.pasta);
    const stAntes = await this.lerJson<any>(junta(dir, 'status.json'), null);
    const sigla = !prod ? '' : stAntes ? (SIGLA.test(stAntes.sigla ?? '') ? stAntes.sigla : '') : prod.sigla;
    const modelos = tipos.map((id) => {
      const m = porId.get(id);
      return m.dono === 'estudio' ? { id, nome: m.nome, tipo: m.tipo }
        : { id, nome: m.nome, tipo: m.tipo, dono: m.dono, resumo: m.resumo, imagens: m.imagens, pasta: junta(this.pastaMeusModelos(ctx, m.dono), id) };
    });
    const pedido: any = { quando: new Date().toISOString(), produto: prod?.slug ?? '', produtoNome: prod?.nome ?? '', sigla,
      tema: texto1(d.tema), tipos, modelos, formatos, conceitos: Math.min(Math.max(Number(d.conceitos) || 3, 1), 6),
      persona: texto1(d.persona), destino: texto1(d.destino), cta: texto1(d.cta), ia: d.ia === 'sim' ? 'pode sugerir (pergunta antes de gerar)' : 'não usar',
      materiais: lista(d.materiais).filter((n) => matsProduto.some((a) => a.nome === n)).slice(0, 60),
      roteiro: String(d.roteiro ?? '').trim(), observacoes: texto1(d.observacoes) };
    const arqPedido = junta(dir, 'pedido.json');
    const atual = await this.lerJson<any>(arqPedido, { semana: { inicio: s.inicio, fim: s.fim, codigo: s.codigo }, pedidos: [] });
    atual.produto = prod?.slug ?? '';
    atual.pedidos = Array.isArray(atual.pedidos) ? atual.pedidos : [];
    atual.pedidos.push(pedido);
    await this.gravarJson(arqPedido, atual);

    const prefixo = [s.codigo, sigla].filter(Boolean).join('-');
    const conf = ctx.dados.conformidade;
    const modelosDe = (p: any) => p.modelos ?? lista(p.tipos).map((id) => ({ id, nome: nomeDoModelo(id, conf) }));
    // Caminho da semana como o Claude vê no computador do estúdio (a pasta do Drive dele).
    const dirWeb = `G:/Meu Drive/Estúdio de Criativos/${dir}`;
    const comoFazer = (p: any) => (!p.modelos?.length ? '' : `\n### Modelos escolhidos: como fazer cada um\n\n${p.modelos.map((m: any) => {
      const est = MODELO[m.id];
      if (est) {
        return `- **${m.nome}** (\`${m.id}\`): ${est.resumo} Estrutura: ${est.estrutura.join(' · ')}. Ponto de partida: ` +
          `\`node scripts/modelos.mjs ${ctx.slug} --modelo ${m.id} --em "${dirWeb}" --nome c<N>-<ângulo>\`${est.tipo === 'carrossel' ? ` (cria os ${est.slides} cards: -1 capa … -${est.slides} final)` : ''}.`;
      }
      return `- **${m.nome}** (modelo criado pelo usuário${m.dono === 'todos' ? ', vale para todos os clientes' : ''}): ${m.resumo || 'sem descrição: siga as imagens'} ` +
        `Imagens de exemplo em \`${m.pasta}/\` (pasta do estúdio): ${m.imagens?.length ? m.imagens.map((f: string) => `\`${f}\``).join(', ') : 'nenhuma ainda'}. ` +
        'Recriar o FORMATO (layout, hierarquia, tipo de imagem, quanto texto) com a marca deste cliente (cores, fontes, logo; kit em base/modelos/kit.css). ' +
        'Nunca copiar texto, logo, marca ou pessoa das imagens, nem colocar a imagem do exemplo na peça.';
    }).join('\n')}\n`);
    const item = (rotulo: string, valor: unknown) => (valor ? `- **${rotulo}:** ${String(valor).replace(/\n+/g, ' ')}\n` : '');
    const blocos = atual.pedidos.map((p: any, i: number) => `## Pedido ${i + 1}${p.tema ? ` · ${p.tema}` : ''}\n\n` +
      `Feito no painel em ${new Date(p.quando).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.\n\n` +
      item('Produto', p.produto ? `${p.produtoNome}: ler \`${PASTAS.produtos}/${p.produto}/perfil.md\`, \`produto.json\` e \`aprendizados.md\` junto com o perfil da empresa; não usar promessa, prova, público nem resultado de outro produto`
        : 'nenhum (institucional): usar só o perfil da empresa, sem promessa de produto') +
      item('Modelos de anúncio', modelosDe(p).map((m: any) => m.nome).join(', ')) +
      item('Formatos', lista(p.formatos).map((f) => `${f} (${FORMATOS_ESTUDIO[f]?.rotulo ?? f})`).join(', ')) +
      (lista(p.formatos).includes('tt9x16') ? item('TikTok', 'renderizar com --formatos tt9x16 (o kit já tira o texto da coluna de ícones da direita e da legenda embaixo). ' +
        'Peça com cara de TikTok, não de banner: pouco texto, uma frase grande, foto de gente real. Vídeo (se houver): gancho falado e escrito no 1º segundo, ' +
        'pessoa falando para a câmera, legenda na tela, som ligado, 15–30 s; texto do anúncio com até 100 caracteres. Nome do anúncio termina em -tt9x16.') : '') +
      item('Conceitos', `${p.conceitos} (ângulos diferentes)`) + item('Público/persona', p.persona || (p.produto ? 'o do perfil do produto' : 'o do perfil da empresa')) +
      item('Destino', p.destino || (p.produto ? 'a página principal do produto (produto.json › links[0])' : 'o site principal da ficha da empresa')) +
      item('CTA', p.cta || 'o padrão do perfil') + item('Imagem por IA', p.ia) +
      item('Materiais da empresa', `sempre podem entrar: os da raiz de "${PASTAS.materiais}/" e os de "marca/assets/"`) +
      (p.produto ? item('Materiais do produto', p.materiais?.length ? `só estes: ${p.materiais.map((n: string) => `"${PASTAS.materiais}/${p.produto}/${n}"`).join(', ')}`
        : `nenhum marcado: não usar os de "${PASTAS.materiais}/${p.produto}/"`) : '') +
      item(`Exemplos escolhidos (em "${PASTAS.referencias}/")`, p.referencias?.join(', ')) + item('Observações', p.observacoes) +
      comoFazer(p) + (p.roteiro ? `\n### Roteiro ou ideia\n\n${p.roteiro}\n` : '')).join('\n');
    const md = `# Semana ${rotuloSemana(s.inicio, s.fim)} · ${ctx.dados.nome} · ${prod ? prod.nome : 'institucional'}\n\n` +
      `Código da semana: **${s.codigo}**${sigla ? ` · sigla do produto: **${sigla}**` : ''}. Nome de cada anúncio e utm_content: ${prefixo}-C1-4x5 (conceito e formato no fim).\n` +
      `Objetivo de toda peça: levar a pessoa para a landing page, para o formulário e para o WhatsApp.\n\n${blocos}`;
    await this.gravarTexto(junta(dir, 'briefing.md'), md);
    const st = stAntes ?? {};
    await this.gravarJson(junta(dir, 'status.json'), { ...st, titulo: st.titulo || pedido.tema || `Semana ${rotuloSemana(s.inicio, s.fim)}`,
      produto: prod?.slug ?? '', ...(sigla ? { sigla } : {}), criado: st.criado || hojeBrasil(), semana: { inicio: s.inicio, fim: s.fim, codigo: s.codigo } });
    return { pasta: s.pasta, inicio: s.inicio, produto: prod?.slug ?? '', comando: `/criativo ${ctx.slug} semana ${s.inicio}${prod ? ` ${prod.slug}` : ''}`,
      pedido: atual.pedidos.length };
  }

  async registrarAjuste(ctx: Ctx, inicio: string, d: any) {
    this.exigirGravacao();
    const { dir } = await this.pastaSemana(ctx, inicio, texto1(d.produto));
    const texto = texto1(d.texto).replace(/\s*\n+\s*/g, ' ');
    if (!texto) throw erro(400, 'Escreva o ajuste.');
    const peca = String(d.peca ?? 'Geral').replace(/[*\n]/g, '').slice(0, 60) || 'Geral';
    const arq = junta(dir, 'feedback.md');
    const atual = (await this.lerTexto(arq)) ?? '# Ajustes pedidos\n\nO Claude marca com [x] o que já aplicou.\n\n';
    const quando = quandoBr({ day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    await this.gravarTexto(arq, `${atual.replace(/\n*$/, '\n')}- [ ] **${peca}** (${quando}): ${texto}\n`);
    return { ok: true };
  }

  /** Aprovar = registrar em aprovados.json e copiar o PNG para "3. Criativos aprovados/<produto>/<semana>/". */
  async aprovar(ctx: Ctx, inicio: string, d: any) {
    this.exigirGravacao();
    const { dir, nome, produto } = await this.pastaSemana(ctx, inicio, texto1(d.produto));
    const arq = junta(dir, 'aprovados.json');
    const aprovados = new Set(lista(await this.lerJson<string[]>(arq, [])));
    const id = String(d.peca ?? '');
    if (!/^png[^/\\]*\/[^/\\]+\.png$/i.test(id) || !(await this.existe(junta(dir, id)))) throw erro(404, 'Peça não encontrada.');
    const destinoDir = junta(ctx.dir, PASTAS.aprovados, produto, nome);
    const s = semanaDe(inicio);
    const st = await this.lerJson<any>(junta(dir, 'status.json'), {});
    const p = (await this.pecasDe(ctx, dir, s.codigo, SIGLA.test(st.sigla ?? '') ? st.sigla : '')).find((x) => x.id === id);
    const destino = junta(destinoDir, p?.anuncio ? `${p.anuncio}.png` : baseNome(id));
    if (d.aprovado) {
      aprovados.add(id);
      await this.f.copiar(junta(dir, id), destino);
    } else {
      aprovados.delete(id);
      await this.f.apagar(destino).catch(() => undefined);
      await this.f.apagar(junta(destinoDir, baseNome(id))).catch(() => undefined);
    }
    await this.gravarJson(arq, [...aprovados].sort());
    return { aprovados: [...aprovados] };
  }

  // ── postagens ──────────────────────────────────────────────────────────────

  private pastaPostagens(ctx: Ctx) {
    return junta(ctx.dir, PASTAS.postagens);
  }

  private async pastaSemanaPostagens(ctx: Ctx, inicio: string) {
    if (!DATA.test(inicio ?? '')) throw erro(400, 'Semana inválida.');
    const s = (await this.listarSemanasPostagens(ctx.dir)).find((x) => x.nome.startsWith(`${inicio} a `));
    if (!s) throw erro(404, 'Semana de postagens não encontrada.');
    return s;
  }

  private async artesDe(ctx: Ctx, dir: string) {
    const ordem = Object.keys(FORMATOS_ESTUDIO);
    const out: any[] = [];
    for (const f of await this.itens(junta(dir, 'png'))) {
      if (f.pasta || !/\.png$/i.test(f.nome) || !visivel(f.nome)) continue;
      const partes = f.nome.replace(/\.png$/i, '').split('__');
      const formato = partes.length > 1 ? partes[partes.length - 1] : '';
      const n = partes[0].match(/^p(\d+)(?=-|$)/i);
      if (!n) continue;
      out.push({ id: `png/${f.nome}`, post: `P${Number(n[1])}`, base: partes[0], formato, rotulo: FORMATOS_ESTUDIO[formato]?.rotulo ?? formato,
        w: FORMATOS_ESTUDIO[formato]?.w, h: FORMATOS_ESTUDIO[formato]?.h, url: this.url(ctx, junta(dir, 'png', f.nome), f.modificado) });
    }
    return out.sort((a, b) => Number(a.post.slice(1)) - Number(b.post.slice(1)) || a.base.localeCompare(b.base, 'pt', { numeric: true })
      || ordem.indexOf(a.formato) - ordem.indexOf(b.formato));
  }

  private async semanaPostagens(ctx: Ctx, { nome, dir }: { nome: string; dir: string }) {
    const [, inicio, fim] = nome.match(PASTA_SEMANA) as RegExpMatchArray;
    const s = semanaDe(inicio);
    const [status, pedido, planoTexto, briefing, roteiros, feedback, aprovados, artes] = await Promise.all([
      this.lerJson<any>(junta(dir, 'status.json'), {}), this.lerJson<any>(junta(dir, 'pedido.json'), null), this.lerTexto(junta(dir, 'plano.json')),
      this.lerTexto(junta(dir, 'briefing.md')), this.lerTexto(junta(dir, 'roteiros.md')), this.lerTexto(junta(dir, 'feedback.md')),
      this.lerJson<string[]>(junta(dir, 'aprovados.json'), []), this.artesDe(ctx, dir)]);
    const pl = normalizarPlano(parseJson(planoTexto) ?? null);
    const posts = pl?.posts ?? [];
    const validos = lista(aprovados).filter((id) => posts.some((p: any) => p.id === id));
    const etapa = posts.length && validos.length >= posts.length ? 'aprovado' : artes.length ? 'artes' : posts.length ? 'plano' : 'pedido';
    return { inicio, fim, codigo: s.codigo, pasta: nome, rotulo: rotuloSemana(inicio, fim), atual: s.inicio === semanaDe().inicio,
      titulo: status.titulo || null, tema: pedido?.pedidos?.at(-1)?.tema || status.titulo || null, etapa, pedido, plano: pl,
      erroPlano: !!planoTexto && !pl, briefing, roteiros, feedback,
      pendentes: contarPendentes(feedback), aprovados: validos, artes, pastaAprovados: `${PASTAS.postagensAprovadas} / ${nome}`,
      automacoes: Array.isArray(status.automacoes) ? status.automacoes : [] };
  }

  private async radarDe(dir: string, social: any) {
    const [texto, conc, coments, autom] = await Promise.all([this.lerTexto(junta(dir, 'radar.json')),
      this.lerJson<any>(junta(dir, 'dados', 'concorrentes.json'), null), this.lerJson<any>(junta(dir, 'dados', 'comentarios.json'), null),
      this.lerJson<any>(junta(dir, 'dados', 'automacoes.json'), {})]);
    const conteudo = normalizarRadar(parseJson(texto) ?? null);
    return { conteudo, erro: texto?.trim() && !conteudo ? 'O radar.json está com erro de formato.' : null,
      idadeDias: diasDesde(conteudo?.atualizado), numeros: conc?.perfis ?? [], numerosColetado: conc?.coletado ?? null,
      comentarios: coments ? { coletado: coments.coletado, postsLidos: coments.postsLidos ?? 0, total: coments.total ?? 0, erro: coments.erro ?? null } : null,
      perfis: (Array.isArray(social.concorrentes) ? social.concorrentes : []).map(arrobaRede).filter(Boolean),
      automatico: !!social.radarAutomatico, ultimaAutomacao: (autom?.automacoes ?? []).at(-1) ?? null };
  }

  private async postagensDe(ctx: Ctx, _produtos?: any[]) {
    const dir = this.pastaPostagens(ctx);
    const [estrategia, social, dados, prints, infos] = await Promise.all([
      this.lerTexto(junta(dir, 'estrategia.md')), this.lerJson<any>(junta(dir, 'social.json'), {}), this.lerJson<any>(junta(dir, 'dados', 'dados.json'), null),
      this.listarArquivos(ctx, junta(dir, 'prints')), this.listarSemanasPostagens(ctx.dir)]);
    const semanas = await Promise.all(infos.sort((a, b) => b.nome.localeCompare(a.nome)).map((i) => this.semanaPostagens(ctx, i)));
    for (const p of dados?.posts ?? []) if (p.miniatura) p.miniaturaUrl = this.url(ctx, junta(dir, 'dados', p.miniatura));
    const es = lerSecoes(estrategia, 'social');
    return { estrategia: estrategia ?? '', estrategiaSecoes: es, pronto: pronto(es.secoes),
      social: { tiktok: '', quemGrava: '', horarios: '', observacoes: '', ...social, ritmo: ritmoDe(social),
        frequencia: { ...frequenciaDoRitmo(ritmoDe(social)), ...(social.frequencia ?? {}) } },
      dados, prints, semanas, radar: await this.radarDe(dir, social), tipos: TIPOS_POST, objetivos: OBJETIVOS_POST, ritmos: RITMOS };
  }

  async salvarRadar(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const arq = junta(this.pastaPostagens(ctx), 'social.json');
    const atual = await this.lerJson<any>(arq, {});
    const novo = { ...atual };
    if ('concorrentes' in d) {
      const arrobas = (Array.isArray(d.concorrentes) ? d.concorrentes : String(d.concorrentes ?? '').split(/[\s,;]+/)).map(arrobaRede).filter(Boolean);
      const unicos = new Map<string, string>();
      for (const a of arrobas) if (!unicos.has(a.toLowerCase())) unicos.set(a.toLowerCase(), a);
      novo.concorrentes = [...unicos.values()].slice(0, 12);
    }
    if ('automatico' in d) novo.radarAutomatico = !!d.automatico;
    await this.gravarJson(arq, novo);
    return { ok: true, concorrentes: novo.concorrentes ?? [], automatico: !!novo.radarAutomatico };
  }

  async salvarSocial(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const arq = junta(this.pastaPostagens(ctx), 'social.json');
    const atual = await this.lerJson<any>(arq, {});
    const frequencia: Record<string, number> = {};
    for (const k of Object.keys(TIPOS_POST)) frequencia[k] = Math.min(Math.max(parseInt(d.frequencia?.[k], 10) || 0, 0), 21);
    const ritmo = d.ritmo === 'leve' || d.ritmo === 'completo' ? d.ritmo : ritmoDe(atual);
    await this.gravarJson(arq, { ...atual, tiktok: arrobaRede(d.tiktok), ritmo, frequencia, quemGrava: texto1(d.quemGrava), horarios: texto1(d.horarios), observacoes: texto1(d.observacoes) });
    if ('instagram' in d) await this.atualizarCliente(ctx, { instagram: arrobaRede(d.instagram) });
    return { ok: true };
  }

  async salvarSecaoSocial(ctx: Ctx, d: any) {
    const arq = junta(this.pastaPostagens(ctx), 'estrategia.md');
    const atual = lerSecoes(await this.lerTexto(arq), 'social');
    const s = atual.secoes.find((x) => x.titulo === d.titulo);
    if (!s) throw erro(400, 'Seção desconhecida.');
    s.texto = String(d.texto ?? '').replace(/\r/g, '').trim();
    if (!atual.titulo) atual.titulo = `Estratégia do perfil · ${ctx.dados.nome}`;
    await this.gravarTexto(arq, montarPerfil(atual));
    return { ok: true };
  }

  async pedidoPostagens(ctx: Ctx, d: any) {
    this.exigirGravacao();
    const s = semanaDe(DATA.test(d.semana ?? '') ? d.semana : hojeBrasil());
    const produtos = await this.produtosDe(ctx.dir);
    const radar = normalizarRadar(await this.lerJson<any>(junta(this.pastaPostagens(ctx), 'radar.json'), null));
    const marcados = (radar?.roteiros ?? []).filter((x: any) => lista(d.roteiros).includes(x.id));
    const pedidosFoco = [...lista(d.produtos), ...marcados.map((x: any) => (produtos.some((p) => p.slug === x.produto) ? x.produto : 'empresa'))];
    const focos = [...new Set(pedidosFoco)].map((x) => (x === 'empresa' ? { slug: '', nome: 'a empresa (institucional)' } : produtos.find((p) => p.slug === x)))
      .filter(Boolean) as any[];
    if (!focos.length) throw erro(400, 'Escolha pelo menos um produto ou a empresa.');
    const quantidades: Record<string, number> = {};
    for (const k of Object.keys(TIPOS_POST)) quantidades[k] = Math.min(Math.max(parseInt(d.quantidades?.[k], 10) || 0, 0), 14);
    if (!Object.values(quantidades).some(Boolean)) throw erro(400, 'Peça pelo menos uma postagem.');
    const dir = junta(this.pastaPostagens(ctx), s.pasta);
    const pedido: any = { quando: new Date().toISOString(), objetivo: OBJETIVOS_POST[d.objetivo] ? d.objetivo : 'clientes',
      produtos: focos.map((f) => f.slug || 'empresa'), produtosNomes: focos.map((f) => f.nome), quantidades,
      gravar: d.gravar === 'nao' ? 'nao' : 'sim', ia: d.ia === 'sim' ? 'pode sugerir (pergunta antes de gerar)' : 'não usar',
      tema: texto1(d.tema), datas: texto1(d.datas), ideias: String(d.ideias ?? '').trim(), observacoes: texto1(d.observacoes),
      ...(marcados.length ? { roteiros: marcados } : {}) };
    const arqPedido = junta(dir, 'pedido.json');
    const atual = await this.lerJson<any>(arqPedido, { semana: { inicio: s.inicio, fim: s.fim, codigo: s.codigo }, pedidos: [] });
    atual.pedidos = Array.isArray(atual.pedidos) ? atual.pedidos : [];
    atual.pedidos.push(pedido);
    await this.gravarJson(arqPedido, atual);

    const social = await this.lerJson<any>(junta(this.pastaPostagens(ctx), 'social.json'), {});
    const item = (rotulo: string, valor: unknown) => (valor ? `- **${rotulo}:** ${String(valor).replace(/\n+/g, ' ')}\n` : '');
    const qtdTexto = (q: Record<string, number>) => Object.entries(q).filter(([, n]) => n).map(([k, n]) => (k === 'stories' ? `stories em ${n} dia(s)` : `${n} ${TIPOS_POST[k]}`)).join(', ');
    const focoTexto = (p: any) => p.produtos.map((slugP: string, i: number) => (slugP === 'empresa' ? 'a empresa (institucional: só o perfil da empresa, sem promessa de produto)'
      : `${p.produtosNomes[i]} (ler \`${PASTAS.produtos}/${slugP}/perfil.md\`, \`produto.json\` e \`aprendizados.md\`)`)).join('; ');
    const blocos = atual.pedidos.map((p: any, i: number) => `## Pedido ${i + 1}${p.tema ? ` · ${p.tema}` : ''}\n\n` +
      `Feito no painel em ${new Date(p.quando).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.\n\n` +
      item('Objetivo da semana', OBJETIVOS_POST[p.objetivo]) + item('Em foco', focoTexto(p)) +
      item('Quantidades', qtdTexto(p.quantidades ?? {})) +
      item('Vídeo', p.gravar === 'nao' ? 'ninguém grava esta semana: Reels e TikToks só com imagens, texto na tela, b-roll dos Materiais e narração opcional; nada de pedir rosto'
        : `alguém grava${social.quemGrava ? ` (${social.quemGrava})` : ''}: Reels e TikToks com a pessoa falando para a câmera; roteiro curto e fácil de gravar no celular`) +
      item('Datas da semana', p.datas) + item('Imagem por IA', p.ia) +
      item('Materiais', `os da empresa sempre ("${PASTAS.materiais}/" sem subpasta e "marca/assets/"); os de um produto (\`${PASTAS.materiais}/<produto>/\`) só nas postagens daquele produto`) +
      item('Observações', p.observacoes) + (p.ideias ? `\n### Ideias ou roteiro\n\n${p.ideias}\n` : '') +
      (p.roteiros?.length ? `\n### Roteiros do radar para produzir\n\nO usuário marcou estes roteiros do Radar de conteúdo: entram na semana como estão (encaixar no calendário, fazer a arte, ajustar o texto ao produto e à conformidade). Contam dentro das quantidades pedidas. No plano.json, a postagem leva \`"radar": "<id>"\`.\n\n` +
        p.roteiros.map((x: any) => roteiroMarkdown(normalizarRadar({ roteiros: [x] })!.roteiros[0], x.produto === 'empresa' ? 'Empresa' : produtos.find((q) => q.slug === x.produto)?.nome ?? x.produto)).join('\n') : '')).join('\n');
    const insta = ctx.dados.instagram ? `@${String(ctx.dados.instagram).replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@+/, '')}` : '⟶ sem @ na ficha';
    const md = `# Postagens · semana ${rotuloSemana(s.inicio, s.fim)} · ${ctx.dados.nome}\n\n` +
      `Código da semana: **${s.codigo}**. Cada postagem: ${s.codigo}-P1, ${s.codigo}-P2… na ordem do calendário (segunda primeiro).\n` +
      `Objetivo de toda postagem: trazer clientes (conversa no Direct, no WhatsApp ou clique no link da bio), com conteúdo que o público quer ver.\n` +
      `Perfis: Instagram ${insta}${social.tiktok ? ` · TikTok ${social.tiktok}` : ''}. ` +
      `Ler antes: \`${PASTAS.postagens}/estrategia.md\`, \`${PASTAS.postagens}/radar.json\` (Radar de conteúdo: perguntas dos comentários, o que trouxe seguidor, o que bomba nos perfis do nicho e roteiros prontos; se tiver 14 dias ou mais ou não existir, atualizar antes com o modo radar), \`${PASTAS.postagens}/dados/dados.json\` (se houver), os prints de \`${PASTAS.postagens}/prints/\` e o plano.json das últimas semanas.\n` +
      `Entregar nesta pasta: \`plano.json\` (o calendário; formato em CLAUDE.md › Postagens), as artes \`p1-<assunto>.html\`… renderizadas e \`roteiros.md\` quando houver vídeo.\n\n${blocos}`;
    await this.gravarTexto(junta(dir, 'briefing.md'), md);
    const st = await this.lerJson<any>(junta(dir, 'status.json'), {});
    await this.gravarJson(junta(dir, 'status.json'), { ...st, titulo: st.titulo || pedido.tema || `Postagens ${rotuloSemana(s.inicio, s.fim)}`,
      criado: st.criado || hojeBrasil(), semana: { inicio: s.inicio, fim: s.fim, codigo: s.codigo } });
    return { inicio: s.inicio, comando: `/criativo ${ctx.slug} postagens ${s.inicio}`, pedido: atual.pedidos.length };
  }

  async ajustePostagem(ctx: Ctx, inicio: string, d: any) {
    this.exigirGravacao();
    const { dir } = await this.pastaSemanaPostagens(ctx, inicio);
    const texto = texto1(d.texto).replace(/\s*\n+\s*/g, ' ');
    if (!texto) throw erro(400, 'Escreva o ajuste.');
    const post = ID_POST.test(String(d.post ?? '')) ? d.post : 'Geral';
    const arq = junta(dir, 'feedback.md');
    const atual = (await this.lerTexto(arq)) ?? '# Ajustes pedidos\n\nO Claude marca com [x] o que já aplicou. P1, P2… = a postagem; Geral = a semana toda.\n\n';
    const quando = quandoBr({ day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    await this.gravarTexto(arq, `${atual.replace(/\n*$/, '\n')}- [ ] **${post}** (${quando}): ${texto}\n`);
    return { ok: true };
  }

  /** Aprovar uma postagem: copia as artes e um legenda.txt para "4. Postagens aprovadas/<semana>/<código> <tipo>/". */
  async aprovarPostagem(ctx: Ctx, inicio: string, d: any) {
    this.exigirGravacao();
    const info = await this.pastaSemanaPostagens(ctx, inicio);
    const sem = await this.semanaPostagens(ctx, info);
    const post = sem.plano?.posts.find((p: any) => p.id === d.post);
    if (!post) throw erro(404, 'Postagem não encontrada no plano.');
    const codigo = `${sem.codigo}-${post.id}`;
    const destino = junta(ctx.dir, PASTAS.postagensAprovadas, info.nome, `${codigo} ${TIPOS_POST[post.tipo]}`);
    const aprovados = new Set(sem.aprovados);
    if (d.aprovado) {
      aprovados.add(post.id);
      for (const a of sem.artes.filter((x: any) => x.post === post.id)) {
        const resto = a.base.replace(/^p\d+-?/i, '');
        await this.f.copiar(junta(info.dir, a.id), junta(destino, `${codigo}${resto ? `-${resto}` : ''}-${a.formato}.png`));
      }
      const quando = post.dia ? new Date(`${post.dia}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }) : '';
      const linhas = [`${codigo} · ${post.titulo ?? ''}`.trim(), [quando, post.hora, TIPOS_POST[post.tipo], post.redes.map((r: string) => (r === 'tiktok' ? 'TikTok' : 'Instagram')).join(' + ')].filter(Boolean).join(' · '),
        '', 'LEGENDA', String(post.legenda ?? '').trim(), post.cta ? `\n${post.cta}` : '', post.hashtags ? `\n${post.hashtags}` : ''];
      if (post.roteiro) linhas.push('', 'ROTEIRO', String(post.roteiro).trim());
      if (Array.isArray(post.stories) && post.stories.length) linhas.push('', 'STORIES', ...post.stories.map((q: any, i: number) => `${i + 1}. ${q.texto ?? ''}${q.figurinha ? ` [figurinha: ${q.figurinha}]` : ''}`));
      await this.gravarTexto(junta(destino, 'legenda.txt'), linhas.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
    } else {
      aprovados.delete(post.id);
      await this.f.apagar(destino).catch(() => undefined);
    }
    await this.gravarJson(junta(info.dir, 'aprovados.json'), [...aprovados].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
    return { aprovados: [...aprovados] };
  }

  // ── o que o computador do estúdio faz ──────────────────────────────────────

  /** md5 de cada arquivo que o computador precisa ter igual antes de começar. */
  private async espera(...rels: string[]): Promise<EsperaArquivo[]> {
    const out = await Promise.all(rels.map(async (rel) => ({ rel, md5: (await this.f.md5(rel).catch(() => null)) ?? '' })));
    return out.filter((e) => e.md5);
  }

  private pedirAoComputador(ctx: Ctx, acao: string, params: Record<string, unknown>, esperar: EsperaArquivo[] = []) {
    return this.trabalhos.pedir({ customerId: ctx.customerId, slug: ctx.slug, acao, params, esperar });
  }

  async renderizar(ctx: Ctx, inicio: string, d: any) {
    const s = await this.pastaSemana(ctx, inicio, texto1(d.produto));
    return this.pedirAoComputador(ctx, 'render', { pasta: s.dir, inicio, produto: s.produto });
  }

  async renderizarPostagens(ctx: Ctx, inicio: string) {
    const s = await this.pastaSemanaPostagens(ctx, inicio);
    return this.pedirAoComputador(ctx, 'render-postagens', { pasta: s.dir, inicio });
  }

  async gerarModelos(ctx: Ctx) {
    return this.pedirAoComputador(ctx, 'modelos', {}, await this.espera(junta(ctx.dir, 'cliente.json'), junta(ctx.dir, PASTAS.modelos, 'textos.json')));
  }

  async coletar(ctx: Ctx) {
    const produtos = await this.produtosDe(ctx.dir);
    return this.pedirAoComputador(ctx, 'aprendizados', {},
      await this.espera(junta(ctx.dir, 'cliente.json'), ...produtos.map((p) => junta(ctx.dir, PASTAS.produtos, p.slug, 'produto.json'))));
  }

  async coletarSocial(ctx: Ctx) {
    return this.pedirAoComputador(ctx, 'social', {}, await this.espera(junta(ctx.dir, 'cliente.json'), junta(this.pastaPostagens(ctx), 'social.json')));
  }

  async claudeNaSemana(ctx: Ctx, inicio: string, d: any) {
    const s = await this.pastaSemana(ctx, inicio, texto1(d.produto));
    const acao = String(d.acao ?? 'ajustes');
    if (acao !== 'ajustes') throw erro(400, 'Ação desconhecida.');
    const feedback = await this.lerTexto(junta(s.dir, 'feedback.md'));
    if (!contarPendentes(feedback)) throw erro(400, 'Não há ajustes pendentes nesta semana.');
    return this.pedirAoComputador(ctx, 'ajustes', { pasta: s.dir, inicio, produto: s.produto }, await this.espera(junta(s.dir, 'feedback.md')));
  }

  async claudeNasPostagens(ctx: Ctx, inicio: string) {
    const s = await this.pastaSemanaPostagens(ctx, inicio);
    const feedback = await this.lerTexto(junta(s.dir, 'feedback.md'));
    if (!contarPendentes(feedback)) throw erro(400, 'Não há ajustes pendentes nesta semana.');
    return this.pedirAoComputador(ctx, 'ajustes-postagens', { pasta: s.dir, inicio }, await this.espera(junta(s.dir, 'feedback.md')));
  }

  async claudeNoRadar(ctx: Ctx) {
    const dir = this.pastaPostagens(ctx);
    return this.pedirAoComputador(ctx, 'radar', { pasta: dir }, await this.espera(junta(dir, 'social.json'), junta(ctx.dir, 'cliente.json')));
  }

  // ── abrir pasta (no Google Drive, em outra aba) ────────────────────────────

  async abrirPasta(ctx: Ctx, d: any) {
    const produto = texto1(d.produto);
    let alvo: string;
    const criar = async (rel: string) => { if (this.f.podeGravar) await this.f.criarPasta(rel).catch(() => undefined); return rel; };
    if (d.semana && d.area === 'postagens') alvo = (await this.pastaSemanaPostagens(ctx, d.semana)).dir;
    else if (d.sub === 'postagens') alvo = await criar(this.pastaPostagens(ctx));
    else if (d.sub === 'postagens-aprovadas') alvo = junta(ctx.dir, PASTAS.postagensAprovadas);
    else if (d.semana) alvo = (await this.pastaSemana(ctx, d.semana, produto)).dir;
    else if (TIPOS_ARQ.includes(d.sub)) alvo = await criar(await this.pastaArquivos(ctx, d.sub, produto));
    else if (d.sub === 'aprovados' && produto) alvo = junta(ctx.dir, PASTAS.aprovados, produto);
    else if (d.sub === 'modelo') alvo = (await this.modeloDoUsuario(ctx, d.modelo)).dir;
    else if (produto) alvo = await this.pastaProduto(ctx, produto);
    else {
      const alvos: Record<string, string> = { modelos: PASTAS.modelos, aprovados: PASTAS.aprovados, aprendizados: PASTAS.aprendizados, produtos: PASTAS.produtos };
      alvo = junta(ctx.dir, alvos[d.sub] ?? '');
    }
    const url = await this.f.linkPasta(alvo).catch(() => null);
    if (!url) throw erro(404, 'Pasta não encontrada no Google Drive (ela ainda não existe).');
    return { ok: true, url };
  }
}
