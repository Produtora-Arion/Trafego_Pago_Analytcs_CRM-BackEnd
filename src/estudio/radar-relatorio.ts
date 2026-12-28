/**
 * O Radar de conteúdo como relatório da pesquisa (pedido do usuário em 27/12/2026): o Radar fica só com a
 * equipe e mostra de onde veio cada informação, o que foi pesquisado e por quê, e a ideia para a quinzena.
 * O plano (séries, mix, calendário) vai para o Instagram e o TikTok.
 *
 * - relatorio: a ideia da quinzena, o que foi usado dos dados da empresa e cada passo da pesquisa
 *   (onde, o que buscou, por quê, o que achou);
 * - analises: o que o radar viu no site e nas páginas e no Google Meu Negócio (o que falta, o que mudar,
 *   o que seria bom ter), mostrado nas telas Sites e páginas e Google Meu Negócio;
 * - retorno: o que a equipe disse da pesquisa (perfil que quer ou não quer como referência, achado certo ou
 *   errado), guardado em postagens/social.json › radarRetorno e lido pelo próximo radar.
 *
 * Sem import de valor de estudio-util (ele importa daqui): só funções puras.
 */

const txt = (v: unknown, n = 2000) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim()).slice(0, n);
const objs = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const lista = (v: unknown, n: number, tam: number) =>
  (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map((x) => txt(x, tam)).filter(Boolean).slice(0, n);
const link = (u: unknown) => (/^https?:\/\//i.test(txt(u)) ? txt(u, 600) : '');

export interface PassoPesquisa {
  /** Onde pesquisou: Google, Instagram do cliente, perfis do nicho, comentários, notícias, Facebook… */
  onde: string;
  /** O que buscou (o termo, o perfil, a pergunta). */
  busca: string;
  /** Por que buscou isso (ligado aos dados da empresa, ao produto, ao perfil). */
  porque: string;
  /** O que achou, com o número. */
  achou: string;
  link: string;
}

export interface RelatorioRadar {
  /** A ideia para estes 15 dias, em 2 a 4 frases. */
  ideia: string;
  /** O que foi usado dos dados da empresa, do produto e do perfil (cada item uma frase). */
  base: string[];
  passos: PassoPesquisa[];
}

export type TipoItemAnalise = 'falta' | 'mudar' | 'ideia' | 'ok';

export interface ItemAnalise {
  tipo: TipoItemAnalise;
  texto: string;
  porque: string;
  /** A página ou o lugar (ex.: a URL da landing page). */
  onde: string;
}

export interface AnaliseCanal {
  resumo: string;
  itens: ItemAnalise[];
}

export interface AnalisesRadar {
  site: AnaliseCanal | null;
  gmn: AnaliseCanal | null;
}

const TIPOS: TipoItemAnalise[] = ['falta', 'mudar', 'ideia', 'ok'];

export function normalizarRelatorio(v: any): RelatorioRadar | null {
  if (!v || typeof v !== 'object') return null;
  const passos = objs(v.passos)
    .map((x) => ({ onde: txt(x.onde, 80), busca: txt(x.busca, 300), porque: txt(x.porque, 600), achou: txt(x.achou, 900), link: link(x.link) }))
    .filter((x) => x.onde || x.achou)
    .slice(0, 20);
  const r = { ideia: txt(v.ideia, 1500), base: lista(v.base, 10, 400), passos };
  return r.ideia || r.base.length || r.passos.length ? r : null;
}

function normalizarCanal(v: any): AnaliseCanal | null {
  if (!v || typeof v !== 'object') return null;
  const itens = objs(v.itens)
    .map((x) => {
      const tipo = txt(x.tipo).toLowerCase() as TipoItemAnalise;
      return { tipo: TIPOS.includes(tipo) ? tipo : 'ideia', texto: txt(x.texto, 500), porque: txt(x.porque, 500), onde: txt(x.onde, 300) };
    })
    .filter((x) => x.texto)
    .slice(0, 12);
  const r = { resumo: txt(v.resumo, 1200), itens };
  return r.resumo || r.itens.length ? r : null;
}

export function normalizarAnalises(v: any): AnalisesRadar | null {
  if (!v || typeof v !== 'object') return null;
  const r = { site: normalizarCanal(v.site), gmn: normalizarCanal(v.gmn ?? v.googleMeuNegocio) };
  return r.site || r.gmn ? r : null;
}

// ── retorno da equipe sobre a pesquisa ───────────────────────────────────────

export type ValorAchado = 'certo' | 'errado';

export interface AchadoAvaliado {
  /** O texto do achado como estava no radar (é a chave). */
  texto: string;
  onde: string;
  valor: ValorAchado;
  nota: string;
  em: string;
}

export interface RetornoRadar {
  /** Perfis que a equipe quer como referência (ficam mesmo sendo menores que o mínimo). */
  perfisQueridos: string[];
  /** Perfis que a equipe não quer (saem da lista e o servidor não sugere de novo). */
  perfisRecusados: string[];
  achados: AchadoAvaliado[];
}

const MAX_PERFIS = 40;
const MAX_ACHADOS = 60;

/** "@Fulano" / "instagram.com/fulano/" → "fulano" (minúsculas, sem @). */
export function arrobaLimpa(v: unknown): string {
  const s = txt(v, 200).toLowerCase();
  const m = /(?:instagram\.com|tiktok\.com\/@?)\/?([a-z0-9._]{1,30})/.exec(s);
  const u = (m ? m[1] : s).replace(/^@+/, '').replace(/[/?#].*$/, '');
  return /^[a-z0-9._]{1,30}$/.test(u) ? u : '';
}

/** O retorno guardado em social.json (as listas de perfis ficam no próprio social.json). */
export function retornoDe(social: any): RetornoRadar {
  const arrobas = (l: unknown) => [...new Set((Array.isArray(l) ? l : []).map(arrobaLimpa).filter(Boolean))].slice(-MAX_PERFIS);
  const rr = social?.radarRetorno && typeof social.radarRetorno === 'object' ? social.radarRetorno : {};
  return {
    perfisQueridos: arrobas(social?.perfisQueridos),
    perfisRecusados: arrobas(social?.perfisRecusados),
    achados: objs(rr.achados)
      .map((a) => ({
        texto: txt(a.texto, 400),
        onde: txt(a.onde, 80),
        valor: (a.valor === 'errado' ? 'errado' : 'certo') as ValorAchado,
        nota: txt(a.nota, 400),
        em: txt(a.em, 40),
      }))
      .filter((a) => a.texto)
      .slice(-MAX_ACHADOS),
  };
}

export type PedidoRetorno =
  | { tipo: 'perfil'; arroba: string; valor: 'quero' | 'nao' | null }
  | { tipo: 'achado'; texto: string; onde?: string; valor: ValorAchado | null; nota?: string };

/**
 * O social.json com o retorno aplicado.
 * Perfil "quero": entra em concorrentes e perfisQueridos (e sai dos recusados). "nao": sai de concorrentes e
 * dos queridos e entra em perfisRecusados. null: sai das duas listas (continua em concorrentes se já estava).
 * Achado: guarda certo/errado com a nota (null apaga).
 */
export function aplicarRetorno(social: any, pedido: PedidoRetorno, em: string): any {
  const s = { ...(social && typeof social === 'object' ? social : {}) };
  const atual = retornoDe(s);
  if (pedido.tipo === 'perfil') {
    const u = arrobaLimpa(pedido.arroba);
    if (!u) throw new Error('Perfil inválido: use o @ do Instagram (ex.: @perfil).');
    const conc = (Array.isArray(s.concorrentes) ? s.concorrentes : []).filter((x: unknown) => arrobaLimpa(x) !== u);
    const queridos = atual.perfisQueridos.filter((x) => x !== u);
    const recusados = atual.perfisRecusados.filter((x) => x !== u);
    if (pedido.valor === 'quero') {
      s.concorrentes = [...conc, `@${u}`].slice(-12);
      s.perfisQueridos = [...queridos, u].slice(-MAX_PERFIS);
      s.perfisRecusados = recusados;
    } else if (pedido.valor === 'nao') {
      s.concorrentes = conc;
      s.perfisQueridos = queridos;
      s.perfisRecusados = [...recusados, u].slice(-MAX_PERFIS);
    } else {
      s.perfisQueridos = queridos;
      s.perfisRecusados = recusados;
    }
    return s;
  }
  const texto = txt(pedido.texto, 400);
  if (!texto) throw new Error('Achado vazio.');
  const achados = atual.achados.filter((a) => a.texto !== texto);
  if (pedido.valor) {
    achados.push({ texto, onde: txt(pedido.onde, 80), valor: pedido.valor, nota: txt(pedido.nota, 400), em });
  }
  s.radarRetorno = { ...(s.radarRetorno && typeof s.radarRetorno === 'object' ? s.radarRetorno : {}), achados: achados.slice(-MAX_ACHADOS) };
  return s;
}

/** O retorno em texto para o Claude (no próximo radar, pela API). Vazio quando não há nada. */
export function textoRetorno(r: RetornoRadar): string {
  const partes: string[] = [];
  if (r.perfisQueridos.length) partes.push(`Perfis que a equipe quer como referência (analise sempre): ${r.perfisQueridos.map((u) => `@${u}`).join(', ')}`);
  if (r.perfisRecusados.length) partes.push(`Perfis que a equipe NÃO quer (nunca use nem sugira): ${r.perfisRecusados.map((u) => `@${u}`).join(', ')}`);
  const errados = r.achados.filter((a) => a.valor === 'errado');
  const certos = r.achados.filter((a) => a.valor === 'certo');
  if (errados.length) partes.push(`Achados que a equipe marcou como ERRADOS (não repita; corrija o caminho):\n${errados.slice(-12).map((a) => `- ${a.texto}${a.nota ? ` (equipe: ${a.nota})` : ''}`).join('\n')}`);
  if (certos.length) partes.push(`Achados que a equipe confirmou (pode seguir por aí):\n${certos.slice(-8).map((a) => `- ${a.texto}${a.nota ? ` (equipe: ${a.nota})` : ''}`).join('\n')}`);
  return partes.length ? `## O que a equipe disse da pesquisa anterior\n${partes.join('\n')}` : '';
}
