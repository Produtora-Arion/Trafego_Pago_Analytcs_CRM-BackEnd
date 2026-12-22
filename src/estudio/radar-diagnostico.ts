/**
 * Diagnóstico da quinzena, calculado no código (sem IA, sem custo): nota de cada post comparada com a
 * própria conta, os 3 melhores e os 3 piores com o motivo, ganchos que funcionam, formato, dia e horário,
 * buscas do Google com volume e tendência, perguntas dos comentários, o que funciona nos perfis do nicho e o
 * que as campanhas ensinaram. O Claude recebe isto pronto (e curto) e só decide o plano.
 */

export interface Busca {
  termo: string;
  volume: number | null;
  /** Buscas por mês, do mais antigo ao mais novo (até 12). */
  meses: number[];
}

export interface EntradaDiagnostico {
  hoje: string;
  quinzena: { inicio: string; fim: string };
  dados: any | null;
  comentarios: any | null;
  concorrentes: any | null;
  buscas: Busca[] | null;
  aprendizados: string;
  destaquesCampanhas: any[];
  pautasAnteriores: string[];
}

type Metrica = 'compartilhar' | 'seguir' | 'intencao' | 'salvar' | 'retencao' | 'comentar';

/** Peso de cada sinal na nota do post (soma 100). Os que faltam num post não contam (o peso se divide entre os outros). */
const PESOS: Record<Metrica, number> = { compartilhar: 25, seguir: 20, intencao: 20, salvar: 15, retencao: 10, comentar: 10 };
const ROTULO: Record<Metrica, string> = {
  compartilhar: 'envios',
  seguir: 'seguidores novos',
  intencao: 'visitas ao perfil',
  salvar: 'salvamentos',
  retencao: 'tempo assistido',
  comentar: 'comentários',
};
const MIN_POSTS_METRICA = 3;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const corta = (t: unknown, n: number) => {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const pct = (v: number, casas = 1) => `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: casas })}%`;
const fmt = (v: number, casas = 0) => v.toLocaleString('pt-BR', { maximumFractionDigits: casas });
const media = (l: number[]) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : 0);

/** Primeira frase da legenda (o gancho escrito), sem hashtag nem @. */
export function ganchoDaLegenda(legenda: unknown): string {
  const primeira = String(legenda ?? '')
    .split(/\n|(?<=[.!?])\s/)
    .map((s) => s.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/@[\w.]+/g, '').trim())
    .find((s) => s.length >= 3);
  return corta(primeira ?? '', 120);
}

/** Valor de cada sinal num post (taxa sobre o alcance). null = a Meta não informa ou não dá para comparar. */
function sinais(p: any): Record<Metrica, number | null> {
  const alcance = num(p.alcance);
  const por = (v: unknown) => {
    const n = num(v);
    return alcance && alcance > 0 && n != null ? n / alcance : null;
  };
  return {
    compartilhar: por(p.compartilhamentos),
    seguir: por(p.seguiram),
    intencao: por(p.visitas),
    salvar: por(p.salvos),
    retencao: num(p.assistidoSeg),
    comentar: por(p.comentarios),
  };
}

/** Percentil de v na lista (0 a 100; empates contam metade). */
export function percentil(v: number, lista: number[]): number {
  if (!lista.length) return 50;
  let menores = 0;
  let iguais = 0;
  for (const x of lista) {
    if (x < v) menores++;
    else if (x === v) iguais++;
  }
  return Math.round(((menores + iguais / 2) / lista.length) * 100);
}

function textoSinal(m: Metrica, v: number, p: number): string {
  const valor =
    m === 'retencao' ? `${fmt(v, 1)} s assistidos em média`
      : m === 'seguir' ? `${fmt(v * 1000, 1)} seguidores a cada mil alcançados`
        : m === 'intencao' ? `${fmt(v * 1000, 1)} visitas ao perfil a cada mil alcançados`
          : `${pct(v, 2)} de ${ROTULO[m]} sobre o alcance`;
  return `${valor} (${p >= 50 ? `melhor que ${p}%` : `pior que ${100 - p}%`} dos posts)`;
}

const FAIXAS: [number, number, string][] = [
  [5, 12, 'manhã (5h–12h)'],
  [12, 18, 'tarde (12h–18h)'],
  [18, 24, 'noite (18h–24h)'],
  [0, 5, 'madrugada (0h–5h)'],
];
const faixaDe = (hora: unknown) => {
  const h = Number(String(hora ?? '').split(':')[0]);
  if (!Number.isFinite(h)) return '';
  return FAIXAS.find(([a, b]) => h >= a && h < b)?.[2] ?? '';
};

const PERGUNTA = /\?|^(como|quanto|quantos|quantas|qual|quais|onde|quando|porque|por que|pode|posso|tem|tenho|existe|serve|vale|funciona|da pra|dá pra|e se|alguém|alguem|preciso|devo|consigo|quem)\b/i;

export function montarDiagnostico(e: EntradaDiagnostico) {
  const posts: any[] = Array.isArray(e.dados?.posts) ? e.dados.posts.filter((p: any) => p && p.id) : [];

  // 1) Nota de cada post, comparada com a própria conta.
  const valores = posts.map(sinais);
  const listas = {} as Record<Metrica, number[]>;
  for (const m of Object.keys(PESOS) as Metrica[]) {
    const l = valores.map((v) => v[m]).filter((x): x is number => x != null);
    listas[m] = l.length >= MIN_POSTS_METRICA ? l : [];
  }
  const notas = posts.map((p, i) => {
    const v = valores[i];
    let soma = 0;
    let pesos = 0;
    const percentis: Partial<Record<Metrica, number>> = {};
    for (const m of Object.keys(PESOS) as Metrica[]) {
      const x = v[m];
      if (x == null || !listas[m].length) continue;
      const pc = percentil(x, listas[m]);
      percentis[m] = pc;
      soma += pc * PESOS[m];
      pesos += PESOS[m];
    }
    return { p, v, percentis, nota: pesos ? Math.round(soma / pesos) : null };
  });
  const comNota = notas.filter((n) => n.nota != null).sort((a, b) => (b.nota as number) - (a.nota as number));
  const resumoPost = (n: (typeof notas)[number], melhor: boolean) => {
    const ordem = (Object.entries(n.percentis) as [Metrica, number][])
      .sort((a, b) => (melhor ? b[1] - a[1] : a[1] - b[1]))
      .filter(([, pc]) => (melhor ? pc >= 60 : pc <= 40))
      .slice(0, 2);
    return {
      id: String(n.p.id),
      tipo: String(n.p.tipo ?? ''),
      data: String(n.p.data ?? ''),
      dia: String(n.p.dia ?? ''),
      hora: String(n.p.hora ?? ''),
      link: /^https:\/\/(www\.)?instagram\.com\//i.test(String(n.p.link ?? '')) ? String(n.p.link) : '',
      gancho: ganchoDaLegenda(n.p.legenda),
      nota: n.nota as number,
      alcance: num(n.p.alcance),
      seguiram: num(n.p.seguiram),
      motivo: ordem.length
        ? ordem.map(([m, pc]) => textoSinal(m, n.v[m] as number, pc)).join('; ')
        : melhor ? 'acima da média em tudo, sem um sinal que se destaque' : 'abaixo da média em tudo, sem um sinal que se destaque',
    };
  };
  const top = comNota.slice(0, 3).map((n) => resumoPost(n, true));
  const piores = comNota.length >= 6 ? comNota.slice(-3).reverse().map((n) => resumoPost(n, false)) : [];

  // 2) Formato, dia e horário (média das notas; só grupos com 2 posts ou mais).
  const agrupar = (chave: (p: any) => string) => {
    const g = new Map<string, { notas: number[]; alcance: number[] }>();
    for (const n of comNota) {
      const k = chave(n.p);
      if (!k) continue;
      const item = g.get(k) ?? { notas: [], alcance: [] };
      item.notas.push(n.nota as number);
      const a = num(n.p.alcance);
      if (a != null) item.alcance.push(a);
      g.set(k, item);
    }
    return [...g.entries()]
      .filter(([, x]) => x.notas.length >= 2)
      .map(([k, x]) => ({ grupo: k, posts: x.notas.length, nota: Math.round(media(x.notas)), alcanceMedio: Math.round(media(x.alcance)) }))
      .sort((a, b) => b.nota - a.nota);
  };
  const porFormato = agrupar((p) => String(p.tipo ?? ''));
  const porDia = agrupar((p) => String(p.dia ?? ''));
  const porHorario = agrupar((p) => faixaDe(p.hora));

  // 3) Ganchos que funcionam (os 5 posts de nota mais alta com legenda).
  const ganchos = comNota
    .map((n) => ({ gancho: ganchoDaLegenda(n.p.legenda), tipo: String(n.p.tipo ?? ''), nota: n.nota as number }))
    .filter((g) => g.gancho.length >= 8)
    .slice(0, 5);

  // 4) Perguntas dos comentários (as perguntas primeiro, sem @ nem nome).
  const comentarios: { texto: string; curtidas: number; pergunta: boolean; post: string }[] = [];
  for (const post of Array.isArray(e.comentarios?.posts) ? e.comentarios.posts : []) {
    for (const c of Array.isArray(post?.comentarios) ? post.comentarios : []) {
      const texto = corta(String(c?.texto ?? '').replace(/@[\w.]+/g, '').trim(), 160);
      if (texto.replace(/[^\p{L}\p{N}]/gu, '').length < 8) continue; // emoji, "amei", marcação de amigo
      comentarios.push({ texto, curtidas: num(c?.curtidas) ?? 0, pergunta: PERGUNTA.test(texto), post: String(post?.id ?? '') });
    }
  }
  comentarios.sort((a, b) => Number(b.pergunta) - Number(a.pergunta) || b.curtidas - a.curtidas);
  const vistos = new Set<string>();
  const perguntas = comentarios
    .filter((c) => {
      const k = c.texto.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 60);
      if (vistos.has(k)) return false;
      vistos.add(k);
      return true;
    })
    .slice(0, 100);

  // 5) Perfis de referência do nicho: os grandes que servem de modelo e o que funciona neles.
  const perfisOk = (Array.isArray(e.concorrentes?.perfis) ? e.concorrentes.perfis : []).filter((p: any) => p && !p.erro);
  const nicho = perfisOk
    .map((p: any) => {
      const formatos = Object.entries(p.formatos ?? {})
        .map(([f, x]: [string, any]) => ({ formato: f, posts: num(x?.n) ?? 0, interacoesMedia: num(x?.interacoesMedia) ?? 0 }))
        .filter((x) => x.posts > 0)
        .sort((a, b) => b.interacoesMedia - a.interacoesMedia);
      return {
        arroba: String(p.arroba ?? ''),
        seguidores: num(p.seguidores),
        crescimentoPct: num(p.crescimento?.pct),
        crescimentoDias: num(p.crescimento?.dias),
        porSemana: num(p.porSemana),
        engajamento: num(p.engajamento),
        melhorFormato: formatos[0]?.formato ?? '',
        top: (Array.isArray(p.top) ? p.top : []).slice(0, 3).map((t: any) => ({
          gancho: corta(t?.gancho, 120),
          tipo: String(t?.tipo ?? ''),
          vezesMedia: num(t?.vezesMedia),
          interacoes: num(t?.interacoes),
          link: /^https:\/\/(www\.)?instagram\.com\//i.test(String(t?.link ?? '')) ? String(t.link) : '',
        })),
      };
    })
    // Os modelos primeiro: os maiores, com engajamento de verdade (antes: quem mais crescia em %, o que punha perfil pequeno no topo).
    .sort(
      (a: any, b: any) =>
        (b.seguidores ?? 0) * Math.max(b.engajamento ?? 0, 0.1) - (a.seguidores ?? 0) * Math.max(a.engajamento ?? 0, 0.1),
    )
    .slice(0, 8);

  // 6) Buscas do Google: volume e tendência (últimos 3 meses × os 3 anteriores).
  const termos = (e.buscas ?? [])
    .filter((b) => b && b.termo)
    .map((b) => {
      const m = (b.meses ?? []).filter((x) => Number.isFinite(x));
      let variacao: number | null = null;
      if (m.length >= 6) {
        const antes = media(m.slice(-6, -3));
        const agora = media(m.slice(-3));
        variacao = antes > 0 ? Math.round(((agora - antes) / antes) * 100) : null;
      }
      const tendencia = variacao == null ? 'sem histórico' : variacao >= 20 ? 'subindo' : variacao <= -20 ? 'caindo' : 'estável';
      return { termo: corta(b.termo, 80), volume: b.volume ?? null, variacao, tendencia };
    });
  const porVolume = [...termos].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0));
  const subindo = termos
    .filter((t) => t.tendencia === 'subindo' && (t.volume ?? 0) >= 100)
    .sort((a, b) => (b.variacao ?? 0) - (a.variacao ?? 0))
    .slice(0, 5);

  // 7) Conta: o tamanho e o ritmo.
  const conta = e.dados?.conta ?? null;
  const c28 = e.dados?.conta28d ?? null;

  return {
    versao: 1,
    calculadoEm: new Date().toISOString(),
    hoje: e.hoje,
    quinzena: e.quinzena,
    conta: conta
      ? {
          usuario: String(conta.usuario ?? ''),
          seguidores: num(conta.seguidores),
          alcance28d: num(c28?.alcance),
          visitas28d: num(c28?.visitasPerfil),
          cliquesLink28d: num(c28?.cliquesLink),
          seguidoresNovos28d: num(c28?.seguidoresNovos),
          frequencia: e.dados?.resumo?.frequencia ?? null,
        }
      : null,
    posts: {
      analisados: comNota.length,
      coletado: String(e.dados?.coletado ?? ''),
      pesos: PESOS,
      top,
      piores,
      porFormato,
      porDia,
      porHorario,
      ganchos,
    },
    perguntas: { total: comentarios.length, lista: perguntas },
    nicho,
    buscas: { termos: porVolume.slice(0, 20), subindo },
    campanhas: {
      aprendizados: corta(e.aprendizados, 2500),
      destaques: (Array.isArray(e.destaquesCampanhas) ? e.destaquesCampanhas : [])
        .filter((d) => d && typeof d === 'object')
        .slice(0, 10)
        .map((d: any) => ({ tipo: corta(d.tipo, 40), titulo: corta(d.titulo, 120), texto: corta(d.texto, 300) })),
    },
    pautasAnteriores: e.pautasAnteriores.map((t) => corta(t, 100)).filter(Boolean).slice(0, 40),
  };
}

export type Diagnostico = ReturnType<typeof montarDiagnostico>;
