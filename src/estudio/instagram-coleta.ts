/**
 * Coleta do Instagram do cliente pela API da Meta (só leitura), para o servidor rodar sozinho
 * toda semana. É a mesma coleta do Estúdio (`Criativos/scripts/social.mjs`), com o mesmo formato
 * de saída, para o site ler um ou outro sem diferença:
 * - dados: o perfil e os posts (alcance, salvos, envios, seguidores e visitas que cada post trouxe);
 * - comentarios: só o texto dos comentários dos últimos 20 posts (sem nome nem @ de quem comentou);
 * - concorrentes: os perfis do nicho pela Business Discovery (só perfis comerciais ou de criador).
 * Precisa das permissões instagram_basic e instagram_manage_insights no token da Meta do cliente.
 * Nunca registra o token. Grava só números do perfil e dos posts dele (nada de dado pessoal de seguidor).
 */

const GRAPH = 'https://graph.facebook.com/v22.0';
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const NOME_TIPO: Record<string, string> = { reels: 'Reels', carrossel: 'Carrossel', imagem: 'Imagem', video: 'Vídeo' };
const METRICAS_POST = ['reach', 'saved', 'shares', 'total_interactions', 'views', 'follows', 'profile_visits'];
const LIMITE_IMAGEM = 3 * 1024 * 1024;

export type CodigoErroColeta = 'sem-meta' | 'sem-permissao' | 'sem-instagram' | 'erro';

export class ErroColeta extends Error {
  constructor(message: string, readonly codigo: CodigoErroColeta = 'erro') {
    super(message);
  }
}

const arred = (n: unknown, c = 1) => Math.round((Number(n) || 0) * 10 ** c) / 10 ** c;
const media = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
const num = (n: unknown) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const mediana = (l: number[]) => {
  const s = [...l].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const primeiraLinha = (t: unknown) =>
  (String(t ?? '').split(/\n+/).map((x) => x.trim()).find(Boolean) ?? '').slice(0, 160);
const semMencoes = (t: unknown) => String(t ?? '').replace(/@[\w.]+/g, '@…').replace(/\s+/g, ' ').trim();

/** "@Fulano", "instagram.com/fulano/" ou "fulano" → "fulano". */
export const limparArroba = (v: unknown) =>
  String(v ?? '')
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/^@+/, '')
    .toLowerCase();

export const tipoDe = (m: any) =>
  m.media_product_type === 'REELS' ? 'reels' : m.media_type === 'CAROUSEL_ALBUM' ? 'carrossel' : m.media_type === 'VIDEO' ? 'video' : 'imagem';

export function horaBrasil(iso: string) {
  const d = new Date(iso);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const dias: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { data: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour) % 24, dia: dias[p.weekday] ?? 0 };
}

const faixa = (h: number) => (h < 6 ? 'madrugada' : h < 12 ? 'manhã' : h < 18 ? 'tarde' : 'noite');

// ── API ────────────────────────────────────────────────────────────────────

async function graph(token: string, caminho: string, params: Record<string, string | number> = {}): Promise<any> {
  const url = new URL(caminho.startsWith('http') ? caminho : GRAPH + caminho);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  if (!url.searchParams.has('access_token')) url.searchParams.set('access_token', token);
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const j: any = await r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }));
  if (j?.error) throw new Error(j.error.error_user_msg || j.error.message || 'Erro da API da Meta');
  return j;
}

/** Roda fn em cada item, poucos de cada vez (a API limita chamadas em paralelo). */
async function emLotes<T, R>(lista: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(lista.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, lista.length) }, async () => {
      while (i < lista.length) {
        const k = i++;
        out[k] = await fn(lista[k], k);
      }
    }),
  );
  return out;
}

/** Baixa uma imagem (miniatura de post). null se falhar ou passar de 3 MB. */
export async function baixarImagem(url: string): Promise<{ dados: Buffer; tipo: string } | null> {
  if (!/^https:\/\//i.test(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const tipo = (r.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim();
    if (!/^image\/(jpeg|png|webp)$/i.test(tipo)) return null;
    const dados = Buffer.from(await r.arrayBuffer());
    return dados.length && dados.length <= LIMITE_IMAGEM ? { dados, tipo } : null;
  } catch {
    return null;
  }
}

// ── perfis do nicho (Business Discovery) ──────────────────────────────────

function motivoPerfil(msg: string) {
  if (/invalid user id|cannot be found|does not exist|nonexisting|não foi possível encontrar|nao foi possivel encontrar/i.test(msg)) {
    return 'não achei: o @ está certo? A API só lê perfis comerciais ou de criador (perfil pessoal não aparece).';
  }
  if (/permission|not authorized|access/i.test(msg)) return 'a conexão da Meta não tem permissão para ler outros perfis.';
  return msg;
}

async function lerPerfilDoNicho(token: string, igId: string, u: string) {
  const campos = 'username,name,biography,website,followers_count,follows_count,media_count';
  const tentar = (midia: string) =>
    graph(token, `/${igId}`, { fields: `business_discovery.username(${u}){${campos},media.limit(30){${midia}}}` });
  try {
    return (await tentar('caption,comments_count,like_count,media_type,media_product_type,permalink,timestamp')).business_discovery;
  } catch (e) {
    const msg = (e as Error).message;
    if (/invalid user id|cannot be found|does not exist|permission|não foi possível encontrar|permiss/i.test(msg)) throw e;
    return (await tentar('caption,comments_count,like_count,media_type,permalink,timestamp')).business_discovery;
  }
}

export type HistoricoNicho = Record<string, { data: string; seguidores: number; posts: number }[]>;

/**
 * Lê os perfis do nicho. O crescimento é contra a leitura mais recente com pelo menos 6 dias
 * (senão, a mais antiga de outro dia). Devolve os perfis e o histórico atualizado.
 */
export async function lerConcorrentes(token: string, igId: string, lista: string[], historico: HistoricoNicho, hoje: string) {
  const hist: HistoricoNicho = { ...historico };
  const de28 = new Date(`${hoje}T12:00:00`);
  de28.setDate(de28.getDate() - 27);
  const limite28 = de28.toISOString().slice(0, 10);
  const perfis: any[] = [];
  for (const u of [...new Set(lista.map(limparArroba).filter(Boolean))].slice(0, 15)) {
    try {
      const b = await lerPerfilDoNicho(token, igId, u);
      const seguidores = b.followers_count ?? 0;
      const posts = (b.media?.data ?? []).map((m: any) => {
        const curtidas = m.like_count ?? 0;
        const comentarios = m.comments_count ?? 0;
        return {
          tipo: m.media_product_type ? tipoDe(m) : m.media_type === 'VIDEO' ? 'reels' : tipoDe(m),
          data: horaBrasil(m.timestamp).data,
          gancho: primeiraLinha(m.caption),
          curtidas,
          comentarios,
          interacoes: curtidas + comentarios,
          link: m.permalink,
        };
      });
      const med = mediana(posts.map((p: any) => p.interacoes)) || 1;
      const recentes = posts.filter((p: any) => p.data >= limite28);
      const formatos = Object.fromEntries(
        ['reels', 'carrossel', 'imagem'].map((t) => {
          const l = posts.filter((p: any) => p.tipo === t);
          return [t, { n: l.length, interacoesMedia: Math.round(media(l.map((p: any) => p.interacoes))) }];
        }),
      );
      const anteriores = (hist[u] ?? []).filter((x) => x.data < hoje);
      const base =
        [...anteriores].reverse().find((x) => (Date.parse(hoje) - Date.parse(x.data)) / 864e5 >= 6) ?? anteriores[0];
      const dias = base ? Math.round((Date.parse(hoje) - Date.parse(base.data)) / 864e5) : 0;
      hist[u] = [...(hist[u] ?? []).filter((x) => x.data !== hoje), { data: hoje, seguidores, posts: b.media_count ?? 0 }].slice(-60);
      perfis.push({
        arroba: '@' + b.username,
        nome: b.name ?? '',
        bio: String(b.biography ?? '').replace(/\s+/g, ' ').trim(),
        site: b.website ?? '',
        seguidores,
        seguindo: b.follows_count ?? 0,
        totalPosts: b.media_count ?? 0,
        link: `https://instagram.com/${b.username}`,
        porSemana: arred(recentes.length / 4),
        ultimoPost: posts[0]?.data ?? null,
        engajamento: seguidores ? arred((media(posts.map((p: any) => p.interacoes)) / seguidores) * 100, 2) : null,
        formatos,
        crescimento: base
          ? {
              de: base.data,
              dias,
              seguidores: seguidores - base.seguidores,
              pct: base.seguidores ? arred(((seguidores - base.seguidores) / base.seguidores) * 100, 2) : null,
            }
          : null,
        top: [...posts]
          .sort((a: any, z: any) => z.interacoes - a.interacoes)
          .slice(0, 5)
          .map((p: any) => ({ ...p, vezesMedia: arred(p.interacoes / med) })),
      });
    } catch (e) {
      perfis.push({ arroba: '@' + u, erro: motivoPerfil((e as Error).message) });
    }
  }
  return {
    concorrentes: { coletado: new Date().toISOString(), fonte: 'Instagram (Business Discovery da Meta, só leitura)', perfis },
    historico: hist,
  };
}

// ── análise ────────────────────────────────────────────────────────────────

function agrupar(posts: any[], chave: (p: any) => string) {
  const g = new Map<string, any[]>();
  for (const p of posts) {
    const k = chave(p);
    if (!g.has(k)) g.set(k, []);
    g.get(k)!.push(p);
  }
  return [...g].map(([k, l]) => ({
    chave: k,
    n: l.length,
    alcanceMedio: Math.round(media(l.map((p) => p.alcance))),
    interacoesMedia: arred(media(l.map((p) => p.interacoes))),
    salvosMedio: arred(media(l.map((p) => p.salvos))),
    compartilhamentosMedio: arred(media(l.map((p) => p.compartilhamentos))),
    viewsMedio: Math.round(media(l.map((p) => p.views))),
  }));
}

/** Os destaques em texto (o que funciona, ritmo, melhor dia e horário…), iguais aos do Estúdio. */
export function destaques(d: any) {
  const out: { tipo: string; titulo: string; texto: string }[] = [];
  const add = (tipo: string, titulo: string, texto = '') => out.push({ tipo, titulo, texto });
  const { conta, resumo } = d;
  const comNumeros = d.posts.filter((p: any) => p.alcance);
  if (!comNumeros.length) {
    add('alerta', 'Sem números de alcance nos posts', 'A API não devolveu insights (permissão instagram_manage_insights ou perfil pessoal).');
    return out;
  }
  const corta = (t: string) => `${t.slice(0, 70)}${t.length > 70 ? '…' : ''}`;
  const tipos = resumo.porTipo.filter((t: any) => t.n >= 3).sort((a: any, b: any) => b.alcanceMedio - a.alcanceMedio);
  if (tipos.length >= 2) {
    const [a, b] = tipos;
    add('bom', `${NOME_TIPO[a.chave]} alcança mais: ${num(a.alcanceMedio)} pessoas por post`,
      `Contra ${num(b.alcanceMedio)} em ${NOME_TIPO[b.chave].toLowerCase()} (${a.n} e ${b.n} posts nos últimos ${d.periodo.dias} dias).`);
  }
  const seguiu = [...comNumeros].filter((p: any) => p.seguiram).sort((a: any, b: any) => b.seguiram - a.seguiram)[0];
  if (seguiu) {
    add('bom', `O post que mais trouxe seguidor: "${corta(seguiu.legenda)}"`,
      `${seguiu.seguiram} ${seguiu.seguiram > 1 ? 'pessoas passaram' : 'pessoa passou'} a seguir depois de ver (${NOME_TIPO[seguiu.tipo]}, ${seguiu.data}). O assunto pede continuação.`);
  }
  const salva = [...comNumeros].sort((a: any, b: any) => b.salvos + b.compartilhamentos - (a.salvos + a.compartilhamentos))[0];
  if (salva && salva.salvos + salva.compartilhamentos > 0) {
    add('bom', `Conteúdo que as pessoas guardam e mandam: "${corta(salva.legenda)}"`,
      `${salva.salvos} salvos e ${salva.compartilhamentos} compartilhamentos (${NOME_TIPO[salva.tipo]}, ${salva.data}). Vale repetir o assunto em outro formato.`);
  }
  const f = resumo.frequencia;
  if (f) {
    add(f.porSemana >= 3 ? 'info' : 'alerta', `Ritmo atual: ${num(f.porSemana)} posts por semana`,
      f.porSemana >= 3
        ? 'Constância boa: manter e melhorar o que cada post pede (comentário, Direct, link).'
        : 'Pouco para o algoritmo mostrar o perfil. Um ritmo possível: 2 Reels + 2 carrosséis por semana e stories quase todo dia.');
  }
  const dias = resumo.porDia.filter((x: any) => x.n >= 2).sort((a: any, b: any) => b.alcanceMedio - a.alcanceMedio);
  if (dias.length >= 3) {
    add('info', `Melhor dia: ${dias[0].chave} (${num(dias[0].alcanceMedio)} de alcance médio)`,
      `Pior: ${dias[dias.length - 1].chave} (${num(dias[dias.length - 1].alcanceMedio)}). Poucos posts por dia: confirmar com o tempo.`);
  }
  const fx = resumo.porFaixa.filter((x: any) => x.n >= 2).sort((a: any, b: any) => b.alcanceMedio - a.alcanceMedio);
  if (fx.length >= 2) {
    add('info', `Horário que mais alcança: ${fx[0].chave}`,
      `${num(fx[0].alcanceMedio)} de alcance médio contra ${num(fx[fx.length - 1].alcanceMedio)} de ${fx[fx.length - 1].chave}.`);
  }
  const eng = media(comNumeros.map((p: any) => (p.interacoes / Math.max(p.alcance, 1)) * 100));
  add(eng >= 3 ? 'bom' : 'info', `Engajamento médio: ${num(eng)}% de quem vê interage`,
    'Curtida, comentário, salvo ou compartilhamento sobre o alcance de cada post.');
  if (d.conta28d?.seguidoresNovos != null) {
    add('info', `${num(d.conta28d.seguidoresNovos)} seguidores novos em 28 dias`, `Hoje: ${num(conta.seguidores)} seguidores.`);
  }
  if (d.conta28d?.cliquesLink != null) {
    const n = d.conta28d.cliquesLink;
    const visitas = d.conta28d.visitasPerfil;
    add(n >= 20 ? 'info' : 'alerta', `${num(n)} cliques no link da bio em 28 dias${visitas != null ? ` (de ${num(visitas)} visitas ao perfil)` : ''}`,
      n >= 20
        ? 'O link já leva gente: conferir se a página recebe e converte.'
        : 'Pouca gente vai do perfil para o site ou o WhatsApp: a bio precisa dizer o que acontece no clique, e os posts precisam pedir o próximo passo (comentar, chamar no Direct, link da bio).');
  }
  return out;
}

// ── coleta completa ────────────────────────────────────────────────────────

export interface ResultadoColeta {
  /** Mesmo formato do dados.json do Estúdio. `miniatura` fica com o id do post: quem grava a imagem decide o endereço. */
  dados: any;
  comentarios: any;
  igId: string;
  /** Miniaturas a baixar: os posts que o site mostra (os que mais alcançaram, salvos, trouxeram seguidor e os 20 últimos). */
  miniaturas: { id: string; url: string }[];
}

/** Acha a conta do Instagram ligada ao token: a do @ da ficha; sem @, a única ligada às páginas. */
export async function contaInstagram(token: string, arroba: string) {
  const perms = new Set(
    ((await graph(token, '/me/permissions')).data ?? []).filter((p: any) => p.status === 'granted').map((p: any) => p.permission),
  );
  if (!perms.has('instagram_basic')) {
    throw new ErroColeta(
      'O token da Meta deste cliente não tem as permissões de Instagram. Gere um token novo e troque em Conexões (o passo a passo está lá, em "Ver mais").',
      'sem-permissao',
    );
  }
  const paginas: any[] = [];
  for (let j = await graph(token, '/me/accounts', { fields: 'name,instagram_business_account{id,username}', limit: 100 }); ; ) {
    paginas.push(...(j.data ?? []));
    if (!j.paging?.next) break;
    j = await graph(token, j.paging.next);
  }
  const igs = [
    ...new Map(
      paginas.filter((p) => p.instagram_business_account).map((p) => [p.instagram_business_account.id, p.instagram_business_account]),
    ).values(),
  ] as { id: string; username: string }[];
  const alvo = limparArroba(arroba);
  const ig = alvo ? igs.find((x) => x.username.toLowerCase() === alvo) : igs.length === 1 ? igs[0] : null;
  if (!ig) {
    const ligados = igs.map((x) => '@' + x.username).join(', ') || 'nenhum';
    throw new ErroColeta(
      alvo
        ? `O Instagram @${alvo} não está ligado às páginas desta conexão da Meta (ligados: ${ligados}).`
        : `Falta o @ do Instagram na ficha do cliente no Estúdio (ligados a esta conexão: ${ligados}).`,
      'sem-instagram',
    );
  }
  return { ig, temInsights: perms.has('instagram_manage_insights') };
}

export async function coletarInstagram(opts: { token: string; arroba: string; hoje: string; limite?: number }): Promise<ResultadoColeta> {
  const { token, hoje } = opts;
  const limite = Math.min(Math.max(opts.limite ?? 60, 10), 200);
  const { ig, temInsights } = await contaInstagram(token, opts.arroba);

  const perfil = await graph(token, `/${ig.id}`, { fields: 'username,name,biography,website,followers_count,follows_count,media_count' });
  const crus: any[] = [];
  for (
    let j = await graph(token, `/${ig.id}/media`, {
      fields: 'id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,thumbnail_url,media_url',
      limit: 50,
    });
    ;
  ) {
    crus.push(...(j.data ?? []));
    if (crus.length >= limite || !j.paging?.next) break;
    j = await graph(token, j.paging.next);
  }
  const lista = crus.slice(0, limite);

  // Cada tipo de post (Reels, carrossel, imagem) aceita métricas diferentes: no primeiro de cada tipo,
  // se a lista inteira falhar, testa uma a uma e guarda as que valem para os outros do mesmo tipo.
  const metricasDoTipo = new Map<string, Promise<string[]>>();
  const insightsDoPost = async (m: any): Promise<Record<string, number>> => {
    const tipo = tipoDe(m);
    const ler = (l: string[]) =>
      graph(token, `/${m.id}/insights`, { metric: l.join(',') }).then((j) =>
        Object.fromEntries((j.data ?? []).map((x: any) => [x.name, x.values?.[0]?.value ?? x.total_value?.value ?? 0])),
      );
    if (!metricasDoTipo.has(tipo)) {
      const todas = [...METRICAS_POST, ...(tipo === 'reels' ? ['ig_reels_avg_watch_time'] : [])];
      metricasDoTipo.set(
        tipo,
        (async () => {
          try {
            await ler(todas);
            return todas;
          } catch {
            /* alguma não vale para este tipo: testa uma a uma */
          }
          const boas: string[] = [];
          for (const x of todas) {
            try {
              await ler([x]);
              boas.push(x);
            } catch {
              /* não vale para este tipo */
            }
          }
          if (!boas.length) metricasDoTipo.delete(tipo); // pode ter sido o post (antigo, apagado): o próximo tenta de novo
          return boas;
        })(),
      );
    }
    const l = await metricasDoTipo.get(tipo)!;
    return l.length ? ler(l).catch(() => ({})) : {};
  };
  const insights = temInsights ? await emLotes(lista, 5, (m) => insightsDoPost(m)) : lista.map(() => ({} as Record<string, number>));

  const posts = lista.map((m, i) => {
    const x: Record<string, number> = insights[i] ?? {};
    const quando = horaBrasil(m.timestamp);
    const curtidas = m.like_count ?? 0;
    const comentarios = m.comments_count ?? 0;
    return {
      id: String(m.id),
      tipo: tipoDe(m),
      data: quando.data,
      hora: quando.hora,
      dia: DIAS[quando.dia],
      link: m.permalink,
      legenda: String(m.caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 220),
      curtidas,
      comentarios,
      alcance: x.reach ?? 0,
      salvos: x.saved ?? 0,
      compartilhamentos: x.shares ?? 0,
      views: x.views ?? 0,
      seguiram: x.follows ?? null,
      visitas: x.profile_visits ?? null,
      assistidoSeg: x.ig_reels_avg_watch_time != null ? arred(x.ig_reels_avg_watch_time / 1000) : null,
      interacoes: x.total_interactions ?? curtidas + comentarios + (x.saved ?? 0) + (x.shares ?? 0),
      miniatura: null as string | null,
      _imagem: String(m.thumbnail_url || m.media_url || ''),
    };
  });

  const deData = new Date(`${hoje}T12:00:00`);
  deData.setDate(deData.getDate() - 27);
  const de28 = deData.toISOString().slice(0, 10);
  const recentes = posts.filter((p) => p.data >= de28);
  const semanas = Array.from({ length: 8 }, (_, k) => {
    const fim = new Date(`${hoje}T12:00:00`);
    fim.setDate(fim.getDate() - 7 * k);
    const ini = new Date(fim);
    ini.setDate(ini.getDate() - 6);
    const [a, z] = [ini.toISOString().slice(0, 10), fim.toISOString().slice(0, 10)];
    return { de: a, ate: z, posts: posts.filter((p) => p.data >= a && p.data <= z).length };
  }).reverse();

  const unix = (d: string) => Math.floor(new Date(`${d}T03:00:00Z`).getTime() / 1000);
  const [desde, agora] = [unix(de28), unix(hoje) + 86400];
  const totalDaConta = async (metrica: string) => {
    try {
      const j = await graph(token, `/${ig.id}/insights`, { metric: metrica, period: 'day', metric_type: 'total_value', since: desde, until: agora });
      return j.data?.[0]?.total_value?.value ?? null;
    } catch {
      return null;
    }
  };
  const seguidoresNovos = async () => {
    try {
      const j = await graph(token, `/${ig.id}/insights`, { metric: 'follower_count', period: 'day', since: desde, until: agora });
      const v: number[] = (j.data?.[0]?.values ?? []).map((x: any) => x.value ?? 0);
      return v.length ? v.reduce((a, b) => a + b, 0) : null;
    } catch {
      return null;
    }
  };
  const conta28d = temInsights
    ? {
        alcance: await totalDaConta('reach'),
        visitasPerfil: await totalDaConta('profile_views'),
        cliquesLink: await totalDaConta('website_clicks'),
        contasEngajadas: await totalDaConta('accounts_engaged'),
        seguidoresNovos: await seguidoresNovos(),
      }
    : null;

  const comAlcance = posts.filter((p) => p.alcance || p.interacoes);
  const top = {
    alcance: [...comAlcance].sort((a, b) => b.alcance - a.alcance).slice(0, 6).map((p) => p.id),
    salvos: [...comAlcance].sort((a, b) => b.salvos + b.compartilhamentos - (a.salvos + a.compartilhamentos)).slice(0, 6).map((p) => p.id),
    seguidores: posts.filter((p) => p.seguiram).sort((a, b) => (b.seguiram ?? 0) - (a.seguiram ?? 0)).slice(0, 6).map((p) => p.id),
  };
  const comImagem = new Set([...top.alcance, ...top.salvos, ...top.seguidores, ...posts.slice(0, 20).map((p) => p.id)]);
  const miniaturas = posts.filter((p) => comImagem.has(p.id) && p._imagem).map((p) => ({ id: p.id, url: p._imagem }));

  const ultimo = posts[posts.length - 1];
  const dados: any = {
    coletado: new Date().toISOString(),
    fonte: 'Instagram (API da Meta, só leitura) · coleta automática do servidor',
    periodo: {
      de: ultimo?.data ?? hoje,
      ate: hoje,
      dias: ultimo ? Math.round((Date.parse(hoje) - Date.parse(ultimo.data)) / 864e5) + 1 : 0,
    },
    conta: {
      rede: 'instagram',
      usuario: '@' + perfil.username,
      nome: perfil.name ?? '',
      bio: perfil.biography ?? '',
      site: perfil.website ?? '',
      seguidores: perfil.followers_count ?? 0,
      seguindo: perfil.follows_count ?? 0,
      posts: perfil.media_count ?? 0,
      link: `https://instagram.com/${perfil.username}`,
    },
    conta28d,
    resumo: {
      porTipo: agrupar(comAlcance, (p) => p.tipo),
      porDia: agrupar(comAlcance, (p) => p.dia).sort((a, b) => DIAS.indexOf(a.chave) - DIAS.indexOf(b.chave)),
      porFaixa: agrupar(comAlcance, (p) => faixa(p.hora)),
      frequencia: { porSemana: arred(recentes.length / 4), semanas },
    },
    top,
    posts: posts.map(({ _imagem, ...p }) => p),
  };
  dados.destaques = destaques(dados);

  const comentarios = await lerComentarios(token, dados.posts, String(perfil.username).toLowerCase());
  return { dados, comentarios, igId: ig.id, miniaturas };
}

/** Comentários dos últimos posts: só o texto (sem nome nem @ de quem comentou), sem os do próprio perfil. */
async function lerComentarios(token: string, posts: any[], dono: string, n = 20) {
  const alvo = posts.slice(0, n).filter((p) => p.comentarios > 0);
  let erro: string | null = null;
  const lidos = await emLotes(alvo, 4, async (p) => {
    try {
      const lista: any[] = [];
      for (let j = await graph(token, `/${p.id}/comments`, { fields: 'text,timestamp,like_count,username', limit: 50 }); ; ) {
        lista.push(...(j.data ?? []));
        if (lista.length >= 100 || !j.paging?.next) break;
        j = await graph(token, j.paging.next);
      }
      const comentarios = lista
        .filter((c) => String(c.username ?? '').toLowerCase() !== dono && semMencoes(c.text).replace(/@…/g, '').trim())
        .map((c) => ({ texto: semMencoes(c.text).slice(0, 400), data: horaBrasil(c.timestamp).data, curtidas: c.like_count ?? 0 }));
      return { id: p.id, data: p.data, tipo: p.tipo, link: p.link, legenda: String(p.legenda ?? '').slice(0, 90), comentarios };
    } catch (e) {
      erro ??= (e as Error).message;
      return null;
    }
  });
  const ok = lidos.filter((x): x is NonNullable<typeof x> => !!x);
  return {
    coletado: new Date().toISOString(),
    postsLidos: ok.length,
    total: ok.reduce((a, p) => a + p.comentarios.length, 0),
    erro: !ok.length && erro ? erro : null,
    posts: ok,
  };
}
