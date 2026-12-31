/**
 * Ideias de criativos de anúncio (pedido do usuário em 29/12/2026): a cada radar, uma rodada nova de ideias de vídeo,
 * imagem e carrossel, com ganchos, chamadas para o WhatsApp e fotos para públicos diferentes, mais os anúncios da
 * Biblioteca da Meta que a equipe guardou. Só a equipe vê.
 *
 * Quem escreve a rodada é o Claude no computador (Criativos/scripts/ideias.mjs confere e guarda o histórico), na pasta
 * <Cliente>/ideias/ do Drive: ideias.json (a rodada), anuncios.json (guardados), escolhas.json (quero / não quero) e
 * criadas.json (as que viraram pedido). Mudou o formato lá? Ajustar aqui também.
 *
 * Só funções puras (testadas em estudio-ideias.spec.ts).
 */
import { DATA, diasAntes, hojeBrasil } from './estudio-util';

const txt = (v: unknown, n = 600) => (typeof v === 'string' ? v.trim() : v == null || typeof v === 'object' ? '' : String(v).trim()).slice(0, n);
const objs = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
const link = (v: unknown) => (/^https?:\/\/\S+$/i.test(txt(v)) ? txt(v, 1500) : '');
const data = (v: unknown) => (DATA.test(txt(v)) && !Number.isNaN(Date.parse(txt(v))) ? txt(v) : '');

/** A partir de quantos dias no ar um anúncio é bom sinal (quem paga para manter costuma estar vendendo). */
export const DIAS_BOM = 30;
export const MAX_ANUNCIOS = 200;

export type TipoIdeia = 'video' | 'imagem' | 'carrossel';

export interface Ideia {
  id: string;
  produto: string;
  tipo: TipoIdeia;
  modelo: string;
  nova: 'nova' | 'variacao' | 'aposta';
  titulo: string;
  publico: string;
  filtro: { fala: string; afasta: string };
  ganchos: { tipo: string; texto: string }[];
  roteiro: { tempo: string; fala: string; tela: string; cena: string }[];
  arte: string;
  chamada: { tipo: string; texto: string };
  mensagemWhats: string;
  foto: { quem: string; onde: string; momento: string; enquadramento: string; luz: string; origem: '' | 'usar' | 'tirar' | 'ia'; prompt: string };
  grava: string;
  duracao: string;
  porque: string;
  referencia: string;
}

/** Dias no ar até hoje (0 no primeiro dia); null sem data de início ou com data no futuro. */
export function diasNoAr(desde: string, hoje: string = hojeBrasil()): number | null {
  if (!data(desde) || desde > hoje) return null;
  return Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 864e5);
}

/** Biblioteca de Anúncios da Meta: ativos no Brasil que começaram há mais de 30 dias (o mesmo endereço do ideias.mjs). */
export function linkBiblioteca(termo: string, tipo: 'termo' | 'anunciante' = 'termo', hoje: string = hojeBrasil()): string {
  const p = new URLSearchParams({
    active_status: 'active', ad_type: 'all', country: 'BR', is_targeted_country: 'false', media_type: 'all',
    q: txt(termo, 120), search_type: tipo === 'anunciante' ? 'keyword_exact_phrase' : 'keyword_unordered',
  });
  p.set('start_date[min]', diasAntes(hoje, 730));
  p.set('start_date[max]', diasAntes(hoje, DIAS_BOM));
  return `https://www.facebook.com/ads/library/?${p}`;
}

function normalizarIdeia(i: any): Ideia | null {
  const id = txt(i.id, 4).toUpperCase();
  const titulo = txt(i.titulo, 200);
  if (!/^I\d{1,2}$/.test(id) || !titulo || !['video', 'imagem', 'carrossel'].includes(i.tipo)) return null;
  const f = i.foto ?? {};
  return {
    id, titulo, tipo: i.tipo,
    produto: txt(i.produto, 80),
    modelo: txt(i.modelo, 80),
    nova: ['nova', 'variacao', 'aposta'].includes(i.nova) ? i.nova : 'nova',
    publico: txt(i.publico, 300),
    filtro: { fala: txt(i.filtro?.fala, 300), afasta: txt(i.filtro?.afasta, 300) },
    ganchos: objs(i.ganchos).map((g) => ({ tipo: txt(g.tipo, 30), texto: txt(g.texto, 300) })).filter((g) => g.texto).slice(0, 8),
    roteiro: objs(i.roteiro).map((p) => ({ tempo: txt(p.tempo, 30), fala: txt(p.fala, 800), tela: txt(p.tela, 300), cena: txt(p.cena, 500) }))
      .filter((p) => p.fala || p.tela || p.cena).slice(0, 10),
    arte: txt(i.arte, 1200),
    chamada: { tipo: txt(i.chamada?.tipo, 30), texto: txt(i.chamada?.texto, 200) },
    mensagemWhats: txt(i.mensagemWhats, 400),
    foto: {
      quem: txt(f.quem, 300), onde: txt(f.onde, 300), momento: txt(f.momento, 300), enquadramento: txt(f.enquadramento, 200), luz: txt(f.luz, 200),
      origem: ['usar', 'tirar', 'ia'].includes(f.origem) ? f.origem : '', prompt: txt(f.prompt, 1500),
    },
    grava: txt(i.grava, 200),
    duracao: txt(i.duracao, 40),
    porque: txt(i.porque, 600),
    referencia: txt(i.referencia, 400),
  };
}

/** A rodada da vez, pronta para a tela. null = ainda não há nenhuma (ou o arquivo veio sem ideias). */
export function normalizarRodada(d: any, hoje: string = hojeBrasil()) {
  const vistos = new Set<string>();
  const ideias = objs(d?.ideias).map(normalizarIdeia).filter((i): i is Ideia => !!i && !vistos.has(i.id) && !!vistos.add(i.id)).slice(0, 40);
  if (!ideias.length) return null;
  return {
    em: txt(d.atualizadoEm, 40),
    meta: d.meta === 'venda' ? ('venda' as const) : ('contrato' as const),
    resumo: txt(d.resumo, 1200),
    padroes: (Array.isArray(d.padroes) ? d.padroes : []).map((p: unknown) => txt(p, 400)).filter(Boolean).slice(0, 12) as string[],
    ideias,
    anuncios: objs(d.anuncios).map((a) => {
      const desde = data(a.desde);
      const dias = diasNoAr(desde, hoje);
      return {
        anunciante: txt(a.anunciante, 120), area: txt(a.area, 80), link: link(a.link), desde, dias, bom: dias != null && dias >= DIAS_BOM,
        formato: txt(a.formato, 60), gancho: txt(a.gancho, 300), padrao: txt(a.padrao, 500), porque: txt(a.porque, 500),
        comoUsar: txt(a.comoUsar, 600), viuEm: txt(a.viuEm, 200),
      };
    }).filter((a) => a.anunciante || a.padrao).slice(0, 30),
    modelosNovos: objs(d.modelosNovos).map((m) => ({ nome: txt(m.nome, 80), tipo: txt(m.tipo, 20), como: txt(m.como, 800), quando: txt(m.quando, 400), inspirado: txt(m.inspirado, 300) }))
      .filter((m) => m.nome).slice(0, 12),
    ativos: objs(d.ativos).map((a) => ({
      nome: txt(a.nome, 160), tipo: txt(a.tipo, 20), como: txt(a.como, 800),
      serve: (Array.isArray(a.serve) ? a.serve : []).map((s: unknown) => txt(s, 4).toUpperCase()).filter((s: string) => /^I\d{1,2}$/.test(s)).slice(0, 12) as string[],
    })).filter((a) => a.nome).slice(0, 20),
  };
}
export type RodadaIdeias = NonNullable<ReturnType<typeof normalizarRodada>>;

/** As buscas prontas: as da rodada; sem rodada, os concorrentes da pesquisa e os produtos do cliente. */
export function buscasDaBiblioteca(d: any, pesquisa: any, produtos: { nome: string }[], hoje: string = hojeBrasil()) {
  const daRodada = objs(d?.buscas).map((b) => ({
    nome: txt(b.nome, 100) || txt(b.termo, 100), termo: txt(b.termo, 120), tipo: b.tipo === 'anunciante' ? ('anunciante' as const) : ('termo' as const),
    area: b.area === 'outra' ? ('outra' as const) : ('mesma' as const), porque: txt(b.porque, 300),
  }));
  const deApoio = [
    ...produtos.map((p) => ({ nome: txt(p.nome, 100), termo: txt(p.nome, 120), tipo: 'termo' as const, area: 'mesma' as const, porque: 'O que os outros anunciam para o mesmo público.' })),
    ...objs(pesquisa?.concorrentes).map((c) => ({ nome: txt(c.nome, 100), termo: txt(c.nome, 120), tipo: 'anunciante' as const, area: 'mesma' as const, porque: 'Concorrente da pesquisa do cliente.' })),
  ];
  const vistos = new Set<string>();
  return (daRodada.length ? daRodada : deApoio)
    .filter((b) => b.termo && !vistos.has(b.termo.toLowerCase()) && !!vistos.add(b.termo.toLowerCase()))
    .slice(0, 16)
    .map((b) => ({ ...b, link: linkBiblioteca(b.termo, b.tipo, hoje) }));
}

// ── anúncios guardados pela equipe ───────────────────────────────────────────

export interface AnuncioGuardado {
  id: string;
  anunciante: string;
  link: string;
  desde: string;
  nota: string;
  /** Nome do arquivo em ideias/anuncios/. */
  print: string;
  em: string;
}

/** Nome de print que o servidor aceita ler e gravar (sem pasta, só imagem). */
export const PRINT = /^[^\\/:*?"<>|]{1,120}\.(png|jpe?g|webp|gif)$/i;

export function normalizarAnuncios(d: any): AnuncioGuardado[] {
  const vistos = new Set<string>();
  return objs(d?.itens)
    .map((a) => ({
      id: txt(a.id, 30), anunciante: txt(a.anunciante, 120), link: link(a.link), desde: data(a.desde), nota: txt(a.nota, 600),
      print: PRINT.test(txt(a.print, 130)) && !txt(a.print).startsWith('.') ? txt(a.print, 130) : '', em: txt(a.em, 40),
    }))
    .filter((a) => /^[a-z0-9-]{1,30}$/i.test(a.id) && !vistos.has(a.id) && !!vistos.add(a.id))
    .slice(-MAX_ANUNCIOS);
}

/** Um anúncio novo; devolve o motivo quando não dá para guardar. */
export function anuncioNovo(p: { anunciante?: string; link?: string; desde?: string; nota?: string }, id: string, agora: Date = new Date()): AnuncioGuardado | string {
  const anunciante = txt(p.anunciante, 120).replace(/\s+/g, ' ');
  if (!anunciante) return 'Diga de quem é o anúncio.';
  if (txt(p.link) && !link(p.link)) return 'O link do anúncio precisa começar com https://.';
  if (txt(p.desde) && !data(p.desde)) return 'A data de início não é válida.';
  if (data(p.desde) > hojeBrasil(agora)) return 'A data de início não pode ser no futuro.';
  return { id, anunciante, link: link(p.link), desde: data(p.desde), nota: txt(p.nota, 600), print: '', em: agora.toISOString() };
}

// ── quero / não quero ────────────────────────────────────────────────────────

export interface EscolhaIdeia {
  rodada: string;
  id: string;
  titulo: string;
  valor: 'quero' | 'nao';
  nota: string;
  em: string;
}

export function normalizarEscolhas(d: any): EscolhaIdeia[] {
  return objs(d?.itens)
    .filter((e) => (e.valor === 'quero' || e.valor === 'nao') && txt(e.titulo))
    .map((e) => ({ rodada: txt(e.rodada, 40), id: txt(e.id, 4), titulo: txt(e.titulo, 200), valor: e.valor, nota: txt(e.nota, 400), em: txt(e.em, 40) }));
}

/** Aplica a escolha (null apaga) e devolve a lista nova. O título fica junto: o próximo radar não repete o que a equipe não quis. */
export function aplicarEscolha(lista: EscolhaIdeia[], rodada: string, ideia: Pick<Ideia, 'id' | 'titulo'>, valor: 'quero' | 'nao' | null, nota = '', agora: Date = new Date()): EscolhaIdeia[] {
  const resto = lista.filter((e) => !(e.rodada === rodada && e.id === ideia.id));
  if (!valor) return resto;
  return [...resto, { rodada, id: ideia.id, titulo: ideia.titulo, valor, nota: txt(nota, 400), em: agora.toISOString() }].slice(-600);
}

/** As ideias que já viraram pedido de semana: { id, semana, produto } da rodada da vez. */
export function criadasDaRodada(d: any, rodada: string) {
  return objs(d?.itens)
    .filter((c) => rodada && txt(c.rodada, 40) === rodada && data(c.semana))
    .map((c) => ({ id: txt(c.id, 4), semana: data(c.semana), produto: txt(c.produto, 80) }));
}
