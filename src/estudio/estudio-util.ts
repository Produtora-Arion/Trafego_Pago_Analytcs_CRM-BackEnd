import { createHash } from 'crypto';
import { normalizarPlanoSocial, normalizarVisual } from './radar-plano';
import { normalizarAnalises, normalizarRelatorio } from './radar-relatorio';

/**
 * Convenções do Estúdio de Criativos (o projeto local `Criativos`, cujos arquivos ficam
 * no Google Drive em "Estúdio de Criativos/<Cliente>/…"). Espelha `scripts/estudio.mjs`
 * e `scripts/formatos.mjs` de lá — se uma convenção mudar no Estúdio, mudar aqui também.
 */

/** Impressão digital curta de qualquer conteúdo (para saber se uma peça mudou depois de avaliada). */
export const impressao = (conteudo: unknown) =>
  createHash('sha1').update(JSON.stringify(conteudo ?? null)).digest('base64url').slice(0, 16);

/**
 * Chave de uma peça de anúncio para a avaliação do cliente: a pasta + o nome sem o formato
 * ("png/c1-dor__4x5.png" e "png/c1-dor__9x16.png" → "png/c1-dor"). Os formatos da mesma peça
 * são avaliados juntos.
 */
export function itemDaPeca(sub: string, arquivo: string): string {
  const partes = arquivo.replace(/\.png$/i, '').split('__');
  return `${sub}/${partes.length > 1 ? partes.slice(0, -1).join('__') : partes[0]}`;
}

/**
 * A coleta semanal (Instagram + Radar) roda sozinha no servidor do Render (que define RENDER=true)
 * ou quando ESTUDIO_COLETA_AUTOMATICA=true. Em desenvolvimento fica desligada, para não rodar duas vezes.
 */
export function coletaAutomaticaLigada(get: (k: string) => string | undefined): boolean {
  if (process.env.SERVER_MODE !== 'http') return false;
  const flag = get('ESTUDIO_COLETA_AUTOMATICA')?.trim().toLowerCase();
  if (flag) return ['true', '1', 'sim'].includes(flag);
  return !!get('RENDER');
}

/** O radar e a coleta do Instagram rodam a cada 14 dias (uma quinzena: 2 semanas, de segunda a domingo). */
export const DIAS_CICLO = 14;
/** A primeira quinzena: segunda, 7/12/2026, às 6h de Brasília (9h UTC; o Brasil não tem horário de verão). */
const ANCORA_CICLO = Date.UTC(2026, 11, 7, 9, 0, 0);

/**
 * Início da quinzena de coleta: uma segunda-feira às 6h de Brasília, de 14 em 14 dias a partir de 7/12/2026.
 * Antes das 6h da segunda que abre a quinzena, ainda vale a anterior.
 */
export function inicioJanelaColeta(agora: Date = new Date()): Date {
  const passo = DIAS_CICLO * 864e5;
  return new Date(ANCORA_CICLO + Math.floor((agora.getTime() - ANCORA_CICLO) / passo) * passo);
}

/** Folga mínima do plano: com a próxima virada (segunda) a menos de 7 dias, o plano vai até a virada seguinte. */
export const FOLGA_PLANO = 7;

/**
 * Dias do plano (AAAA-MM-DD): de hoje até a véspera da próxima virada de quinzena. Se a virada estiver a menos
 * de 7 dias, vai até a véspera da seguinte (o plano tem de 7 a 20 dias) e a virada logo depois não o refaz.
 */
export function quinzenaDoPlano(hoje: string = hojeBrasil()) {
  const meioDia = new Date(`${hoje}T12:00:00Z`);
  const virada = new Date(inicioJanelaColeta(meioDia).getTime() + DIAS_CICLO * 864e5).toISOString().slice(0, 10);
  let dias = Math.round((Date.parse(`${virada}T12:00:00Z`) - meioDia.getTime()) / 864e5);
  if (dias < FOLGA_PLANO) dias += DIAS_CICLO;
  return { inicio: hoje, fim: diasAntes(hoje, -(dias - 1)) };
}

/** O plano que vai até `ate` ainda cobre a semana que começa em `hoje`? (Então a coleta automática espera.) */
export const planoCobre = (ate: string | undefined, hoje: string) => !!ate && ate >= diasAntes(hoje, -(FOLGA_PLANO - 1));

export const PASTAS = {
  criativos: 'criativos',
  produtos: 'produtos',
  postagens: 'postagens',
} as const;

/** Pasta de semana: "2026-12-07 a 2026-12-13" (segunda a domingo). */
export const PASTA_SEMANA = /^(\d{4}-\d{2}-\d{2}) a (\d{4}-\d{2}-\d{2})$/;
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SIGLA = /^[A-Z]{2,5}$/;
export const DATA = /^\d{4}-\d{2}-\d{2}$/;

export const FORMATOS: Record<string, { w: number; h: number; rotulo: string }> = {
  '4x5': { w: 1080, h: 1350, rotulo: 'Feed 4:5' },
  '1x1': { w: 1080, h: 1080, rotulo: 'Feed 1:1' },
  '9x16': { w: 1080, h: 1920, rotulo: 'Stories/Reels 9:16' },
  tt9x16: { w: 1080, h: 1920, rotulo: 'TikTok 9:16' },
  '191x1': { w: 1200, h: 628, rotulo: 'Google 1,91:1' },
  g1x1: { w: 1200, h: 1200, rotulo: 'Google 1:1' },
  g4x5: { w: 960, h: 1200, rotulo: 'Google 4:5' },
};
const ORDEM_FORMATOS = Object.keys(FORMATOS);
export const ordemFormato = (f: string) => {
  const i = ORDEM_FORMATOS.indexOf(f);
  return i < 0 ? 99 : i;
};

export const TIPOS_POST: Record<string, string> = {
  reels: 'Reels', carrossel: 'Carrossel', post: 'Post', stories: 'Stories', tiktok: 'TikTok',
};

export const STATUS_PRODUTO: Record<string, string> = {
  ativo: 'No ar', preparando: 'Em preparação', pausado: 'Pausado', arquivado: 'Arquivado',
};

/** Data de hoje (AAAA-MM-DD) em Brasília. */
export const hojeBrasil = (quando: Date = new Date()) => quando.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** AAAA-MM-DD menos N dias. */
export function diasAntes(data: string, n: number): string {
  const [a, m, d] = data.split('-').map(Number);
  const dt = new Date(a, m - 1, d, 12);
  dt.setDate(dt.getDate() - n);
  return iso(dt);
}

/** Semana (segunda a domingo) que contém a data, com o código ISO usado no nome dos anúncios (ex.: 26S50). */
export function semanaDe(data: string = hojeBrasil()) {
  const [a, m, d] = data.split('-').map(Number);
  const dia = new Date(a, m - 1, d, 12);
  const segunda = new Date(dia);
  segunda.setDate(dia.getDate() - ((dia.getDay() + 6) % 7));
  const domingo = new Date(segunda);
  domingo.setDate(segunda.getDate() + 6);
  const quinta = new Date(Date.UTC(segunda.getFullYear(), segunda.getMonth(), segunda.getDate() + 3));
  const anoIso = quinta.getUTCFullYear();
  const numero = Math.ceil(((quinta.getTime() - Date.UTC(anoIso, 0, 1)) / 864e5 + 1) / 7);
  return {
    inicio: iso(segunda),
    fim: iso(domingo),
    codigo: `${String(anoIso).slice(2)}S${String(numero).padStart(2, '0')}`,
  };
}

/** "23 a 29/11" ou "30/11 a 6/12". */
export function rotuloSemana(inicio: string, fim: string): string {
  const [, m1, d1] = inicio.split('-').map(Number);
  const [, m2, d2] = fim.split('-').map(Number);
  return m1 === m2
    ? `${d1} a ${d2}/${String(m2).padStart(2, '0')}`
    : `${d1}/${String(m1).padStart(2, '0')} a ${d2}/${String(m2).padStart(2, '0')}`;
}

/** Código do anúncio de uma peça: 26S50-IR-C1-4x5 (semana, sigla do produto, conceito + variação, formato). */
export const codigoPeca = (semana: string, conceito: string, variacao: string, formato: string, sigla = '') =>
  [semana, sigla, `${conceito}${variacao ? String(variacao).toUpperCase().replace(/[^A-Z0-9]/g, '') : ''}`, formato]
    .filter(Boolean)
    .join('-');

export const diasDesde = (data?: string | null): number | null =>
  DATA.test(data ?? '') ? Math.round((Date.parse(hojeBrasil()) - Date.parse(data as string)) / 864e5) : null;

export const texto1 = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

/** "@perfil" a partir de @, link ou nome do Instagram/TikTok. */
export const arrobaRede = (v: unknown) => {
  const u = texto1(v)
    .replace(/^(https?:\/\/)?(www\.)?(instagram|tiktok)\.com\/@?/i, '')
    .replace(/[/?#].*$/, '')
    .replace(/^@+/, '');
  return u ? `@${u}` : '';
};

export function lerJsonSeguro<T = any>(texto: string | null): T | null {
  if (!texto) return null;
  try {
    return JSON.parse(texto.replace(/^﻿/, '')) as T;
  } catch {
    return null;
  }
}

const objs = (v: unknown): any[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];

const ID_POST = /^P\d{1,2}$/;
/** plano.json de uma semana de postagens (escrito pelo Claude no Estúdio), com id, tipo e redes conferidos. */
export function normalizarPlano(p: any) {
  if (!p || typeof p !== 'object') return null;
  const vistos = new Set<string>();
  const posts = objs(p.posts).map((x, i) => {
    let id = ID_POST.test(String(x.id ?? '').toUpperCase()) ? String(x.id).toUpperCase() : `P${i + 1}`;
    if (vistos.has(id)) id = `P${i + 1}`;
    vistos.add(id);
    const tipo = TIPOS_POST[x.tipo] ? x.tipo : 'post';
    const redes = (Array.isArray(x.redes) ? x.redes : []).filter((r: string) => ['instagram', 'tiktok'].includes(r));
    return {
      id,
      dia: DATA.test(x.dia ?? '') ? x.dia : '',
      hora: texto1(x.hora),
      tipo,
      redes: redes.length ? redes : [tipo === 'tiktok' ? 'tiktok' : 'instagram'],
      funil: texto1(x.funil),
      pilar: texto1(x.pilar),
      produto: texto1(x.produto) || 'empresa',
      titulo: texto1(x.titulo),
      gancho: texto1(x.gancho),
      legenda: texto1(x.legenda),
      cta: texto1(x.cta),
      hashtags: texto1(x.hashtags),
      roteiro: texto1(x.roteiro),
      stories: objs(x.stories).map((s) => ({ texto: texto1(s.texto), figurinha: texto1(s.figurinha) })),
      radar: texto1(x.radar),
      porque: texto1(x.porque),
    };
  });
  return {
    objetivo: texto1(p.objetivo),
    resumo: texto1(p.resumo),
    metas: objs(p.metas).map((m) => ({ metrica: texto1(m.metrica), meta: texto1(m.meta) })),
    acoes: (Array.isArray(p.acoes) ? p.acoes : []).map(texto1).filter(Boolean),
    posts,
  };
}

const ID_ROTEIRO = /^R\d{1,3}$/;
const HORA = /^([01]?\d|2[0-3])[:h]([0-5]\d)$/;
export const PILARES_PAUTA = ['alcance', 'conexao', 'autoridade', 'conversao'] as const;
export const ESTILOS_PAUTA = [
  'fala-camera', 'fala-editada', 'audio-ilustrado', 'texto-narracao', 'bastidor', 'sem-rosto', 'resposta-comentario', 'tendencia', 'arte',
] as const;
export const OBJETIVOS_PAUTA = ['compartilhar', 'salvar', 'seguir', 'comentar', 'conversa'] as const;
export const STATUS_PAUTA = ['proposta', 'aprovada', 'descartada', 'produzida'] as const;
const sem = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const umDe = <T extends readonly string[]>(lista: T, v: unknown): T[number] | '' => {
  const s = sem(texto1(v));
  return (lista as readonly string[]).includes(s) ? (s as T[number]) : '';
};
const textos = (v: unknown, n = 20) => (Array.isArray(v) ? v.map(texto1).filter(Boolean).slice(0, n) : []);

/** Uma parte do roteiro (tempo, card ou tela). */
function normalizarParte(p: any) {
  return {
    rotulo: texto1(p.rotulo ?? p.tempo),
    fala: texto1(p.fala),
    tela: texto1(p.tela ?? p.texto),
    cena: texto1(p.cena ?? p.imagem ?? p.visual),
    figurinha: texto1(p.figurinha),
  };
}

/**
 * Uma pauta do radar (v2: dia, pilar, estilo, 2 ganchos, status) ou um roteiro do radar v1 (sem dia).
 * O roteiro completo (partes, legenda, kit) vem junto quando já foi escrito.
 */
export function normalizarPauta(x: any, id: string) {
  const partes = (Array.isArray(x.partes) ? x.partes : [])
    .map((p: any) => (typeof p === 'string' ? { tela: p } : p))
    .filter((p: any) => p && typeof p === 'object')
    .map(normalizarParte);
  const ganchos = textos(x.ganchos, 3);
  const gancho = texto1(x.gancho) || ganchos[0] || '';
  if (gancho && !ganchos.includes(gancho)) ganchos.unshift(gancho);
  const formato = TIPOS_POST[x.formato] ? x.formato : 'post';
  const redes = (Array.isArray(x.rede) ? x.rede : Array.isArray(x.redes) ? x.redes : []).filter((r: string) => ['instagram', 'tiktok'].includes(r));
  const hora = HORA.exec(texto1(x.hora));
  const kit = x.kit && typeof x.kit === 'object' ? x.kit : null;
  const loop = x.loop && typeof x.loop === 'object' ? x.loop : null;
  return {
    id,
    dia: DATA.test(x.dia ?? '') ? x.dia : '',
    hora: hora ? `${hora[1].padStart(2, '0')}:${hora[2]}` : '',
    formato,
    rede: redes.length ? [...new Set(redes)] : [formato === 'tiktok' ? 'tiktok' : 'instagram'],
    pilar: umDe(PILARES_PAUTA, x.pilar),
    estilo: umDe(ESTILOS_PAUTA, x.estilo),
    objetivo: umDe(OBJETIVOS_PAUTA, x.objetivo),
    status: umDe(STATUS_PAUTA, x.status) || 'proposta',
    serie: x.serie === true,
    /** A série do plano de social media (s1, s2…): não muda quando a série é renomeada. */
    serieId: /^s\d{1,2}$/.test(texto1(x.serieId)) ? texto1(x.serieId) : '',
    produto: texto1(x.produto) || 'empresa',
    titulo: texto1(x.titulo),
    gancho,
    ganchos: ganchos.slice(0, 3),
    precisaGravar: typeof x.precisaGravar === 'boolean' ? x.precisaGravar : null,
    duracao: texto1(x.duracao),
    partes,
    roteiro: texto1(x.roteiro),
    legenda: texto1(x.legenda),
    cta: texto1(x.cta),
    hashtags: texto1(x.hashtags),
    edicao: texto1(x.edicao),
    loop: loop ? { aberto: texto1(loop.aberto), fechamento: texto1(loop.fechamento) } : null,
    kit: kit
      ? {
          local: texto1(kit.local),
          enquadramento: texto1(kit.enquadramento),
          roupa: texto1(kit.roupa),
          tomadas: textos(kit.tomadas, 12),
          teleprompter: texto1(kit.teleprompter),
        }
      : null,
    fonte: texto1(x.fonte),
    porque: texto1(x.porque),
    /** Ideias de visual (arte, fotos, fundos) para quem produz. */
    visual: normalizarVisual(x.visual),
    /** Quando o roteiro completo foi escrito (vazio = só a pauta). */
    roteiroEm: texto1(x.roteiroEm),
    editadoEm: texto1(x.editadoEm),
  };
}

export type Pauta = ReturnType<typeof normalizarPauta>;

/** O que identifica uma versão do radar (as edições e os roteiros valem só para ela). */
export const chaveRadar = (r: any) => texto1(r?.atualizadoEm) || texto1(r?.atualizado);

/** Campos que a equipe pode mudar numa pauta pelo site. */
export const CAMPOS_EDITAVEIS = [
  'titulo', 'gancho', 'ganchos', 'dia', 'hora', 'formato', 'pilar', 'estilo', 'objetivo', 'status', 'porque',
  'partes', 'legenda', 'cta', 'hashtags', 'duracao', 'edicao', 'visual',
] as const;

/** Mudança numa pauta: uma edição do site ou um roteiro escrito pelo Claude (em = quando; a mais nova vale por cima). */
export interface RemendoPauta {
  id: string;
  em: string;
  campos: Record<string, unknown>;
}

/** Aplica as edições e os roteiros, do mais velho ao mais novo, e normaliza de novo. */
export function aplicarRemendos<T extends { roteiros: Pauta[] }>(radar: T, remendos: RemendoPauta[]): T {
  if (!remendos.length) return radar;
  const ordem = [...remendos].sort((a, b) => a.em.localeCompare(b.em));
  const roteiros = radar.roteiros.map((p) => {
    const meus = ordem.filter((r) => r.id === p.id);
    if (!meus.length) return p;
    let atual: any = { ...p };
    for (const r of meus) atual = { ...atual, ...r.campos };
    return normalizarPauta(atual, p.id);
  });
  return { ...radar, roteiros };
}

/**
 * Impressão digital de uma pauta para a resposta do cliente: muda quando o texto ou o roteiro mudam
 * (mudar só o status não conta). "roteiro:" = o cliente já viu o roteiro; "pauta:" = só a ideia.
 */
export function versaoPauta(p: { roteiroEm?: string; editadoEm?: string }): string {
  const r = texto1(p.roteiroEm);
  const ultima = [r, texto1(p.editadoEm)].sort().pop() ?? '';
  return `${r ? 'roteiro' : 'pauta'}:${ultima}`;
}

export const etapaDaVersao = (v: string): 'pauta' | 'roteiro' => (String(v ?? '').startsWith('roteiro:') ? 'roteiro' : 'pauta');

/**
 * A próxima pauta que o cliente aprovou e ainda não tem roteiro, pela ordem do calendário (ou null).
 * Um pedido automático por resposta: se já pediram o roteiro depois do "aprovado", não pede de novo
 * (o roteiro pode estar subindo pelo Drive, ou o pedido deu erro e fica para a equipe).
 */
export function proximaParaRoteiro(
  pautas: { id: string; dia?: string; status?: string; roteiroEm?: string; partes?: unknown[]; roteiro?: unknown }[],
  respostas: Record<string, { status: string; atualizadoEm: string; desatualizada: boolean } | undefined>,
  pedidos: { id: string; criadoEm: string }[],
): string | null {
  const livres = pautas.filter((p) => {
    const r = respostas[p.id];
    if (!r || r.status !== 'aprovado' || r.desatualizada) return false;
    if (texto1(p.roteiroEm) || (Array.isArray(p.partes) && p.partes.length) || texto1(p.roteiro)) return false;
    if (p.status === 'descartada' || p.status === 'produzida') return false;
    return !pedidos.some((x) => x.id === p.id && x.criadoEm >= r.atualizadoEm);
  });
  const dia = (p: { dia?: string }) => texto1(p.dia) || '9999-99-99';
  livres.sort((a, b) => dia(a).localeCompare(dia(b)) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return livres[0]?.id ?? null;
}

/** radar.json (Radar de conteúdo do Estúdio). v2: plano da quinzena com pautas por dia; v1: roteiros soltos. */
export function normalizarRadar(r: any) {
  if (!r || typeof r !== 'object') return null;
  const vistos = new Set<string>();
  const roteiros = objs(r.roteiros).map((x, i) => {
    let id = ID_ROTEIRO.test(String(x.id ?? '').toUpperCase()) ? String(x.id).toUpperCase() : `R${i + 1}`;
    if (vistos.has(id)) id = `R${i + 1}`;
    vistos.add(id);
    return normalizarPauta(x, id);
  });
  const seg = r.seguidores && typeof r.seguidores === 'object' ? r.seguidores : {};
  const q = r.quinzena && typeof r.quinzena === 'object' ? r.quinzena : {};
  const serie = r.serie && typeof r.serie === 'object' ? r.serie : null;
  const link = (u: unknown) => (/^https?:\/\//i.test(texto1(u)) ? texto1(u) : '');
  return {
    versao: Number(r.versao) === 2 ? 2 : 1,
    atualizado: DATA.test(r.atualizado ?? '') ? r.atualizado : DATA.test(texto1(r.atualizadoEm).slice(0, 10)) ? texto1(r.atualizadoEm).slice(0, 10) : '',
    atualizadoEm: Number.isFinite(Date.parse(texto1(r.atualizadoEm))) ? texto1(r.atualizadoEm) : '',
    quinzena: DATA.test(q.inicio ?? '') && DATA.test(q.fim ?? '') ? { inicio: q.inicio as string, fim: q.fim as string } : null,
    origem: texto1(r.origem),
    modelo: texto1(r.modelo),
    decisoes: textos(r.decisoes, 8),
    emAlta: objs(r.emAlta)
      .map((x) => ({ tema: texto1(x.tema), porque: texto1(x.porque), sinal: texto1(x.sinal), numero: texto1(x.numero) }))
      .filter((x) => x.tema)
      .slice(0, 6),
    serie: serie && texto1(serie.nome) ? { nome: texto1(serie.nome), ideia: texto1(serie.ideia), dia: texto1(serie.dia) } : null,
    /** O plano de social media que este radar propôs (o da equipe fica em social.json › plano e vale por cima). */
    plano: normalizarPlanoSocial(r.plano),
    blog: objs(r.blog)
      .map((x) => ({
        titulo: texto1(x.titulo),
        tese: texto1(x.tese),
        palavraChave: texto1(x.palavraChave),
        buscas: Number.isFinite(Number(x.buscas)) && x.buscas !== '' && x.buscas != null ? Number(x.buscas) : null,
        porque: texto1(x.porque),
        produto: texto1(x.produto) || 'empresa',
      }))
      .filter((x) => x.titulo)
      .slice(0, 8),
    novidades: objs(r.novidades)
      .map((x) => ({ titulo: texto1(x.titulo), resumo: texto1(x.resumo), fonte: link(x.fonte), pauta: texto1(x.pauta) }))
      .filter((x) => x.titulo)
      .slice(0, 8),
    // O que a pesquisa na web achou e onde (Google, notícias, Facebook…), com o link.
    pesquisa: objs(r.pesquisa)
      .map((x) => ({ onde: texto1(x.onde), achado: texto1(x.achado), link: link(x.link), busca: texto1(x.busca), porque: texto1(x.porque) }))
      .filter((x) => x.achado)
      .slice(0, 24),
    sementes: textos(r.sementes, 12),
    /** O relatório da pesquisa: a ideia da quinzena, a base nos dados da empresa e cada passo (onde, o quê, por quê). */
    relatorio: normalizarRelatorio(r.relatorio),
    /** O que o radar viu no site e no Google Meu Negócio (aparece nessas telas). */
    analises: normalizarAnalises(r.analises),
    resumo: texto1(r.resumo),
    concorrentes: objs(r.concorrentes)
      .map((x) => ({
        arroba: arrobaRede(x.arroba),
        nome: texto1(x.nome),
        porque: texto1(x.porque),
        crescimento: texto1(x.crescimento),
        oQueFunciona: texto1(x.oQueFunciona),
        destaques: objs(x.destaques).map((d) => ({
          gancho: texto1(d.gancho),
          formato: texto1(d.formato),
          numeros: texto1(d.numeros),
          link: /^https:\/\/(www\.)?(instagram|tiktok)\.com\//i.test(texto1(d.link)) ? texto1(d.link) : '',
          porque: texto1(d.porque),
        })),
      }))
      .filter((x) => x.arroba),
    seguidores: {
      resumo: texto1(seg.resumo),
      posts: objs(seg.posts).map((p) => ({ id: texto1(p.id), porque: texto1(p.porque) })),
    },
    perguntas: objs(r.perguntas).map((q) => ({
      pergunta: texto1(q.pergunta),
      vezes: Number.isFinite(Number(q.vezes)) ? Number(q.vezes) : null,
      produto: texto1(q.produto) || 'empresa',
      fonte: texto1(q.fonte),
      pauta: texto1(q.pauta),
    })),
    roteiros,
    fontes: (Array.isArray(r.fontes) ? r.fontes : []).map(texto1).filter((u: string) => /^https?:\/\//i.test(u)),
  };
}
