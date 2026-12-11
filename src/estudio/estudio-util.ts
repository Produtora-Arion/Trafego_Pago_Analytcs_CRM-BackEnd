import { createHash } from 'crypto';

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

/**
 * Início da "semana de coleta": segunda-feira às 6h de Brasília (9h UTC; o Brasil não tem horário de verão).
 * Antes disso, ainda vale a segunda anterior.
 */
export function inicioJanelaColeta(agora: Date = new Date()): Date {
  const hoje = agora.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const [a, m, d] = hoje.split('-').map(Number);
  const diaSemana = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  const segunda = new Date(Date.UTC(a, m - 1, d - ((diaSemana + 6) % 7), 9, 0, 0));
  if (segunda.getTime() > agora.getTime()) segunda.setUTCDate(segunda.getUTCDate() - 7);
  return segunda;
}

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
export const hojeBrasil = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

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

const ID_ROTEIRO = /^R\d{1,2}$/;
/** radar.json (Radar de conteúdo do Estúdio): perfis do nicho, o que trouxe seguidor, perguntas e roteiros. */
export function normalizarRadar(r: any) {
  if (!r || typeof r !== 'object') return null;
  const vistos = new Set<string>();
  const roteiros = objs(r.roteiros).map((x, i) => {
    let id = ID_ROTEIRO.test(String(x.id ?? '').toUpperCase()) ? String(x.id).toUpperCase() : `R${i + 1}`;
    if (vistos.has(id)) id = `R${i + 1}`;
    vistos.add(id);
    const partes = (Array.isArray(x.partes) ? x.partes : [])
      .map((p: any) => (typeof p === 'string' ? { tela: p } : p))
      .filter((p: any) => p && typeof p === 'object')
      .map((p: any) => ({
        rotulo: texto1(p.rotulo ?? p.tempo),
        fala: texto1(p.fala),
        tela: texto1(p.tela ?? p.texto),
        cena: texto1(p.cena ?? p.imagem ?? p.visual),
        figurinha: texto1(p.figurinha),
      }));
    return {
      id,
      formato: TIPOS_POST[x.formato] ? x.formato : 'post',
      produto: texto1(x.produto) || 'empresa',
      titulo: texto1(x.titulo),
      gancho: texto1(x.gancho),
      partes,
      roteiro: texto1(x.roteiro),
      legenda: texto1(x.legenda),
      cta: texto1(x.cta),
      hashtags: texto1(x.hashtags),
      fonte: texto1(x.fonte),
      porque: texto1(x.porque),
    };
  });
  const seg = r.seguidores && typeof r.seguidores === 'object' ? r.seguidores : {};
  return {
    atualizado: DATA.test(r.atualizado ?? '') ? r.atualizado : '',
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
