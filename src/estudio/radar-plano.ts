import type { Pauta, RemendoPauta } from './estudio-util';

/**
 * Plano de social media do cliente (pedido do usuário em 26/12/2026): a ideia do perfil, as séries fixas
 * e o mix de conteúdo (quanto é conteúdo, quanto é vida real, quanto é convite para conversar).
 *
 * - O plano da quinzena (radar) traz uma proposta em "plano"; a equipe edita no site e o plano editado fica
 *   em postagens/social.json › plano. Daí em diante ele manda: vai junto do pedido de cada plano novo
 *   (diagnostico.json › plano no computador; no prompt pela API) e o Claude segue os nomes e o mix.
 * - Renomear uma série troca o nome nos posts de hoje em diante do plano da vez (pauta, ganchos, legenda e
 *   roteiro), sem pedir nova resposta do cliente. Mudar o resto (ideia, mix, séries novas) pode refazer os
 *   próximos posts que ainda estão livres (ver `travada`).
 * - Radar antigo, sem "plano": o plano sai do que já existe (a série do radar, os títulos que se repetem
 *   como "Mito × verdade: …" e o mix real dos pilares).
 *
 * Sem import de valor de estudio-util (ele importa daqui): só tipos.
 */

export interface SeriePlano {
  /** s1, s2…: não muda quando a série é renomeada (as pautas guardam o serieId). */
  id: string;
  nome: string;
  /** Dia da semana fixo (segunda… domingo) ou vazio. */
  dia: string;
  /** Formato de costume (reels, carrossel, post, stories, tiktok) ou vazio. */
  formato: string;
  ideia: string;
}

/** Porcentagens que somam 100. conteudo = alcance + autoridade · pessoal = conexão · convite = conversão. */
export interface MixPlano {
  conteudo: number;
  pessoal: number;
  convite: number;
}

/**
 * Uma área ou tema do perfil (pedido do usuário em 27/12/2026: o perfil pode trabalhar mais de uma área).
 * O radar propõe as opções (dos produtos e da pesquisa); a equipe liga ou desliga cada uma.
 */
export interface TemaPlano {
  /** t1, t2…: não muda quando o tema é renomeado. */
  id: string;
  nome: string;
  /** Slug do produto do tema, ou vazio (tema da empresa). */
  produto: string;
  /** false = a equipe não quer este tema no perfil (o plano não usa). */
  ativo: boolean;
  /** O que entra nele, em uma frase. */
  ideia: string;
}

export interface PlanoSocial {
  ideia: string;
  /** As áreas e os temas do perfil (os ativos entram no plano; os desligados, não). */
  temas: TemaPlano[];
  series: SeriePlano[];
  mix: MixPlano;
  /** Como o TikTok aproveita os Reels (o mesmo vídeo) e o que é só dele. */
  tiktok: string;
  editadoEm: string;
}

/** equipe = editado no site (social.json) · plano = proposta do plano da quinzena · calculado = tirado do radar antigo. */
export type OrigemPlano = 'equipe' | 'plano' | 'calculado';

export interface VisualPauta {
  /** A ideia da arte (ex.: "calendário de dezembro com o dia 2 de janeiro circulado"). */
  arte: string;
  /** Fotos que dá para usar ou tirar. */
  fotos: string[];
  /** Fundos e cenários. */
  fundos: string[];
}

export const MIX_PADRAO: MixPlano = { conteudo: 60, pessoal: 25, convite: 15 };
export const DIAS_SEMANA = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'] as const;
const FORMATOS = ['reels', 'carrossel', 'post', 'stories', 'tiktok'];
const MAX_SERIES = 6;
const MAX_TEMAS = 8;

/** Pilar da pauta → parte do mix. */
export const PARTE_DO_PILAR: Record<string, keyof MixPlano> = {
  alcance: 'conteudo',
  autoridade: 'conteudo',
  conexao: 'pessoal',
  conversao: 'convite',
};

const txt = (v: unknown, n = 4000) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim()).slice(0, n);
const sem = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const lista = (v: unknown, n: number, tam: number) =>
  (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map((x) => txt(x, tam)).filter(Boolean).slice(0, n);

/** "Quarta-feira", "toda qua", "qua" → "quarta"; sem dia reconhecido → "". */
export function diaDaSemana(v: unknown): string {
  const m = /(?:^|[^a-z])(seg|ter|qua|qui|sex|sab|dom)/.exec(sem(txt(v, 40)));
  if (!m) return '';
  return DIAS_SEMANA[['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'].indexOf(m[1])];
}

/** Dia da semana de uma data AAAA-MM-DD. */
export const diaDaData = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? DIAS_SEMANA[(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7] : '');

/** Três números que somam 100 (vazio ou zerado = o padrão do método). */
export function normalizarMix(v: any): MixPlano {
  const n = (x: unknown) => Math.max(0, Math.min(100, Math.round(Number(x) || 0)));
  const m = { conteudo: n(v?.conteudo), pessoal: n(v?.pessoal), convite: n(v?.convite) };
  const soma = m.conteudo + m.pessoal + m.convite;
  if (!soma) return { ...MIX_PADRAO };
  if (soma === 100) return m;
  const r = {
    conteudo: Math.round((m.conteudo / soma) * 100),
    pessoal: Math.round((m.pessoal / soma) * 100),
    convite: Math.round((m.convite / soma) * 100),
  };
  const maior = (Object.keys(r) as (keyof MixPlano)[]).sort((a, b) => r[b] - r[a])[0];
  r[maior] += 100 - (r.conteudo + r.pessoal + r.convite);
  return r;
}

export function normalizarVisual(v: any): VisualPauta | null {
  if (!v || typeof v !== 'object') return null;
  const r = { arte: txt(v.arte, 600), fotos: lista(v.fotos ?? v.foto, 4, 300), fundos: lista(v.fundos ?? v.fundo, 4, 300) };
  return r.arte || r.fotos.length || r.fundos.length ? r : null;
}

/** O plano como veio (do radar, do social.json ou da tela); null se não for objeto. */
export function normalizarPlanoSocial(v: any): PlanoSocial | null {
  if (!v || typeof v !== 'object') return null;
  const vistos = new Set<string>();
  const series = (Array.isArray(v.series) ? v.series : [])
    .filter((s: any) => s && typeof s === 'object' && txt(s.nome))
    .slice(0, MAX_SERIES)
    .map((s: any) => {
      let id = /^s\d{1,2}$/.test(txt(s.id)) ? txt(s.id) : '';
      if (!id || vistos.has(id)) {
        let k = 1;
        while (vistos.has(`s${k}`)) k++;
        id = `s${k}`;
      }
      vistos.add(id);
      return {
        id,
        nome: txt(s.nome, 80),
        dia: diaDaSemana(s.dia),
        formato: FORMATOS.includes(txt(s.formato)) ? txt(s.formato) : '',
        ideia: txt(s.ideia, 400),
      };
    });
  return {
    ideia: txt(v.ideia, 1200),
    temas: normalizarTemas(v.temas),
    series,
    mix: normalizarMix(v.mix),
    tiktok: txt(v.tiktok, 800),
    editadoEm: txt(v.editadoEm, 40),
  };
}

/** Os temas do perfil: ids t1, t2… sem repetir, nome obrigatório e sem nome repetido; ativo é o padrão. */
export function normalizarTemas(v: unknown): TemaPlano[] {
  const vistos = new Set<string>();
  const nomes = new Set<string>();
  const r: TemaPlano[] = [];
  for (const t of Array.isArray(v) ? v : []) {
    if (r.length >= MAX_TEMAS) break;
    const x: any = typeof t === 'string' ? { nome: t } : t && typeof t === 'object' ? t : null;
    const nome = txt(x?.nome, 80);
    if (!nome || nomes.has(sem(nome))) continue;
    let id = /^t\d{1,2}$/.test(txt(x.id)) ? txt(x.id) : '';
    if (!id || vistos.has(id)) {
      let k = 1;
      while (vistos.has(`t${k}`)) k++;
      id = `t${k}`;
    }
    vistos.add(id);
    nomes.add(sem(nome));
    const produto = txt(x.produto, 60);
    r.push({
      id,
      nome,
      produto: /^[a-z0-9-]{1,60}$/.test(produto) && produto !== 'empresa' ? produto : '',
      ativo: x.ativo !== false,
      ideia: txt(x.ideia, 300),
    });
  }
  return r;
}

/** O mix real das pautas (sem as descartadas; stories contam como qualquer post). */
export function mixDasPautas(pautas: Pick<Pauta, 'pilar' | 'status'>[]): MixPlano | null {
  const conta = { conteudo: 0, pessoal: 0, convite: 0 };
  let total = 0;
  for (const p of pautas) {
    const parte = PARTE_DO_PILAR[p.pilar];
    if (!parte || p.status === 'descartada') continue;
    conta[parte]++;
    total++;
  }
  if (!total) return null;
  return normalizarMix({
    conteudo: (conta.conteudo / total) * 100,
    pessoal: (conta.pessoal / total) * 100,
    convite: (conta.convite / total) * 100,
  });
}

const maisComum = (xs: string[]) => {
  const n = new Map<string, number>();
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
};

/** "Mito × verdade: o recesso…" → "Mito × verdade" (o começo do título antes de ":" ou " — "). */
export function prefixoDeSerie(titulo: string): string {
  const m = /^(.{3,40}?)\s*(?::|\s[—–-]\s)\s*\S/.exec(txt(titulo));
  return m ? m[1].trim() : '';
}

/**
 * O plano de um radar sem "plano": a série dele (com as pautas marcadas "serie") e os começos de título
 * que se repetem em 2 ou mais posts do feed (quadros fixos de fato), com o dia e o formato mais comuns.
 */
export function planoCalculado(radar: { serie?: { nome: string; ideia: string; dia: string } | null; roteiros: Pauta[] }): PlanoSocial {
  const pautas = radar.roteiros.filter((p) => p.status !== 'descartada');
  const series: SeriePlano[] = [];
  if (radar.serie?.nome) {
    const delas = pautas.filter((p) => p.serie);
    series.push({
      id: 's1',
      nome: radar.serie.nome,
      dia: diaDaSemana(radar.serie.dia) || maisComum(delas.map((p) => diaDaData(p.dia))),
      formato: maisComum(delas.map((p) => p.formato)),
      ideia: radar.serie.ideia,
    });
  }
  const porPrefixo = new Map<string, Pauta[]>();
  for (const p of pautas) {
    if (p.formato === 'stories') continue;
    const pre = prefixoDeSerie(p.titulo);
    if (!pre) continue;
    const chave = sem(pre);
    porPrefixo.set(chave, [...(porPrefixo.get(chave) ?? []), p]);
  }
  for (const grupo of porPrefixo.values()) {
    if (grupo.length < 2 || series.length >= MAX_SERIES) continue;
    const nome = prefixoDeSerie(grupo[0].titulo);
    if (series.some((s) => sem(s.nome) === sem(nome))) continue;
    series.push({
      id: `s${series.length + 1}`,
      nome,
      dia: maisComum(grupo.map((p) => diaDaData(p.dia))),
      formato: maisComum(grupo.map((p) => p.formato)),
      ideia: '',
    });
  }
  return { ideia: '', temas: [], series, mix: mixDasPautas(pautas) ?? { ...MIX_PADRAO }, tiktok: '', editadoEm: '' };
}

/** A série de uma pauta no plano: pelo serieId, pelo começo do título ou (radar antigo) pela marca "serie". */
export function serieDaPauta(p: Pick<Pauta, 'serieId' | 'titulo' | 'serie'>, plano: PlanoSocial): SeriePlano | null {
  if (p.serieId) {
    const s = plano.series.find((x) => x.id === p.serieId);
    if (s) return s;
  }
  const pre = sem(prefixoDeSerie(p.titulo));
  if (pre) {
    const s = plano.series.find((x) => sem(x.nome) === pre);
    if (s) return s;
  }
  return p.serie && plano.series.length ? plano.series[0] : null;
}

// ── renomear uma série (sem IA) ──────────────────────────────────────────────

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Troca o nome velho pelo novo num texto (sem diferença de maiúsculas). */
export function trocarNome(texto: string, de: string, para: string): string {
  if (!texto || !de || de === para) return texto;
  return texto.replace(new RegExp(escapar(de), 'gi'), para);
}

/** As séries que mudaram de nome entre o plano velho e o novo (pelo id). */
export function renomeadas(velho: PlanoSocial | null, novo: PlanoSocial): { id: string; de: string; para: string }[] {
  if (!velho) return [];
  return novo.series
    .map((s) => ({ id: s.id, de: velho.series.find((v) => v.id === s.id)?.nome ?? '', para: s.nome }))
    .filter((r) => r.de && r.para && r.de !== r.para);
}

/**
 * Remendos que trocam o nome das séries nos posts de hoje em diante (e nos sem dia): título, ganchos,
 * porquê, legenda, chamada, roteiro (partes, edição, teleprompter) e as ideias de visual. Não marcam
 * "editadoEm": a resposta do cliente continua valendo (só o nome mudou). As pautas da série ganham o serieId.
 */
export function remendosDeNome(
  pautas: Pauta[],
  trocas: { id: string; de: string; para: string }[],
  plano: PlanoSocial,
  hoje: string,
  em: string,
): RemendoPauta[] {
  if (!trocas.length) return [];
  const t = (s: string) => trocas.reduce((acc, x) => trocarNome(acc, x.de, x.para), s);
  const r: RemendoPauta[] = [];
  for (const p of pautas) {
    if (p.dia && p.dia < hoje) continue;
    const campos: Record<string, unknown> = {};
    const muda = (k: string, antes: unknown, depois: unknown) => {
      if (JSON.stringify(antes) !== JSON.stringify(depois)) campos[k] = depois;
    };
    muda('titulo', p.titulo, t(p.titulo));
    muda('gancho', p.gancho, t(p.gancho));
    muda('ganchos', p.ganchos, p.ganchos.map(t));
    muda('porque', p.porque, t(p.porque));
    muda('legenda', p.legenda, t(p.legenda));
    muda('cta', p.cta, t(p.cta));
    muda('edicao', p.edicao, t(p.edicao));
    muda('roteiro', p.roteiro, t(p.roteiro));
    muda('partes', p.partes, p.partes.map((x) => ({ ...x, fala: t(x.fala), tela: t(x.tela), cena: t(x.cena) })));
    if (p.kit) muda('kit', p.kit, { ...p.kit, teleprompter: t(p.kit.teleprompter) });
    if (p.visual) muda('visual', p.visual, { arte: t(p.visual.arte), fotos: p.visual.fotos.map(t), fundos: p.visual.fundos.map(t) });
    // A série da pauta, pelo nome antigo (antes da troca), fica gravada no serieId.
    const velho: PlanoSocial = { ...plano, series: plano.series.map((s) => ({ ...s, nome: trocas.find((x) => x.id === s.id)?.de ?? s.nome })) };
    const serie = serieDaPauta(p, velho);
    if (serie && trocas.some((x) => x.id === serie.id) && p.serieId !== serie.id) campos.serieId = serie.id;
    if (Object.keys(campos).length) r.push({ id: p.id, em, campos });
  }
  return r;
}

// ── refazer os próximos posts com o plano novo ───────────────────────────────

/**
 * Pauta que o "refazer daqui em diante" não mexe: já passou, foi aprovada, produzida ou descartada, ou o
 * cliente já respondeu a versão de agora. Essas a equipe ajusta uma por uma ("Pedir ajuste").
 */
export function travada(p: Pick<Pauta, 'dia' | 'status'>, respondida: boolean, hoje: string): boolean {
  if (p.dia && p.dia < hoje) return true;
  if (p.status === 'aprovada' || p.status === 'produzida' || p.status === 'descartada') return true;
  return respondida;
}

/** Os campos que o "refazer" pode trocar numa pauta (dia e hora ficam: o calendário continua o mesmo). */
export const CAMPOS_REPLANO = [
  'titulo', 'gancho', 'ganchos', 'formato', 'pilar', 'estilo', 'objetivo', 'produto', 'porque', 'fonte', 'precisaGravar', 'duracao',
  'partes', 'serie', 'serieId', 'visual', 'rede',
] as const;

/** O que o Claude devolveu no "refazer" vira um remendo por pauta livre (as travadas e as de fora são ignoradas). */
export function remendosDoReplano(json: any, livres: Set<string>, em: string): RemendoPauta[] {
  const pautas = Array.isArray(json?.pautas) ? json.pautas : Array.isArray(json?.roteiros) ? json.roteiros : [];
  const r: RemendoPauta[] = [];
  for (const x of pautas) {
    const id = txt(x?.id).toUpperCase();
    if (!livres.has(id)) continue;
    const campos: Record<string, unknown> = {};
    for (const k of CAMPOS_REPLANO) if (x[k] !== undefined && x[k] !== null && x[k] !== '') campos[k] = x[k];
    if (!Object.keys(campos).length) continue;
    // Pauta nova no lugar da antiga: o roteiro velho não vale mais (o cliente responde à versão nova).
    r.push({ id, em, campos: { ...campos, partes: campos.partes ?? [], roteiroEm: '', legenda: '', cta: '', hashtags: '', edicao: '', loop: null, kit: null, roteiro: '', editadoEm: em } });
  }
  return r;
}

/** O plano em texto para o Claude (no plano novo e no "refazer"). */
export function textoPlano(p: PlanoSocial, origem: OrigemPlano): string {
  const quem = origem === 'equipe' ? 'definido pela equipe: siga os nomes das séries, o dia, o formato e o mix' : 'proposta anterior: pode melhorar';
  return [
    `## Plano de social media do cliente (${quem})`,
    p.ideia ? `Ideia do perfil: ${p.ideia}` : 'Ideia do perfil: (ainda não escrita: escreva em "plano.ideia")',
    p.temas.length
      ? `Áreas e temas do perfil (use só os ativos; devolva todos em "plano.temas" com o mesmo id e o "ativo" que está aqui):\n${p.temas
          .map((t) => `- ${t.id} · "${t.nome}"${t.produto ? ` · produto ${t.produto}` : ''} · ${t.ativo ? 'ativo' : 'DESLIGADO pela equipe: não usar'}${t.ideia ? ` · ${t.ideia}` : ''}`)
          .join('\n')}`
      : 'Áreas e temas: nenhum ainda (proponha em "plano.temas" as áreas que o perfil pode trabalhar: uma por produto e as da empresa).',
    `Mix: ${p.mix.conteudo}% conteúdo (pilares alcance + autoridade) · ${p.mix.pessoal}% vida real e bastidores (conexão) · ${p.mix.convite}% convite para conversar (conversão)`,
    p.series.length
      ? `Séries (use o id em "serieId" nas pautas da série e o nome exato no título):\n${p.series
          .map((s) => `- ${s.id} · "${s.nome}"${s.dia ? ` · toda ${s.dia}` : ''}${s.formato ? ` · ${s.formato}` : ''}${s.ideia ? ` · ${s.ideia}` : ''}`)
          .join('\n')}`
      : 'Séries: nenhuma ainda (proponha uma ou duas em "plano.series").',
    p.tiktok
      ? `TikTok: ${p.tiktok}`
      : 'TikTok: (escreva em "plano.tiktok", em 1 ou 2 frases, como o TikTok aproveita os Reels, o mesmo vídeo, e o que é só dele)',
  ].join('\n');
}
