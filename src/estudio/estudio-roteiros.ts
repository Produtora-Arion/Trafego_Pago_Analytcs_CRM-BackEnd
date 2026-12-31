import { impressao } from './estudio-util';

/** O roteiro de um vídeo de anúncio, só com o que o cliente precisa para gravar. */
export interface RoteiroVideo {
  /** O conceito da peça (C1, C1F…), que liga o roteiro à capa e às gravações. */
  conceito: string;
  titulo: string;
  quemFala: string;
  duracao: string;
  /** Começos diferentes para gravar (a equipe testa um contra o outro). */
  ganchos: string[];
  partes: { tempo: string; fala: string; tela: string; cena: string }[];
  gravar: string[];
  /** Cenas de apoio (b-roll). */
  apoio: string[];
  /** O que o cliente confere antes de gravar. */
  conferir: string[];
}

const CONCEITO = /(?:^|[^A-Za-z0-9])(C\d{1,2}[A-Z]?)(?![A-Za-z0-9])/;
const TITULO = /^(#{1,4})\s+(.+?)\s*$/;
/** "**Rótulo:** valor" e "**Rótulo: valor**" (neste, o que vem depois do negrito é outro assunto). */
const ROTULO = /\*\*([^*:\n]{2,80}):\s*([^*\n]*)\*\*/g;

const limpo = (s: string) => s.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').replace(/[\s·|]+$/, '').trim();
const chave = (s: string) => limpo(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

type Campo = 'quemFala' | 'duracao' | 'ganchos' | 'gravar' | 'apoio' | 'conferir';

/** O campo do cliente que um rótulo (ou título de seção) alimenta; null = é nota da equipe e não sai daqui. */
function campoDo(rotulo: string): Campo | null {
  const r = chave(rotulo);
  if (/antes de gravar/.test(r)) return 'conferir';
  if (/^quem fala/.test(r)) return 'quemFala';
  if (/^duracao/.test(r)) return 'duracao';
  if (/^ganchos?\b/.test(r)) return 'ganchos';
  if (/^(como gravar|gravacao)/.test(r)) return 'gravar';
  if (/^(b-?roll|cenas? de apoio)/.test(r)) return 'apoio';
  return null;
}

type Achados = Record<Campo, string[]>;
const vazio = (): Achados => ({ quemFala: [], duracao: [], ganchos: [], gravar: [], apoio: [], conferir: [] });
const somar = (a: Achados, b: Achados): Achados =>
  Object.fromEntries((Object.keys(a) as Campo[]).map((k) => [k, [...a[k], ...b[k]]])) as Achados;

/** Os rótulos de um trecho; numa seção do cliente ("## Como gravar"), as linhas sem rótulo também valem. */
function achar(linhas: string[], secao: Campo | null): Achados {
  const r = vazio();
  for (const bruta of linhas) {
    const linha = bruta.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim();
    if (!linha || linha.startsWith('|') || /^-{3,}$/.test(linha)) continue;
    const rotulos = [...linha.matchAll(ROTULO)];
    if (!rotulos.length) {
      if (secao) r[secao].push(limpo(linha));
      continue;
    }
    rotulos.forEach((m, i) => {
      const fim = rotulos[i + 1]?.index ?? linha.length;
      const valor = limpo(m[2].trim() || linha.slice((m.index ?? 0) + m[0].length, fim));
      const campo = campoDo(m[1]);
      if (campo && valor) r[campo].push(valor);
      else if (!campo && secao && valor) r[secao].push(`${limpo(m[1])}: ${valor}`);
    });
  }
  return r;
}

/** A primeira tabela do trecho com a coluna "Fala" (Tempo | Fala | Texto na tela | Cena, em qualquer ordem). */
function tabela(linhas: string[]): RoteiroVideo['partes'] {
  const celulas = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(limpo);
  for (let i = 0; i < linhas.length; i++) {
    if (!linhas[i].trim().startsWith('|')) continue;
    const cab = celulas(linhas[i]).map(chave);
    const col = (re: RegExp) => cab.findIndex((c) => re.test(c));
    const [tempo, fala, tela, cena] = [col(/^tempo/), col(/fala/), col(/tela/), col(/cena|imagem/)];
    if (fala < 0) continue;
    const partes: RoteiroVideo['partes'] = [];
    for (let j = i + 1; j < linhas.length && linhas[j].trim().startsWith('|'); j++) {
      const c = celulas(linhas[j]);
      if (c.every((x) => /^:?-*:?$/.test(x))) continue;
      const p = { tempo: c[tempo] ?? '', fala: c[fala] ?? '', tela: c[tela] ?? '', cena: c[cena] ?? '' };
      if (p.fala || p.tela || p.cena) partes.push(p);
    }
    return partes;
  }
  return [];
}

/** Os ganchos vêm separados por " / " ou, entre aspas, por vírgula ou "e". A frase pode ter aspas dentro. */
function separarGanchos(textos: string[]): string[] {
  return textos
    .flatMap((t) => t.split(/\s+\/\s+|(?<=["”])\s*(?:[,;]|\s(?:e|ou)\s)\s*(?=["“])/))
    .map((p) => {
      const x = p.trim();
      // Tira só as aspas que envolvem a frase inteira ("…" ou "…" (nota)), não as de uma palavra no começo e outra no fim.
      const dentro = /^(?:\d+[.)]\s*)?["“](.+)["”]\s*[.,;]?\s*(?:\([^)]*\))?$/.exec(x)?.[1].trim();
      return dentro && !/^[^“]*”/.test(dentro) ? dentro : x;
    })
    .filter(Boolean);
}

/**
 * Lê o roteiros.md de uma semana de criativos: um bloco por vídeo (o título leva o código da peça, ex.:
 * "## 26S53-BN-C1F-9x16 · Título"), com a tabela Tempo | Fala | Texto na tela | Cena. O que está fora dos blocos
 * (ou num título do mesmo nível, sem código) vale para todos os vídeos. Formato em Criativos/CLAUDE.md › Vídeo.
 *
 * O arquivo também tem notas da equipe (objetivo, persona, edição, cuidados): só passam os rótulos de campoDo.
 */
export function lerRoteiros(md: string | null | undefined): Map<string, RoteiroVideo> {
  const secoes: { nivel: number; titulo: string; linhas: string[] }[] = [{ nivel: 0, titulo: '', linhas: [] }];
  for (const l of String(md ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const t = TITULO.exec(l);
    if (t) secoes.push({ nivel: t[1].length, titulo: t[2], linhas: [] });
    else secoes[secoes.length - 1].linhas.push(l);
  }
  let geral = vazio();
  const blocos: { conceito: string; nivel: number; titulo: string; linhas: string[]; achados: Achados }[] = [];
  let atual: (typeof blocos)[number] | null = null;
  for (const s of secoes) {
    const conceito = CONCEITO.exec(limpo(s.titulo))?.[1];
    if (conceito) {
      atual = { conceito, nivel: s.nivel, titulo: s.titulo, linhas: s.linhas, achados: achar(s.linhas, null) };
      blocos.push(atual);
      continue;
    }
    const achados = achar(s.linhas, campoDo(s.titulo));
    if (atual && s.nivel > atual.nivel) {
      atual.linhas = [...atual.linhas, ...s.linhas];
      atual.achados = somar(atual.achados, achados);
    } else {
      atual = null;
      geral = somar(geral, achados);
    }
  }
  const r = new Map<string, RoteiroVideo>();
  for (const b of blocos) {
    const a = b.achados;
    const partes = tabela(b.linhas);
    if (!partes.length || r.has(b.conceito)) continue;
    r.set(b.conceito, {
      conceito: b.conceito,
      titulo: limpo(b.titulo).split(/\s+·\s+/).filter((x) => !CONCEITO.test(x) && !/^roteiros?$/i.test(x)).join(' · '),
      quemFala: a.quemFala[0] ?? geral.quemFala[0] ?? '',
      duracao: a.duracao[0] ?? '',
      ganchos: separarGanchos(a.ganchos),
      partes,
      gravar: a.gravar.length ? a.gravar : geral.gravar,
      apoio: [...geral.apoio, ...a.apoio],
      conferir: [...geral.conferir, ...a.conferir],
    });
  }
  return r;
}

/** Muda quando muda algo que o cliente lê (nota interna não conta). */
export const impressaoRoteiro = (r: RoteiroVideo) => impressao(r);

// ── gravações que o cliente manda ─────────────────────────────────────────────

/** Pasta da semana com as gravações brutas: gravacoes/C1F__IMG_1234.mov */
export const PASTA_GRAVACOES = 'gravacoes';
const GRAVACAO = /\.(mp4|m4v|mov|webm|m4a|mp3|wav|aac|ogg|opus)$/i;
const AUDIO = /\.(m4a|mp3|wav|aac|ogg|opus)$/i;

export const ehGravacao = (nome: string) => GRAVACAO.test(nome);
export const ehAudio = (nome: string) => AUDIO.test(nome);

/** "C1F__IMG_1234.mov" → o conceito e o nome de quando foi enviado. null = não é uma gravação. */
export function gravacaoDoArquivo(arquivo: string): { conceito: string; nome: string } | null {
  const m = /^(C\d{1,2}[A-Z]?)__(.+)$/.exec(arquivo);
  return m && ehGravacao(arquivo) ? { conceito: m[1], nome: m[2] } : null;
}

/** Nome do arquivo no Drive: sem caminho nem caractere proibido, com o conceito na frente e sem repetir. */
export function nomeDaGravacao(conceito: string, original: string, existentes: string[]): string | null {
  const base = original
    .replace(/^.*[\\/]/, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_]+/, '')
    .normalize('NFC')
    .trim();
  if (!ehGravacao(base)) return null;
  const ponto = base.lastIndexOf('.');
  const raiz = base.slice(0, ponto).slice(0, 90).trim() || 'gravacao';
  const ext = base.slice(ponto).toLowerCase();
  const usados = new Set(existentes.map((x) => x.toLowerCase()));
  for (let n = 1; ; n++) {
    const nome = `${conceito}__${raiz}${n > 1 ? `-${n}` : ''}${ext}`;
    if (!usados.has(nome.toLowerCase())) return nome;
  }
}
