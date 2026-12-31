import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { TrackedUrlsService } from '../tracked-urls/tracked-urls.service';
import { AvaliacaoSalva, EstudioBanco, StatusAvaliacao, TipoAvaliado } from './estudio-banco';
import { ArquivoAberto, criarFonte, FonteDinamica, FonteEstudio, segmentos } from './estudio-fonte';
import { ehAudio, gravacaoDoArquivo, impressaoRoteiro, lerRoteiros, PASTA_GRAVACOES, RoteiroVideo } from './estudio-roteiros';
import {
  FORMATOS, PASTA_SEMANA, SIGLA, SLUG, STATUS_PRODUTO, TIPOS_POST,
  arrobaRede, chaveRadar, codigoPeca, coletaAutomaticaLigada, diasAntes, diasDesde, hojeBrasil, impressao, itemDaPeca,
  lerJsonSeguro, normalizarPlano, normalizarRadar, ordemFormato, rotuloSemana, semanaDe, texto1,
} from './estudio-util';

export interface ClienteEstudio {
  /** Nome da pasta do cliente dentro de "Estúdio de Criativos". */
  pasta: string;
  slug: string;
  ficha: any;
}

/** O que o site recebe da avaliação do cliente sobre uma peça ou postagem. */
export interface AvaliacaoPublica {
  status: StatusAvaliacao;
  comentario: string;
  autor: 'cliente' | 'equipe';
  atualizadoEm: string;
  /** A peça mudou depois da avaliação (nova versão): o cliente precisa olhar de novo. */
  desatualizada: boolean;
}

/** Um vídeo de anúncio da semana: o roteiro para o cliente gravar e as gravações que ele já mandou. */
export interface VideoPublico {
  /** null = a peça é um vídeo, mas o roteiros.md da semana não tem o bloco dela. */
  roteiro: RoteiroVideo | null;
  gravacoes: { arquivo: string; nome: string; audio: boolean; tamanho: number; em: string; url: string }[];
}

type Contexto =
  | { ok: true; c: ClienteEstudio }
  | { ok: false; codigo: 'sem-fonte' | 'sem-vinculo' | 'erro'; motivo: string };

const MOTIVOS = {
  'sem-fonte': 'O site ainda não está ligado ao Google Drive do Estúdio de Criativos.',
  'sem-vinculo': 'Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.',
  erro: 'Não deu para ler os arquivos do Estúdio agora. Tente de novo em alguns minutos.',
} as const;

const IMAGEM = /\.(png|jpe?g|webp)$/i;
const TIPO_IMAGEM: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
/**
 * O que o Estúdio completo do site abre por endereço assinado (Materiais, prints, modelos):
 * imagens, vídeos e PDF. SVG vai com CSP "sandbox" (ver EstudioArquivoController).
 */
const TIPO_ARQUIVO: Record<string, string> = {
  ...TIPO_IMAGEM, gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg',
};
/** Acima disto o arquivo vai em partes (não passa inteiro pela memória do servidor). */
const LIMITE_INTEIRO = 4 * 1024 * 1024;
/** Miniaturas dos posts coletados pelo servidor (ficam no banco, não no Drive). */
const PASTA_MIDIA_BANCO = '__midia__';
/** Endereços de imagem assinados valem 6 horas (o site recarrega os dados bem antes disso). */
const VALIDADE_ASSINATURA_S = 6 * 3600;
const SEMANAS_CRIATIVOS = 10;
const SEMANAS_POSTAGENS = 8;
/** Semanas olhadas no resumo das avaliações (Visão geral). */
const SEMANAS_RESUMO = 4;

const quando = (iso: unknown) => Date.parse(texto1(iso)) || 0;

/** Semanas de criativos enviadas ao cliente, guardadas no banco: { "<produto ou _>:<início>": { em } }. */
type EnviosCriativos = Record<string, { em: string }>;
const TIPO_ENVIO_CRIATIVOS = 'criativos-envio';

/** Chave da semana de criativos (a mesma das avaliações): "<produto ou _>:<início>". */
const chaveSemanaCriativos = (info: { produto: string; nome: string }) =>
  `${info.produto || '_'}:${(info.nome.match(PASTA_SEMANA) as RegExpMatchArray)[1]}`;

/**
 * Leitura do Estúdio de Criativos para o site (www.produtoraarion.com.br): ficha do
 * cliente, semanas de criativos e de postagens, números do Instagram e o Radar de
 * conteúdo. Cada cliente do CRM (customerId) é ligado à pasta dele no Estúdio pela
 * escolha feita no site (estudio_vinculos), pelo campo `contas.crm` do cliente.json
 * ou, na falta, pela conta do Google Ads.
 *
 * O Drive é só leitura. O que nasce no site (a avaliação do cliente, a coleta semanal
 * do servidor) fica no banco (EstudioBanco). Imagens saem por endereços assinados
 * (HMAC), porque <img> não manda o token de login: o endereço só é gerado depois do
 * guard de login e do isolamento por cliente, e expira.
 */
@Injectable()
export class EstudioService {
  private readonly logger = new Logger('Estudio');
  private readonly fonte: FonteDinamica;
  private readonly chave: Buffer;
  private readonly coletaAutomatica: boolean;
  private readonly comIa: boolean;
  private clientesCache: { exp: number; lista: Promise<ClienteEstudio[]> } | null = null;
  private vinculosCache: { exp: number; mapa: Promise<Map<string, string>> } | null = null;

  constructor(
    config: ConfigService,
    private readonly trackedUrls: TrackedUrlsService,
    private readonly banco: EstudioBanco,
  ) {
    const get = (k: string) => config.get<string>(k);
    this.fonte = new FonteDinamica(criarFonte(get, this.logger));
    const segredo = get('ESTUDIO_URL_SECRET') || get('SUPABASE_SECRET_KEY') || randomBytes(32).toString('hex');
    this.chave = createHmac('sha256', segredo).update('estudio-arquivos-v1').digest();
    this.coletaAutomatica = coletaAutomaticaLigada(get);
    this.comIa = !!get('ANTHROPIC_API_KEY')?.trim();
    this.logger.log(`Fonte dos arquivos do Estúdio: ${this.fonte.tipo}`);
  }

  // ── fonte dos arquivos ───────────────────────────────────────────────────

  /** A fonte em uso (o Estúdio completo do site lê e grava por ela). */
  get arquivos(): FonteEstudio {
    return this.fonte;
  }

  /** Passa a usar outra fonte (o Drive com o login da conta dona) ou volta à da conta de serviço (null). */
  usarFonte(nova: FonteEstudio | null) {
    this.fonte.trocar(nova);
    this.clientesCache = null;
    this.logger.log(`Fonte dos arquivos do Estúdio: ${this.fonte.tipo}${this.fonte.podeGravar ? ' (grava)' : ' (só leitura)'}`);
  }

  /** Esquece a lista de clientes guardada (depois que o site muda um cliente.json). */
  esquecerClientes() {
    this.clientesCache = null;
  }

  /** Todas as pastas de cliente do Estúdio (para não criar um nome repetido). */
  todosOsClientes(): Promise<ClienteEstudio[]> {
    return this.clientes();
  }

  // ── clientes ──────────────────────────────────────────────────────────────

  private clientes(): Promise<ClienteEstudio[]> {
    if (this.clientesCache && this.clientesCache.exp > Date.now()) return this.clientesCache.lista;
    const lista = (async () => {
      const raiz = await this.fonte.listar('');
      const pastas = raiz.filter((e) => e.pasta && !e.nome.startsWith('_') && !e.nome.startsWith('.'));
      const lidos = await Promise.all(
        pastas.map(async (p) => {
          const ficha = lerJsonSeguro(await this.fonte.lerTexto(`${p.nome}/cliente.json`));
          return ficha?.slug ? { pasta: p.nome, slug: String(ficha.slug), ficha } : null;
        }),
      );
      return lidos.filter((x): x is ClienteEstudio => !!x);
    })();
    this.clientesCache = { exp: Date.now() + 120_000, lista };
    lista.catch(() => { this.clientesCache = null; });
    return lista;
  }

  /** Pastas ligadas pelo site (customerId → slug). Sem banco, segue sem elas. */
  private vinculos(): Promise<Map<string, string>> {
    if (this.vinculosCache && this.vinculosCache.exp > Date.now()) return this.vinculosCache.mapa;
    const mapa = this.banco.vinculos().catch((e) => {
      this.logger.warn(`Vínculos do Estúdio indisponíveis: ${(e as Error).message}`);
      return new Map<string, string>();
    });
    this.vinculosCache = { exp: Date.now() + 60_000, mapa };
    return mapa;
  }

  /** A escolha feita no site vale primeiro; depois `contas.crm`; por último a conta do Google Ads. */
  private acharCliente(lista: ClienteEstudio[], vinculos: Map<string, string>, id: string): ClienteEstudio | undefined {
    const escolhida = vinculos.get(id);
    if (escolhida) {
      const c = lista.find((x) => x.slug === escolhida);
      if (c) return c;
    }
    // Uma pasta ligada pelo site a outro cliente não vale para este (cada pasta é de um cliente só).
    const deOutros = new Set([...vinculos].filter(([cid]) => cid !== id).map(([, slug]) => slug));
    const livres = lista.filter((x) => !deOutros.has(x.slug));
    const digitos = id.replace(/\D/g, '');
    return (
      livres.find((x) => texto1(x.ficha?.contas?.crm) === id) ??
      (digitos.length >= 8 ? livres.find((x) => texto1(x.ficha?.contas?.googleAds).replace(/\D/g, '') === digitos) : undefined)
    );
  }

  private async contexto(customerId: string): Promise<Contexto> {
    if (this.fonte.tipo === 'nenhuma') return { ok: false, codigo: 'sem-fonte', motivo: MOTIVOS['sem-fonte'] };
    const id = texto1(customerId);
    try {
      const [lista, vinculos] = await Promise.all([this.clientes(), this.vinculos()]);
      const c = this.acharCliente(lista, vinculos, id);
      return c ? { ok: true, c } : { ok: false, codigo: 'sem-vinculo', motivo: MOTIVOS['sem-vinculo'] };
    } catch (e) {
      this.logger.warn(`Leitura do Estúdio falhou: ${(e as Error).message}`);
      return { ok: false, codigo: 'erro', motivo: MOTIVOS.erro };
    }
  }

  private semVinculo(ctx: Exclude<Contexto, { ok: true }>) {
    return { fonte: this.fonte.tipo, vinculado: false, codigo: ctx.codigo, motivo: ctx.motivo };
  }

  private async json<T = any>(rel: string): Promise<T | null> {
    return lerJsonSeguro<T>(await this.fonte.lerTexto(rel));
  }

  private async existe(rel: string): Promise<boolean> {
    const partes = segmentos(rel);
    const nome = partes.pop();
    return (await this.fonte.listar(partes.join('/'))).some((e) => e.nome === nome);
  }

  /** Coleta do servidor guardada no banco (null se não houver ou se o banco falhar). */
  private async doBanco<T = any>(customerId: string, tipo: string): Promise<{ dados: T; atualizadoEm: string } | null> {
    return this.banco.coleta<T>(customerId, tipo).catch(() => null);
  }

  // ── para a coleta semanal (EstudioColetaService) ─────────────────────────

  async clienteDo(customerId: string): Promise<ClienteEstudio | null> {
    const ctx = await this.contexto(customerId);
    return ctx.ok ? ctx.c : null;
  }

  lerTexto(rel: string): Promise<string | null> {
    return this.fonte.lerTexto(rel);
  }

  lerJson<T = any>(rel: string): Promise<T | null> {
    return this.json<T>(rel);
  }

  produtosDoCliente(c: ClienteEstudio) {
    return this.produtos(c);
  }

  /** O radar mais novo do cliente (o do servidor ou o do Estúdio), sem normalizar. */
  async radarMaisNovo(customerId: string, c: ClienteEstudio): Promise<any | null> {
    const [drive, banco] = await Promise.all([this.json(`${c.pasta}/postagens/radar.json`), this.doBanco(customerId, 'radar')]);
    if (banco && (!drive || chaveRadar(banco.dados) >= chaveRadar(drive))) return banco.dados;
    return drive;
  }

  // ── endereços assinados das imagens ─────────────────────────────────────────

  private assinatura(texto: string): string {
    return createHmac('sha256', this.chave).update(texto).digest('base64url');
  }

  /** Caminho (relativo à API) de uma imagem do Estúdio, válido por 6 horas. */
  urlArquivo(customerId: string, rel: string, versao = 0): string {
    // Arredondado à hora cheia: o mesmo arquivo mantém o mesmo endereço por até 1 hora (o navegador usa o
    // cache e o Estúdio do site, que confere mudanças a cada 20 s, não vê diferença à toa). Vale de 6 a 7 horas.
    const exp = Math.ceil((Math.floor(Date.now() / 1000) + VALIDADE_ASSINATURA_S) / 3600) * 3600;
    const p = Buffer.from(rel, 'utf8').toString('base64url');
    const v = Math.round(versao / 1000);
    const s = this.assinatura(`${customerId}|${p}|${v}|${exp}`);
    return `/estudio-arquivo?c=${encodeURIComponent(customerId)}&p=${p}&v=${v}&e=${exp}&s=${s}`;
  }

  /** Confere a assinatura e devolve a imagem. null = endereço inválido, vencido ou arquivo que não existe. */
  async arquivoAssinado(
    q: { c?: string; p?: string; v?: string; e?: string; s?: string },
    faixa?: string,
  ): Promise<{ dados: Buffer; tipo: string } | { aberto: ArquivoAberto; tipo: string } | null> {
    const { c = '', p = '', v = '', e = '', s = '' } = q ?? {};
    if (!c || !p || !e || !s || !/^\d+$/.test(e) || !/^\d*$/.test(v)) return null;
    if (Number(e) < Math.floor(Date.now() / 1000)) return null;
    const esperado = Buffer.from(this.assinatura(`${c}|${p}|${v}|${e}`));
    const recebido = Buffer.from(s);
    if (esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) return null;
    let partes: string[];
    try {
      partes = segmentos(Buffer.from(p, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    // Miniatura de post coletada pelo servidor: está no banco, do cliente que assina o endereço.
    if (partes[0] === PASTA_MIDIA_BANCO) {
      if (partes.length !== 2) return null;
      return this.banco.midia(c, partes[1]).catch(() => null);
    }
    const rel = partes.join('/');
    const ext = rel.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? '';
    const tipo = TIPO_ARQUIVO[ext];
    if (!tipo) return null;
    // Pasta do cliente que assinou o endereço: nunca serve arquivo de outro cliente (nem a pasta _modelos, que é de todos).
    if (partes[0] !== '_modelos') {
      const dono = await this.clienteDo(c).catch(() => null);
      if (!dono || partes[0] !== dono.pasta) return null;
    }
    // Imagem pequena: inteira (com cache). Vídeo, PDF e arquivo grande: em partes, com faixa de bytes.
    const info = (await this.fonte.listar(partes.slice(0, -1).join('/')).catch(() => [])).find((x) => x.nome === partes[partes.length - 1]);
    if (!info || info.pasta) return null;
    if (IMAGEM.test(rel) && info.tamanho <= LIMITE_INTEIRO && !faixa) {
      const arq = await this.fonte.lerBinario(rel).catch(() => null);
      return arq ? { dados: arq.dados, tipo } : null;
    }
    const aberto = await this.fonte.abrir(rel, faixa).catch(() => null);
    return aberto ? { aberto, tipo } : null;
  }

  // ── produtos ────────────────────────────────────────────────────────────────

  private async produtos(c: ClienteEstudio) {
    const base = `${c.pasta}/produtos`;
    const pastas = (await this.fonte.listar(base)).filter((e) => e.pasta && SLUG.test(e.nome));
    const lista = await Promise.all(
      pastas.map(async (p) => {
        const ficha = (await this.json(`${base}/${p.nome}/produto.json`)) ?? {};
        const status = STATUS_PRODUTO[ficha.status] ? ficha.status : 'preparando';
        return {
          slug: p.nome,
          nome: texto1(ficha.nome) || p.nome,
          resumo: texto1(ficha.resumo),
          status,
          statusRotulo: STATUS_PRODUTO[status],
          sigla: SIGLA.test(ficha.sigla ?? '') ? ficha.sigla : '',
          links: (Array.isArray(ficha.links) ? ficha.links : [])
            .filter((l: any) => /^https?:\/\//i.test(texto1(l?.url)))
            .map((l: any) => ({ rotulo: texto1(l.rotulo), url: texto1(l.url) })),
        };
      }),
    );
    const ordem = Object.keys(STATUS_PRODUTO);
    return lista.sort((a, b) => ordem.indexOf(a.status) - ordem.indexOf(b.status) || a.nome.localeCompare(b.nome, 'pt'));
  }

  // ── resumo do cliente ───────────────────────────────────────────────────────

  async resumo(customerId: string) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) return this.semVinculo(ctx);
    const { c } = ctx;
    const f = c.ficha ?? {};
    try {
      const [social, produtos, temInstagram, temRadar, semanasCriativos, semanasPostagens, igBanco, radarBanco, avaliacoes] =
        await Promise.all([
          this.json(`${c.pasta}/postagens/social.json`),
          this.produtos(c),
          this.existe(`${c.pasta}/postagens/dados/dados.json`),
          this.existe(`${c.pasta}/postagens/radar.json`),
          this.listarSemanasCriativos(c),
          this.listarSemanasPostagens(c),
          this.doBanco(customerId, 'instagram'),
          this.doBanco(customerId, 'radar'),
          this.resumoAvaliacoes(customerId, c).catch((e) => {
            this.logger.warn(`Resumo das avaliações falhou: ${(e as Error).message}`);
            return null;
          }),
        ]);
      const contas = f.contas ?? {};
      const logoRel = typeof f.logo === 'string' && IMAGEM.test(f.logo) ? `${c.pasta}/${f.logo}` : null;
      let logo: string | null = null;
      if (logoRel) {
        try { logo = this.urlArquivo(customerId, segmentos(logoRel).join('/')); } catch { logo = null; }
      }
      return {
        fonte: this.fonte.tipo,
        vinculado: true,
        cliente: {
          slug: c.slug,
          nome: texto1(f.nome) || c.pasta,
          nomeCurto: texto1(f.nomeCurto),
          segmento: texto1(f.segmento),
          cidade: texto1(f.cidade),
          endereco: texto1(f.endereco),
          horario: texto1(f.horario),
          atendimento: texto1(f.atendimento),
          responsavel: texto1(f.responsavel),
          registro: texto1(f.registro),
          instagram: arrobaRede(f.instagram),
          tiktok: arrobaRede(social?.tiktok),
          facebook: /^https?:\/\//i.test(texto1(f.facebook)) ? texto1(f.facebook) : '',
          googleMeuNegocio: /^https?:\/\//i.test(texto1(f.googleMeuNegocio)) ? texto1(f.googleMeuNegocio) : '',
          urls: (Array.isArray(f.urls) ? f.urls : [])
            .map((u: any) => (typeof u === 'string' ? { rotulo: '', url: u } : { rotulo: texto1(u?.rotulo), url: texto1(u?.url) }))
            .filter((u: { url: string }) => /^https?:\/\//i.test(u.url)),
          logo,
          contas: {
            googleAds: !!texto1(contas.googleAds),
            metaAds: !!texto1(contas.metaAds),
            ga4: !!texto1(contas.ga4),
            gtm: !!texto1(contas.gtm),
            pixelMeta: !!texto1(contas.pixelMeta),
            crmExterno: texto1(contas.crmExterno) ? 'sim' : '',
          },
        },
        produtos,
        tem: {
          instagram: temInstagram || !!igBanco,
          radar: temRadar || !!radarBanco,
          semanasCriativos: semanasCriativos.length,
          semanasPostagens: semanasPostagens.length,
        },
        avaliacoes,
      };
    } catch (e) {
      this.logger.warn(`Resumo do Estúdio falhou: ${(e as Error).message}`);
      return this.semVinculo({ ok: false, codigo: 'erro', motivo: MOTIVOS.erro });
    }
  }

  /**
   * As respostas do cliente nas semanas mais recentes: quantas peças e postagens liberadas
   * esperam a avaliação dele (ou têm versão nova) e quantas ele aprovou, pediu ajuste ou recusou.
   */
  private async resumoAvaliacoes(customerId: string, c: ClienteEstudio) {
    const [semC, semP, avC, avP, envios] = await Promise.all([
      this.listarSemanasCriativos(c),
      this.listarSemanasPostagens(c),
      this.banco.avaliacoes(customerId, 'criativo'),
      this.banco.avaliacoes(customerId, 'postagem'),
      this.enviosCriativos(customerId),
    ]);
    const [crs, pos] = await Promise.all([
      Promise.all(semC.slice(0, SEMANAS_RESUMO).map((s) => this.semanaCriativos(customerId, s, true, avC, envios))),
      Promise.all(semP.slice(0, SEMANAS_RESUMO).map((s) => this.semanaPostagens(customerId, s, true, avP))),
    ]);
    const r = { aguardando: 0, aprovados: 0, ajustes: 0, recusados: 0, ultimaResposta: null as string | null };
    const contar = (a: AvaliacaoPublica | null | undefined) => {
      if (!a || a.desatualizada) {
        r.aguardando++;
        return;
      }
      if (a.status === 'aprovado') r.aprovados++;
      else if (a.status === 'ajuste') r.ajustes++;
      else r.recusados++;
      if (a.autor === 'cliente' && (!r.ultimaResposta || a.atualizadoEm > r.ultimaResposta)) r.ultimaResposta = a.atualizadoEm;
    };
    for (const s of crs) for (const item of new Set(s.pecas.map((p) => p.item))) contar(s.avaliacoes[item]);
    for (const s of pos) for (const p of s.posts) contar(p.avaliacao);
    return r;
  }

  private publica(a: AvaliacaoSalva | undefined, versaoAtual: string): AvaliacaoPublica | null {
    if (!a) return null;
    return {
      status: a.status,
      comentario: a.comentario,
      autor: a.autor,
      atualizadoEm: a.atualizadoEm,
      desatualizada: !!a.versao && a.versao !== versaoAtual,
    };
  }

  // ── criativos (anúncios) ────────────────────────────────────────────────────

  /** As semanas de criativos que a equipe enviou ao cliente (sem banco: nenhuma). */
  private async enviosCriativos(customerId: string): Promise<EnviosCriativos> {
    const d = (await this.banco.coleta<EnviosCriativos>(customerId, TIPO_ENVIO_CRIATIVOS).catch(() => null))?.dados;
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  }

  private async listarSemanasCriativos(c: ClienteEstudio) {
    const base = `${c.pasta}/criativos`;
    const topo = (await this.fonte.listar(base)).filter((e) => e.pasta);
    const grupos = await Promise.all(
      topo.map(async (e) => {
        if (PASTA_SEMANA.test(e.nome)) return [{ produto: '', nome: e.nome, rel: `${base}/${e.nome}` }];
        if (!SLUG.test(e.nome)) return [];
        return (await this.fonte.listar(`${base}/${e.nome}`))
          .filter((s) => s.pasta && PASTA_SEMANA.test(s.nome))
          .map((s) => ({ produto: e.nome, nome: s.nome, rel: `${base}/${e.nome}/${s.nome}` }));
      }),
    );
    return grupos.flat().sort((a, b) => b.nome.localeCompare(a.nome) || a.produto.localeCompare(b.produto));
  }

  private async semanaCriativos(
    customerId: string,
    info: { produto: string; nome: string; rel: string },
    soAprovados: boolean,
    avaliacoes: Map<string, AvaliacaoSalva>,
    envios: EnviosCriativos = {},
  ) {
    const [, inicio, fim] = info.nome.match(PASTA_SEMANA) as RegExpMatchArray;
    const s = semanaDe(inicio);
    const chave = chaveSemanaCriativos(info);
    // Semana enviada ao cliente: ele vê todas as peças dela (as de agora e as que vierem depois).
    const enviadaEm = texto1(envios[chave]?.em) || null;
    const [itens, status, pedido, aprovadosBruto] = await Promise.all([
      this.fonte.listar(info.rel),
      this.json(`${info.rel}/status.json`),
      this.json(`${info.rel}/pedido.json`),
      this.json<string[]>(`${info.rel}/aprovados.json`),
    ]);
    const sigla = SIGLA.test(status?.sigla ?? '') ? status.sigla : '';
    const aprovados = new Set((Array.isArray(aprovadosBruto) ? aprovadosBruto : []).map(String));
    const [roteirosMd, arquivosGravados] = await Promise.all([
      itens.some((e) => e.nome === 'roteiros.md') ? this.fonte.lerTexto(`${info.rel}/roteiros.md`) : null,
      itens.some((e) => e.pasta && e.nome === PASTA_GRAVACOES) ? this.fonte.listar(`${info.rel}/${PASTA_GRAVACOES}`) : [],
    ]);
    const roteiros = lerRoteiros(roteirosMd);
    const subpastas = itens.filter((e) => e.pasta && /^png/i.test(e.nome));
    const listas = await Promise.all(
      subpastas.map(async (sub) =>
        (await this.fonte.listar(`${info.rel}/${sub.nome}`))
          .filter((f) => !f.pasta && /\.png$/i.test(f.nome) && !f.nome.startsWith('_') && !f.nome.startsWith('.'))
          .map((f) => ({ sub: sub.nome, f })),
      ),
    );
    const todas = listas.flat();
    // Impressão digital de cada peça (todos os formatos): se algum arquivo mudar, é uma versão nova.
    const arquivosDoItem = new Map<string, [string, number][]>();
    for (const { sub, f } of todas) {
      const item = itemDaPeca(sub, f.nome);
      if (!arquivosDoItem.has(item)) arquivosDoItem.set(item, []);
      arquivosDoItem.get(item)!.push([f.nome, Math.round(f.modificado)]);
    }
    const videos = this.itensDeVideo([...arquivosDoItem.keys()], roteiros);
    const versoes: Record<string, string> = {};
    for (const [item, arqs] of arquivosDoItem) {
      arqs.sort((a, b) => a[0].localeCompare(b[0]));
      // No vídeo, o cliente aprova o roteiro: se ele mudar (ou chegar depois), é uma versão nova.
      const roteiro = roteiros.get(videos.get(item) ?? '');
      versoes[item] = impressao(roteiro ? [arqs, impressaoRoteiro(roteiro)] : arqs);
    }

    const pecas = todas
      .map(({ sub, f }) => {
        const partes = f.nome.replace(/\.png$/i, '').split('__');
        const formato = partes.length > 1 ? partes[partes.length - 1] : '';
        const base = partes[0];
        const variacao = partes.length > 2 ? partes.slice(1, -1).join('-') : '';
        const n = base.match(/^c(\d+)([a-z])?(?=-|$)/i);
        const conceito = n ? `C${n[1]}${n[2] ? n[2].toUpperCase() : ''}` : base;
        const id = `${sub}/${f.nome}`;
        return {
          id,
          item: itemDaPeca(sub, f.nome),
          grupo: sub === 'png' ? 'pecas' : sub === 'png-variacoes' ? 'variacoes' : 'outras',
          conceito,
          variacao,
          base,
          formato,
          rotulo: FORMATOS[formato]?.rotulo ?? formato,
          largura: FORMATOS[formato]?.w ?? null,
          altura: FORMATOS[formato]?.h ?? null,
          anuncio: n ? codigoPeca(s.codigo, conceito, sub === 'png-variacoes' ? variacao : '', formato, sigla) : null,
          aprovado: aprovados.has(id),
          // O cliente vê e responde: a semana foi enviada a ele ou a peça foi aprovada no Estúdio.
          liberada: !!enviadaEm || aprovados.has(id),
          url: this.urlArquivo(customerId, `${info.rel}/${sub}/${f.nome}`, f.modificado),
        };
      })
      .filter((p) => !soAprovados || p.liberada)
      .sort((a, b) => a.grupo.localeCompare(b.grupo) || a.base.localeCompare(b.base, 'pt', { numeric: true }) || a.item.localeCompare(b.item) || ordemFormato(a.formato) - ordemFormato(b.formato));
    const avaliacoesSemana: Record<string, AvaliacaoPublica> = {};
    for (const item of new Set(pecas.map((p) => p.item))) {
      const a = this.publica(avaliacoes.get(`${chave}|${item}`), versoes[item] ?? '');
      if (a) avaliacoesSemana[item] = a;
    }
    const videosSemana: Record<string, VideoPublico> = {};
    for (const item of new Set(pecas.map((p) => p.item))) {
      const conceito = videos.get(item);
      if (!conceito) continue;
      videosSemana[item] = {
        roteiro: roteiros.get(conceito) ?? null,
        gravacoes: arquivosGravados
          .filter((f) => !f.pasta && gravacaoDoArquivo(f.nome)?.conceito === conceito)
          .sort((a, b) => b.modificado - a.modificado)
          .map((f) => ({
            arquivo: f.nome,
            nome: gravacaoDoArquivo(f.nome)!.nome,
            audio: ehAudio(f.nome),
            tamanho: f.tamanho,
            em: new Date(f.modificado).toISOString(),
            url: this.urlArquivo(customerId, `${info.rel}/${PASTA_GRAVACOES}/${f.nome}`, f.modificado),
          })),
      };
    }
    // Só para a equipe: a pasta das gravações no Drive, para baixar e editar.
    const pastaGravacoes = !soAprovados && Object.values(videosSemana).some((v) => v.gravacoes.length)
      ? await this.fonte.linkPasta(`${info.rel}/${PASTA_GRAVACOES}`).catch(() => null)
      : null;
    const total = todas.filter(({ sub }) => sub === 'png').length;
    const nAprovados = [...aprovados].filter((id) => todas.some(({ sub, f }) => `${sub}/${f.nome}` === id)).length;
    const temConceitos = itens.some((e) => e.nome === 'conceitos.md');
    const etapa = nAprovados && nAprovados >= total ? 'aprovado' : total ? 'pecas' : temConceitos ? 'conceitos' : 'pedido';
    const pedidos = Array.isArray(pedido?.pedidos) ? pedido.pedidos : [];
    return {
      chave,
      produto: info.produto,
      inicio,
      fim,
      codigo: s.codigo,
      rotulo: rotuloSemana(inicio, fim),
      atual: s.inicio === semanaDe().inicio,
      titulo: texto1(status?.titulo) || texto1(pedidos[pedidos.length - 1]?.tema) || null,
      etapa,
      totalPecas: total,
      aprovados: nAprovados,
      enviadaEm,
      pecas,
      avaliacoes: avaliacoesSemana,
      videos: videosSemana,
      pastaGravacoes,
      _versoes: versoes,
      _videos: videos,
    };
  }

  /**
   * Quais peças da semana são vídeos (a peça é a capa) e o conceito de cada uma: as do modelo "video"
   * (c1f-video) e, no conceito que tem roteiro e nenhuma capa com esse nome, a primeira peça dele.
   */
  private itensDeVideo(itens: string[], roteiros: Map<string, RoteiroVideo>): Map<string, string> {
    const r = new Map<string, string>();
    const principais = itens
      .map((item) => ({ item, m: /^png\/c(\d+)([a-z])?(?=-|$)(.*)$/i.exec(item) }))
      .filter((x) => x.m)
      .map(({ item, m }) => ({ item, conceito: `C${m![1]}${(m![2] ?? '').toUpperCase()}`, video: /-video(-|$)/i.test(m![3]) }));
    for (const p of principais) if (p.video) r.set(p.item, p.conceito);
    const comCapa = new Set(r.values());
    for (const conceito of roteiros.keys()) {
      if (comCapa.has(conceito)) continue;
      const primeira = principais.find((p) => p.conceito === conceito);
      if (primeira) r.set(primeira.item, conceito);
    }
    return r;
  }

  /** Um vídeo de uma semana, para receber ou tirar gravações: a pasta da semana, o conceito e se o cliente já vê. */
  async videoDaSemana(customerId: string, semana: string, item: string) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) throw new NotFoundException(ctx.motivo);
    const [semanas, envios] = await Promise.all([this.listarSemanasCriativos(ctx.c), this.enviosCriativos(customerId)]);
    const info = semanas.find((s) => chaveSemanaCriativos(s) === semana);
    if (!info) throw new NotFoundException('Semana não encontrada.');
    const sem = await this.semanaCriativos(customerId, info, false, new Map(), envios);
    const conceito = sem._videos.get(item);
    if (!conceito) throw new NotFoundException('Vídeo não encontrado nesta semana.');
    return {
      pasta: info.rel,
      conceito,
      liberada: sem.pecas.some((p) => p.item === item && p.liberada),
      roteiro: sem.videos[item]?.roteiro ?? null,
    };
  }

  async criativos(customerId: string, soAprovados: boolean) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) return this.semVinculo(ctx);
    try {
      const [produtos, semanas, avaliacoes, envios] = await Promise.all([
        this.produtos(ctx.c),
        this.listarSemanasCriativos(ctx.c),
        this.banco.avaliacoes(customerId, 'criativo').catch(() => new Map<string, AvaliacaoSalva>()),
        this.enviosCriativos(customerId),
      ]);
      const lidas = await Promise.all(
        semanas.slice(0, SEMANAS_CRIATIVOS).map((s) => this.semanaCriativos(customerId, s, soAprovados, avaliacoes, envios)),
      );
      return {
        fonte: this.fonte.tipo,
        vinculado: true,
        slug: ctx.c.slug,
        soAprovados,
        produtos: produtos.map(({ slug, nome, sigla, status, statusRotulo }) => ({ slug, nome, sigla, status, statusRotulo })),
        // O cliente não vê as semanas que ainda não foram enviadas a ele (nem as em produção).
        semanas: lidas.filter((s) => !soAprovados || s.pecas.length).map(({ _versoes, _videos, ...s }) => s),
        maisSemanas: soAprovados ? 0 : Math.max(0, semanas.length - SEMANAS_CRIATIVOS),
      };
    } catch (e) {
      this.logger.warn(`Criativos do Estúdio falharam: ${(e as Error).message}`);
      return this.semVinculo({ ok: false, codigo: 'erro', motivo: MOTIVOS.erro });
    }
  }

  // ── postagens (Instagram e TikTok) ─────────────────────────────────────────

  private async listarSemanasPostagens(c: ClienteEstudio) {
    const base = `${c.pasta}/postagens`;
    return (await this.fonte.listar(base))
      .filter((e) => e.pasta && PASTA_SEMANA.test(e.nome))
      .map((e) => ({ nome: e.nome, rel: `${base}/${e.nome}` }))
      .sort((a, b) => b.nome.localeCompare(a.nome));
  }

  private async semanaPostagens(
    customerId: string,
    info: { nome: string; rel: string },
    soAprovados: boolean,
    avaliacoes: Map<string, AvaliacaoSalva>,
  ) {
    const [, inicio, fim] = info.nome.match(PASTA_SEMANA) as RegExpMatchArray;
    const s = semanaDe(inicio);
    const [status, planoBruto, aprovadosBruto, pngs] = await Promise.all([
      this.json(`${info.rel}/status.json`),
      this.json(`${info.rel}/plano.json`),
      this.json<string[]>(`${info.rel}/aprovados.json`),
      this.fonte.listar(`${info.rel}/png`),
    ]);
    const plano = normalizarPlano(planoBruto);
    const aprovados = new Set((Array.isArray(aprovadosBruto) ? aprovadosBruto : []).map((x) => String(x).toUpperCase()));
    const artes = pngs
      .filter((f) => !f.pasta && /\.png$/i.test(f.nome) && !f.nome.startsWith('_') && !f.nome.startsWith('.'))
      .map((f) => {
        const partes = f.nome.replace(/\.png$/i, '').split('__');
        const n = partes[0].match(/^p(\d+)(?=-|$)/i);
        return n
          ? { post: `P${Number(n[1])}`, base: partes[0], formato: partes.length > 1 ? partes[partes.length - 1] : '', f }
          : null;
      })
      .filter((a): a is NonNullable<typeof a> => !!a)
      .sort((a, b) => a.base.localeCompare(b.base, 'pt', { numeric: true }) || ordemFormato(a.formato) - ordemFormato(b.formato));
    const posts = (plano?.posts ?? [])
      .map((p) => {
        const doPost = artes.filter((a) => a.post === p.id);
        // Versão da postagem: os textos e as artes. Mudou depois da avaliação → o cliente olha de novo.
        const versao = impressao([
          p.titulo, p.gancho, p.legenda, p.roteiro, p.stories, p.cta, p.hashtags,
          doPost.map((a) => [a.f.nome, Math.round(a.f.modificado)]),
        ]);
        return {
          ...p,
          tipoRotulo: TIPOS_POST[p.tipo],
          aprovado: aprovados.has(p.id),
          artes: doPost.map((a) => ({
            formato: a.formato,
            rotulo: FORMATOS[a.formato]?.rotulo ?? a.formato,
            url: this.urlArquivo(customerId, `${info.rel}/png/${a.f.nome}`, a.f.modificado),
          })),
          avaliacao: this.publica(avaliacoes.get(`${inicio}|${p.id}`), versao),
          _versao: versao,
        };
      })
      .filter((p) => !soAprovados || p.aprovado);
    const total = plano?.posts.length ?? 0;
    const nAprovados = (plano?.posts ?? []).filter((p) => aprovados.has(p.id)).length;
    return {
      inicio,
      fim,
      codigo: s.codigo,
      rotulo: rotuloSemana(inicio, fim),
      atual: s.inicio === semanaDe().inicio,
      titulo: texto1(status?.titulo) || null,
      etapa: total && nAprovados >= total ? 'aprovado' : artes.length ? 'artes' : total ? 'plano' : 'pedido',
      objetivo: plano?.objetivo ?? '',
      resumo: plano?.resumo ?? '',
      metas: plano?.metas ?? [],
      // Ações da semana são para a equipe: o cliente não recebe.
      acoes: soAprovados ? [] : plano?.acoes ?? [],
      totalPosts: total,
      aprovados: nAprovados,
      posts,
    };
  }

  async postagens(customerId: string, soAprovados: boolean) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) return this.semVinculo(ctx);
    try {
      const [produtos, semanas, avaliacoes] = await Promise.all([
        this.produtos(ctx.c),
        this.listarSemanasPostagens(ctx.c),
        this.banco.avaliacoes(customerId, 'postagem').catch(() => new Map<string, AvaliacaoSalva>()),
      ]);
      const lidas = await Promise.all(
        semanas.slice(0, SEMANAS_POSTAGENS).map((s) => this.semanaPostagens(customerId, s, soAprovados, avaliacoes)),
      );
      return {
        fonte: this.fonte.tipo,
        vinculado: true,
        slug: ctx.c.slug,
        soAprovados,
        produtos: produtos.map(({ slug, nome }) => ({ slug, nome })),
        semanas: lidas.map((s) => ({ ...s, posts: s.posts.map(({ _versao, ...p }) => p) })),
      };
    } catch (e) {
      this.logger.warn(`Postagens do Estúdio falharam: ${(e as Error).message}`);
      return this.semVinculo({ ok: false, codigo: 'erro', motivo: MOTIVOS.erro });
    }
  }

  // ── avaliação do cliente ────────────────────────────────────────────────────

  /**
   * O cliente marca uma peça (todos os formatos dela) ou uma postagem como aprovada, com ajuste
   * ou recusada, com um comentário. Só vale para o que a equipe já liberou (peça: semana enviada
   * ou peça aprovada no Estúdio). A equipe também pode registrar a resposta que o cliente deu por
   * fora (ex.: no WhatsApp).
   */
  async avaliar(
    customerId: string,
    d: { tipo: TipoAvaliado; semana: string; item: string; status: StatusAvaliacao; comentario?: string },
    quem: { admin: boolean; email: string | null },
  ): Promise<AvaliacaoPublica> {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) throw new NotFoundException(ctx.motivo);
    const comentario = texto1(d.comentario).slice(0, 2000);
    if (d.status === 'ajuste' && !comentario) throw new BadRequestException('Escreva o que precisa mudar.');
    if (d.tipo === 'pauta') throw new BadRequestException('A resposta a uma pauta do radar vai pelo radar.');
    const naoLiberada = 'Esta peça ainda não foi liberada para avaliação.';
    let versao: string;
    if (d.tipo === 'criativo') {
      const [semanas, envios] = await Promise.all([this.listarSemanasCriativos(ctx.c), this.enviosCriativos(customerId)]);
      const info = semanas.find((s) => chaveSemanaCriativos(s) === d.semana);
      if (!info) throw new NotFoundException('Semana não encontrada.');
      const sem = await this.semanaCriativos(customerId, info, false, new Map(), envios);
      const pecas = sem.pecas.filter((p) => p.item === d.item);
      if (!pecas.length) throw new NotFoundException('Peça não encontrada.');
      if (!quem.admin && !pecas.some((p) => p.liberada)) throw new ForbiddenException(naoLiberada);
      versao = sem._versoes[d.item] ?? '';
    } else {
      const semanas = await this.listarSemanasPostagens(ctx.c);
      const info = semanas.find((s) => s.nome.startsWith(`${d.semana} a `));
      if (!info) throw new NotFoundException('Semana não encontrada.');
      const sem = await this.semanaPostagens(customerId, info, false, new Map());
      const post = sem.posts.find((p) => p.id === d.item);
      if (!post) throw new NotFoundException('Postagem não encontrada.');
      if (!quem.admin && !post.aprovado) throw new ForbiddenException(naoLiberada);
      versao = post._versao;
    }
    const salva = await this.banco.salvarAvaliacao({
      customerId,
      tipo: d.tipo,
      semana: d.semana,
      item: d.item,
      status: d.status,
      comentario,
      autor: quem.admin ? 'equipe' : 'cliente',
      autorEmail: quem.email,
      versao,
    });
    return this.publica(salva, versao) as AvaliacaoPublica;
  }

  /**
   * A equipe envia uma semana de criativos ao cliente (ou recolhe, com enviar = false). Enviada, o cliente
   * vê todas as peças dela (versão A e B, todos os formatos) e responde a cada uma. Recolher não apaga as
   * respostas: elas voltam se a semana for enviada de novo.
   */
  async enviarCriativos(customerId: string, semana: string, enviar: boolean) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) throw new NotFoundException(ctx.motivo);
    const chave = texto1(semana);
    const info = (await this.listarSemanasCriativos(ctx.c)).find((s) => chaveSemanaCriativos(s) === chave);
    if (!info) throw new NotFoundException('Semana não encontrada.');
    if (enviar) {
      const sem = await this.semanaCriativos(customerId, info, false, new Map());
      if (!sem.pecas.length) throw new BadRequestException('Esta semana ainda não tem peças prontas para enviar.');
    }
    const envios = await this.enviosCriativos(customerId);
    if (enviar) envios[chave] = { em: new Date().toISOString() };
    else delete envios[chave];
    await this.banco.salvarColeta(customerId, TIPO_ENVIO_CRIATIVOS, envios);
    return this.criativos(customerId, false);
  }

  /**
   * Para o computador do estúdio (Criativos/scripts/respostas-cliente.mjs): as semanas enviadas ao cliente
   * (ou com alguma resposta) e, de cada peça, o código do anúncio e a resposta dele, com o comentário.
   * De quem respondeu, só se foi o cliente ou a equipe (nada de nome ou e-mail).
   */
  async criativosParaComputador(slug: string) {
    const s = texto1(slug);
    if (!SLUG.test(s)) throw new BadRequestException('Cliente inválido.');
    const { pastas } = await this.pastas();
    const pasta = pastas.find((p) => p.slug === s);
    if (!pasta?.ligadaA) throw new NotFoundException('Esta pasta do Estúdio não está ligada a nenhum cliente do site.');
    const geradoEm = new Date().toISOString();
    const r: any = await this.criativos(String(pasta.ligadaA), false);
    if (!r?.vinculado) return { slug: s, geradoEm, semanas: [] };
    const semanas = (r.semanas as any[])
      .filter((sem) => sem.enviadaEm || Object.keys(sem.avaliacoes).length)
      .map((sem) => {
        const itens = [...new Set((sem.pecas as any[]).map((p) => p.item as string))];
        return {
          chave: sem.chave,
          produto: sem.produto,
          inicio: sem.inicio,
          fim: sem.fim,
          codigo: sem.codigo,
          enviadaEm: sem.enviadaEm,
          pecas: itens.map((item) => {
            const ps = (sem.pecas as any[]).filter((p) => p.item === item);
            const a: AvaliacaoPublica | undefined = sem.avaliacoes[item];
            return {
              item,
              conceito: ps[0].conceito,
              variacao: ps[0].variacao,
              base: ps[0].base,
              anuncios: ps.map((p) => p.anuncio).filter(Boolean),
              liberada: ps.some((p) => p.liberada),
              resposta: a
                ? { status: a.status, comentario: a.comentario, em: a.atualizadoEm, quem: a.autor, desatualizada: a.desatualizada }
                : null,
            };
          }),
        };
      });
    return { slug: s, geradoEm, semanas };
  }

  // ── ligar o cliente do painel a uma pasta do Estúdio ──────────────────────

  /** As pastas de cliente do Estúdio e a quem cada uma está ligada (para a escolha no site). */
  async pastas() {
    if (this.fonte.tipo === 'nenhuma') return { fonte: this.fonte.tipo, pastas: [] };
    const [lista, vinculos] = await Promise.all([this.clientes(), this.vinculos()]);
    const porSlug = new Map([...vinculos].map(([cid, slug]) => [slug, cid]));
    return {
      fonte: this.fonte.tipo,
      pastas: lista
        .map((c) => ({
          slug: c.slug,
          nome: texto1(c.ficha?.nome) || c.pasta,
          pasta: c.pasta,
          ligadaA:
            porSlug.get(c.slug) ??
            (texto1(c.ficha?.contas?.crm) || texto1(c.ficha?.contas?.googleAds).replace(/\D/g, '') || null),
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt')),
    };
  }

  async vincular(customerId: string, slug: string) {
    const alvo = texto1(slug);
    if (alvo) {
      const lista = await this.clientes();
      if (!lista.some((c) => c.slug === alvo)) throw new NotFoundException('Pasta não encontrada no Estúdio.');
    }
    await this.banco.vincular(texto1(customerId), alvo || null);
    this.vinculosCache = null;
    return this.resumo(customerId);
  }

  // ── Instagram (o mais novo: coleta do servidor ou dados.json do Estúdio) ────

  private atualizacao(origem: 'servidor' | 'estudio' | null) {
    return { automatica: this.coletaAutomatica, comIa: this.comIa, origem };
  }

  async instagram(customerId: string) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) return this.semVinculo(ctx);
    const base = `${ctx.c.pasta}/postagens/dados`;
    try {
      const [drive, banco] = await Promise.all([this.json(`${base}/dados.json`), this.doBanco(customerId, 'instagram')]);
      const doServidor = !!banco && (!drive || quando(banco.dados?.coletado) >= quando(drive.coletado));
      const dados = doServidor ? banco!.dados : drive;
      if (!dados) {
        return { fonte: this.fonte.tipo, vinculado: true, slug: ctx.c.slug, dados: null, atualizacao: this.atualizacao(null) };
      }
      const midia = doServidor
        ? new Map<string, number>()
        : new Map((await this.fonte.listar(`${base}/midia`)).filter((e) => !e.pasta).map((e) => [e.nome, e.modificado]));
      const miniatura = (rel: unknown) => {
        const r = texto1(rel);
        if (!r) return null;
        try {
          const partes = segmentos(r);
          if (doServidor) {
            return partes[0] === PASTA_MIDIA_BANCO && partes.length === 2 ? this.urlArquivo(customerId, partes.join('/')) : null;
          }
          if (!IMAGEM.test(r)) return null;
          const nome = partes[partes.length - 1];
          if (partes.length === 2 && partes[0] === 'midia' && !midia.has(nome)) return null;
          return this.urlArquivo(customerId, `${base}/${partes.join('/')}`, midia.get(nome) ?? 0);
        } catch {
          return null;
        }
      };
      const posts = (Array.isArray(dados.posts) ? dados.posts : []).map((p: any) => ({
        id: texto1(p.id),
        tipo: texto1(p.tipo),
        data: texto1(p.data),
        hora: texto1(p.hora),
        dia: texto1(p.dia),
        link: /^https:\/\/(www\.)?instagram\.com\//i.test(texto1(p.link)) ? texto1(p.link) : '',
        legenda: texto1(p.legenda).slice(0, 400),
        curtidas: p.curtidas ?? null,
        comentarios: p.comentarios ?? null,
        alcance: p.alcance ?? null,
        salvos: p.salvos ?? null,
        compartilhamentos: p.compartilhamentos ?? null,
        views: p.views ?? null,
        seguiram: p.seguiram ?? null,
        visitas: p.visitas ?? null,
        interacoes: p.interacoes ?? null,
        miniatura: miniatura(p.miniatura),
      }));
      return {
        fonte: this.fonte.tipo,
        vinculado: true,
        slug: ctx.c.slug,
        atualizacao: this.atualizacao(doServidor ? 'servidor' : 'estudio'),
        dados: {
          coletado: texto1(dados.coletado),
          periodo: dados.periodo ?? null,
          conta: dados.conta
            ? {
                usuario: texto1(dados.conta.usuario),
                nome: texto1(dados.conta.nome),
                bio: texto1(dados.conta.bio),
                site: texto1(dados.conta.site),
                seguidores: dados.conta.seguidores ?? null,
                seguindo: dados.conta.seguindo ?? null,
                posts: dados.conta.posts ?? null,
                link: texto1(dados.conta.link),
              }
            : null,
          conta28d: dados.conta28d ?? null,
          resumo: dados.resumo ?? null,
          top: dados.top ?? null,
          destaques: (Array.isArray(dados.destaques) ? dados.destaques : []).map((d: any) => ({
            tipo: texto1(d.tipo), titulo: texto1(d.titulo), texto: texto1(d.texto),
          })),
          posts,
        },
      };
    } catch (e) {
      this.logger.warn(`Instagram do Estúdio falhou: ${(e as Error).message}`);
      return this.semVinculo({ ok: false, codigo: 'erro', motivo: MOTIVOS.erro });
    }
  }

  // ── Radar de conteúdo (o mais novo: o do servidor ou o postagens/radar.json) ──

  async radar(customerId: string) {
    const ctx = await this.contexto(customerId);
    if (ctx.ok === false) return this.semVinculo(ctx);
    const base = `${ctx.c.pasta}/postagens`;
    try {
      const [texto, social, concDrive, comentsDrive, dadosDrive, radarB, concB, comentsB, dadosB, nichoB] = await Promise.all([
        this.fonte.lerTexto(`${base}/radar.json`),
        this.json(`${base}/social.json`),
        this.json(`${base}/dados/concorrentes.json`),
        this.json(`${base}/dados/comentarios.json`),
        this.json(`${base}/dados/dados.json`),
        this.doBanco(customerId, 'radar'),
        this.doBanco(customerId, 'concorrentes'),
        this.doBanco(customerId, 'comentarios'),
        this.doBanco(customerId, 'instagram'),
        this.doBanco(customerId, 'nicho'),
      ]);
      const radarDrive = lerJsonSeguro(texto);
      // v2 tem atualizadoEm (data e hora); v1 só a data. Na mesma data, o que tem hora conta como mais novo.
      const radarDoServidor = !!radarB && (!radarDrive || chaveRadar(radarB.dados) >= chaveRadar(radarDrive));
      const radar = normalizarRadar(radarDoServidor ? radarB!.dados : radarDrive);
      const maisNovo = (drive: any, banco: { dados: any } | null) =>
        banco && (!drive || quando(banco.dados?.coletado) >= quando(drive.coletado)) ? banco.dados : drive;
      const dados = maisNovo(dadosDrive, dadosB);
      const conc = maisNovo(concDrive, concB);
      const coments = maisNovo(comentsDrive, comentsB);
      // "O que trouxe seguidor" aponta para posts do cliente por id: junta o resumo do post (data, tipo, números).
      const postsCliente = new Map<string, any>(
        (Array.isArray(dados?.posts) ? dados.posts : []).map((p: any) => [texto1(p.id), p]),
      );
      const seguidores = radar
        ? {
            resumo: radar.seguidores.resumo,
            posts: radar.seguidores.posts.map((p) => {
              const d = postsCliente.get(p.id);
              return {
                ...p,
                tipo: texto1(d?.tipo),
                data: texto1(d?.data),
                legenda: texto1(d?.legenda).slice(0, 160),
                link: /^https:\/\/(www\.)?instagram\.com\//i.test(texto1(d?.link)) ? texto1(d.link) : '',
                seguiram: d?.seguiram ?? null,
                alcance: d?.alcance ?? null,
                visitas: d?.visitas ?? null,
              };
            }),
          }
        : null;
      const acompanhados = [
        ...new Set(
          [
            ...(Array.isArray(social?.concorrentes) ? social.concorrentes : []),
            ...(Array.isArray(nichoB?.dados?.perfis) ? nichoB!.dados.perfis : []),
          ]
            .map(arrobaRede)
            .filter(Boolean)
            .map((x: string) => x.toLowerCase()),
        ),
      ];
      return {
        fonte: this.fonte.tipo,
        vinculado: true,
        slug: ctx.c.slug,
        erro: texto?.trim() && !radarDrive && !radarDoServidor ? 'O radar.json está com erro de formato.' : null,
        radar: radar ? { ...radar, seguidores } : null,
        idadeDias: diasDesde(radar?.atualizado),
        perfisAcompanhados: acompanhados,
        // O radar só se refaz sozinho no servidor com a chave do Claude (sem ela, só os números mudam).
        automatico: !!social?.radarAutomatico || (this.coletaAutomatica && this.comIa),
        atualizacao: this.atualizacao(radar ? (radarDoServidor ? 'servidor' : 'estudio') : null),
        numerosPerfis: (Array.isArray(conc?.perfis) ? conc.perfis : []).map((p: any) => ({
          arroba: arrobaRede(p.arroba ?? p.usuario),
          seguidores: p.seguidores ?? null,
          crescimento: p.crescimento ?? null,
          porSemana: p.porSemana ?? null,
          engajamento: p.engajamento ?? null,
          erro: texto1(p.erro),
        })),
        numerosColetado: texto1(conc?.coletado),
        comentarios: coments
          ? { coletado: texto1(coments.coletado), postsLidos: coments.postsLidos ?? 0, total: coments.total ?? 0 }
          : null,
      };
    } catch (e) {
      this.logger.warn(`Radar do Estúdio falhou: ${(e as Error).message}`);
      return this.semVinculo({ ok: false, codigo: 'erro', motivo: MOTIVOS.erro });
    }
  }

  // ── Site e páginas (URLs monitoradas do CRM, sem depender do Estúdio) ───────

  async paginas(customerId: string, dias: number) {
    const n = [7, 28, 90].includes(dias) ? dias : 28;
    const ate = hojeBrasil();
    const de = diasAntes(ate, n - 1);
    const urls = (await this.trackedUrls.findAll(customerId)).filter((u) => u.active);
    const paginas = await Promise.all(
      urls.map(async (u) => {
        const [metricas, funil, formularios, cliques] = await Promise.all([
          this.trackedUrls.getMetrics(u.id, de, ate),
          this.trackedUrls.getFunnel(u.id, de, ate),
          this.trackedUrls.countSubmissions(u.id, de, ate),
          this.trackedUrls.getClickBreakdown(u.id, de, ate).catch(() => []),
        ]);
        const porDia = new Map(metricas.map((m) => [String(m.date).slice(0, 10), m]));
        const serie: { data: string; acessos: number; pessoas: number }[] = [];
        for (let i = n - 1; i >= 0; i--) {
          const d = diasAntes(ate, i);
          const m = porDia.get(d);
          serie.push({ data: d, acessos: m?.accessCount ?? 0, pessoas: m?.uniqueCount ?? 0 });
        }
        return {
          id: u.id,
          nome: u.name,
          url: u.url,
          acessos: metricas.reduce((s, m) => s + m.accessCount, 0),
          pessoas: funil.accessUnique,
          viramBotao: funil.viewUnique,
          clicaram: funil.clickUnique,
          formularios,
          // Os botões mais clicados da página (rótulo do botão e quantos cliques; sem dado de pessoa).
          botoes: cliques
            .filter((b) => b.label && b.totalClick > 0)
            .sort((a, b) => b.totalClick - a.totalClick)
            .slice(0, 8)
            .map((b) => ({ rotulo: String(b.label).slice(0, 80), cliques: b.totalClick })),
          serie,
        };
      }),
    );
    return {
      periodo: { de, ate, dias: n },
      paginas: paginas.sort((a, b) => b.acessos - a.acessos),
    };
  }
}
