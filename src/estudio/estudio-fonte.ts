import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { createReadStream, promises as fsp } from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { google, drive_v3 } from 'googleapis';

/** Um item de uma pasta do Estúdio. */
export interface EntradaEstudio {
  nome: string;
  pasta: boolean;
  /** Última alteração, em milissegundos. */
  modificado: number;
  tamanho: number;
}

/** Até onde um envio em pedaços chegou. */
export interface AndamentoEnvio {
  recebido: number;
  pronto: boolean;
}

/** Um arquivo aberto para enviar ao navegador (com faixa de bytes, para vídeos). */
export interface ArquivoAberto {
  corpo: Readable;
  tamanho: number;
  /** Faixa servida (quando o navegador pediu uma): início e fim inclusivos. */
  faixa: { ini: number; fim: number } | null;
}

/**
 * De onde vêm os arquivos do Estúdio de Criativos. Os arquivos dos clientes ficam
 * só no Google Drive ("Estúdio de Criativos/<Cliente>/…"); nada é copiado para outro lugar.
 *
 * - Produção: Google Drive pela API. Com a conta de serviço (ESTUDIO_DRIVE_PASTA_ID +
 *   GOOGLE_SERVICE_ACCOUNT_JSON) o site só LÊ. Depois que o admin liga o Drive no site
 *   ("Conectar Google Drive", com a conta dona da pasta), o site também GRAVA: o Google não
 *   deixa conta de serviço criar arquivo em Drive pessoal (ela não tem espaço próprio).
 * - Desenvolvimento: a mesma pasta no computador (Google Drive para computador), em ESTUDIO_DIR.
 *
 * Caminhos são relativos à pasta do Estúdio e usam "/" (ex.: "Patricia Heck/postagens/radar.json").
 */
export interface FonteEstudio {
  readonly tipo: 'drive' | 'local' | 'nenhuma';
  /** O site pode gravar (Drive ligado com a conta dona, ou pasta local)? */
  readonly podeGravar: boolean;
  listar(rel: string): Promise<EntradaEstudio[]>;
  lerTexto(rel: string): Promise<string | null>;
  lerBinario(rel: string): Promise<{ dados: Buffer; modificado: number } | null>;
  /** Abre um arquivo para enviar em partes (vídeos e arquivos grandes). */
  abrir(rel: string, faixa?: string): Promise<ArquivoAberto | null>;
  /** Cria (ou substitui) um arquivo; as pastas do caminho são criadas se faltarem. */
  gravar(rel: string, dados: Buffer | string): Promise<void>;
  /** Cria um arquivo a partir de um envio do navegador (sem guardar tudo na memória). */
  gravarEnvio(rel: string, corpo: Readable): Promise<void>;
  /** Começa o envio em pedaços de um arquivo grande (gravação do cliente) e devolve a sessão, que continuarEnvio recebe. */
  iniciarEnvio(rel: string, tamanho: number): Promise<string>;
  /** Manda um pedaço a partir de `inicio`; sem dados, só diz até onde chegou. Erro com status 410 = a sessão venceu. */
  continuarEnvio(sessao: string, rel: string, inicio: number, tamanho: number, dados: Buffer): Promise<AndamentoEnvio>;
  criarPasta(rel: string): Promise<void>;
  /** Move ou renomeia um arquivo ou pasta; a pasta de destino é criada se faltar. */
  mover(de: string, para: string): Promise<void>;
  copiar(de: string, para: string): Promise<void>;
  /** Apaga de vez (o Estúdio usa a pasta _lixeira para o que o usuário tira; isto é só para cópias). */
  apagar(rel: string): Promise<void>;
  /** Endereço da pasta no Google Drive (para abrir no navegador), ou null. */
  linkPasta(rel: string): Promise<string | null>;
  /** md5 do conteúdo (para o computador do estúdio saber se o Drive dele já baixou a mudança). */
  md5(rel: string): Promise<string | null>;
}

/** Quebra o caminho relativo em partes, recusando "..", "." e partes vazias. */
export function segmentos(rel: string): string[] {
  const partes = String(rel ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '');
  if (partes.some((p) => p === '..' || p === '.' || p.includes('\0'))) {
    throw new Error('Caminho inválido');
  }
  return partes.map((p) => p.normalize('NFC'));
}

/** Junta partes de caminho relativo com "/" (ignora as vazias). */
export const junta = (...partes: (string | null | undefined)[]) =>
  partes
    .filter((p): p is string => !!p)
    .join('/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/|\/$/g, '');

/** Lê "bytes=ini-fim" para um arquivo de `tamanho` bytes. null = sem faixa (ou faixa que não serve). */
export function lerFaixa(cabecalho: string | undefined, tamanho: number): { ini: number; fim: number } | 'invalida' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(cabecalho ?? '');
  if (!m || (!m[1] && !m[2]) || tamanho <= 0) return null;
  let ini = m[1] ? Number(m[1]) : tamanho - Number(m[2]);
  const fim = m[1] && m[2] ? Math.min(Number(m[2]), tamanho - 1) : tamanho - 1;
  if (ini < 0) ini = 0;
  if (ini > fim) return 'invalida';
  return { ini, fim };
}

const semGravacao = () => Object.assign(new Error('O site ainda não pode gravar no Google Drive.'), { status: 503 });

export class FonteNenhuma implements FonteEstudio {
  readonly tipo = 'nenhuma' as const;
  readonly podeGravar = false;
  async listar() { return []; }
  async lerTexto() { return null; }
  async lerBinario() { return null; }
  async abrir() { return null; }
  async gravar(): Promise<void> { throw semGravacao(); }
  async gravarEnvio(): Promise<void> { throw semGravacao(); }
  async iniciarEnvio(): Promise<string> { throw semGravacao(); }
  async continuarEnvio(): Promise<AndamentoEnvio> { throw semGravacao(); }
  async criarPasta(): Promise<void> { throw semGravacao(); }
  async mover(): Promise<void> { throw semGravacao(); }
  async copiar(): Promise<void> { throw semGravacao(); }
  async apagar(): Promise<void> { throw semGravacao(); }
  async linkPasta() { return null; }
  async md5() { return null; }
}

export class FonteLocal implements FonteEstudio {
  readonly tipo = 'local' as const;
  readonly podeGravar = true;
  private readonly raiz: string;

  constructor(raiz: string) {
    this.raiz = path.resolve(raiz);
  }

  private abs(rel: string): string {
    const alvo = path.resolve(this.raiz, ...segmentos(rel));
    if (alvo !== this.raiz && !alvo.startsWith(this.raiz + path.sep)) throw new Error('Caminho fora do Estúdio');
    return alvo;
  }

  async listar(rel: string): Promise<EntradaEstudio[]> {
    const dir = this.abs(rel);
    let itens: import('fs').Dirent[];
    try {
      itens = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return Promise.all(
      itens.map(async (d) => {
        const st = await fsp.stat(path.join(dir, d.name)).catch(() => null);
        return { nome: d.name.normalize('NFC'), pasta: d.isDirectory(), modificado: st?.mtimeMs ?? 0, tamanho: st?.size ?? 0 };
      }),
    );
  }

  async lerTexto(rel: string): Promise<string | null> {
    try {
      return await fsp.readFile(this.abs(rel), 'utf8');
    } catch {
      return null;
    }
  }

  async lerBinario(rel: string) {
    try {
      const abs = this.abs(rel);
      const [dados, st] = await Promise.all([fsp.readFile(abs), fsp.stat(abs)]);
      return { dados, modificado: st.mtimeMs };
    } catch {
      return null;
    }
  }

  async abrir(rel: string, faixa?: string): Promise<ArquivoAberto | null> {
    const abs = this.abs(rel);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st?.isFile()) return null;
    const f = lerFaixa(faixa, st.size);
    const pedaco = f && f !== 'invalida' ? f : null;
    return {
      corpo: createReadStream(abs, pedaco ? { start: pedaco.ini, end: pedaco.fim } : undefined),
      tamanho: st.size,
      faixa: pedaco,
    };
  }

  async gravar(rel: string, dados: Buffer | string) {
    const abs = this.abs(rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, dados);
  }

  async gravarEnvio(rel: string, corpo: Readable) {
    const abs = this.abs(rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const partes: Buffer[] = [];
    for await (const p of corpo) partes.push(Buffer.from(p));
    await fsp.writeFile(abs, Buffer.concat(partes));
  }

  async iniciarEnvio(rel: string) {
    const parcial = `${this.abs(rel)}.parte`;
    await fsp.mkdir(path.dirname(parcial), { recursive: true });
    await fsp.writeFile(parcial, '');
    return 'local';
  }

  async continuarEnvio(_sessao: string, rel: string, inicio: number, tamanho: number, dados: Buffer): Promise<AndamentoEnvio> {
    const parcial = `${this.abs(rel)}.parte`;
    const atual = (await fsp.stat(parcial).catch(() => null))?.size;
    if (atual == null) throw Object.assign(new Error('Envio não encontrado'), { status: 410 });
    // Pedaço fora do lugar: não grava e diz de onde continuar (o Drive faz igual).
    if (!dados.length || inicio !== atual) return { recebido: atual, pronto: false };
    await fsp.appendFile(parcial, dados);
    if (atual + dados.length < tamanho) return { recebido: atual + dados.length, pronto: false };
    await fsp.rename(parcial, this.abs(rel));
    return { recebido: tamanho, pronto: true };
  }

  async criarPasta(rel: string) {
    await fsp.mkdir(this.abs(rel), { recursive: true });
  }

  async mover(de: string, para: string) {
    const destino = this.abs(para);
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    await fsp.rename(this.abs(de), destino);
  }

  async copiar(de: string, para: string) {
    const destino = this.abs(para);
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    await fsp.copyFile(this.abs(de), destino);
  }

  async apagar(rel: string) {
    await fsp.rm(this.abs(rel), { recursive: true, force: true });
  }

  async linkPasta() {
    return null;
  }

  async md5(rel: string) {
    const b = await this.lerBinario(rel);
    return b ? createHash('md5').update(b.dados).digest('hex') : null;
  }
}

const MIME_PASTA = 'application/vnd.google-apps.folder';
const TTL_PASTA_MS = 60_000;
const LIMITE_CACHE_ARQUIVO = 2 * 1024 * 1024;
const URL_ENVIO = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id';

type ItemDrive = EntradaEstudio & { id: string; md5: string | null };

const naoAchou = (rel: string) => Object.assign(new Error(`Não encontrei "${rel}" no Google Drive.`), { status: 404 });

/**
 * Google Drive. Guarda por 1 minuto o conteúdo de cada pasta e os arquivos pequenos já lidos;
 * o que o site grava limpa a lembrança da pasta mexida, para a próxima leitura já ver a mudança.
 */
export class FonteDrive implements FonteEstudio {
  readonly tipo = 'drive' as const;
  private readonly drive: drive_v3.Drive;
  private readonly pastas = new Map<string, { exp: number; itens: Promise<ItemDrive[]> }>();
  private readonly arquivos = new Map<string, Buffer>();

  /**
   * @param auth  conta de serviço (só leitura) ou o login OAuth da conta dona da pasta (lê e grava)
   * @param podeGravar  true só com o login OAuth
   */
  constructor(private readonly auth: any, private readonly raizId: string, readonly podeGravar = false) {
    this.drive = google.drive({ version: 'v3', auth });
  }

  /** Conta de serviço: só leitura. */
  static daContaDeServico(credenciais: Record<string, unknown>, raizId: string): FonteDrive {
    const auth = new google.auth.GoogleAuth({
      credentials: credenciais as any,
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    });
    return new FonteDrive(auth, raizId, false);
  }

  private filhos(id: string): Promise<ItemDrive[]> {
    const agora = Date.now();
    const guardado = this.pastas.get(id);
    if (guardado && guardado.exp > agora) return guardado.itens;
    const itens = (async () => {
      const out: ItemDrive[] = [];
      let pageToken: string | undefined;
      do {
        const r = await this.drive.files.list({
          q: `'${id}' in parents and trashed = false`,
          fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, size, md5Checksum)',
          pageSize: 1000,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });
        for (const f of r.data.files ?? []) {
          if (!f.id || !f.name) continue;
          out.push({
            id: f.id,
            nome: f.name.normalize('NFC'),
            pasta: f.mimeType === MIME_PASTA,
            modificado: Date.parse(f.modifiedTime ?? '') || 0,
            tamanho: Number(f.size ?? 0),
            md5: f.md5Checksum ?? null,
          });
        }
        pageToken = r.data.nextPageToken ?? undefined;
      } while (pageToken);
      return out;
    })();
    this.pastas.set(id, { exp: agora + TTL_PASTA_MS, itens });
    itens.catch(() => this.pastas.delete(id));
    if (this.pastas.size > 2000) {
      for (const [k, v] of this.pastas) if (v.exp < agora) this.pastas.delete(k);
    }
    return itens;
  }

  private esquecer(idPasta: string) {
    this.pastas.delete(idPasta);
  }

  private raiz(): ItemDrive {
    return { id: this.raizId, nome: '', pasta: true, modificado: 0, tamanho: 0, md5: null };
  }

  private async resolver(rel: string): Promise<ItemDrive | null> {
    let atual = this.raiz();
    for (const parte of segmentos(rel)) {
      if (!atual.pasta) return null;
      const iguais = (await this.filhos(atual.id)).filter((f) => f.nome === parte);
      if (!iguais.length) return null;
      // Nome repetido na mesma pasta (o Drive permite): vale o mais recente.
      atual = iguais.sort((a, b) => b.modificado - a.modificado)[0];
    }
    return atual;
  }

  /** A pasta do caminho, criando as que faltarem. */
  private async garantirPasta(rel: string): Promise<ItemDrive> {
    let atual = this.raiz();
    for (const parte of segmentos(rel)) {
      const iguais = (await this.filhos(atual.id)).filter((f) => f.nome === parte && f.pasta);
      if (iguais.length) {
        atual = iguais.sort((a, b) => b.modificado - a.modificado)[0];
        continue;
      }
      const r = await this.drive.files.create({
        requestBody: { name: parte, mimeType: MIME_PASTA, parents: [atual.id] },
        fields: 'id, modifiedTime',
        supportsAllDrives: true,
      });
      this.esquecer(atual.id);
      atual = { id: r.data.id as string, nome: parte, pasta: true, modificado: Date.parse(r.data.modifiedTime ?? '') || Date.now(), tamanho: 0, md5: null };
    }
    return atual;
  }

  private exigirGravacao() {
    if (!this.podeGravar) throw semGravacao();
  }

  /** Pasta-mãe e nome do arquivo de um caminho. */
  private separar(rel: string): { mae: string; nome: string } {
    const partes = segmentos(rel);
    const nome = partes.pop();
    if (!nome) throw new Error('Caminho inválido');
    return { mae: partes.join('/'), nome };
  }

  async listar(rel: string): Promise<EntradaEstudio[]> {
    const pasta = await this.resolver(rel);
    if (!pasta?.pasta) return [];
    return (await this.filhos(pasta.id)).map(({ nome, pasta: ehPasta, modificado, tamanho }) => ({
      nome, pasta: ehPasta, modificado, tamanho,
    }));
  }

  async lerTexto(rel: string): Promise<string | null> {
    const b = await this.lerBinario(rel);
    return b ? b.dados.toString('utf8') : null;
  }

  async lerBinario(rel: string) {
    const f = await this.resolver(rel);
    if (!f || f.pasta) return null;
    const chave = `${f.id}:${f.modificado}`;
    const guardado = this.arquivos.get(chave);
    if (guardado) return { dados: guardado, modificado: f.modificado };
    const r = await this.drive.files.get(
      { fileId: f.id, alt: 'media', supportsAllDrives: true },
      { responseType: 'arraybuffer' },
    );
    const dados = Buffer.from(r.data as ArrayBuffer);
    if (dados.length <= LIMITE_CACHE_ARQUIVO) {
      this.arquivos.set(chave, dados);
      if (this.arquivos.size > 300) this.arquivos.delete(this.arquivos.keys().next().value as string);
    }
    return { dados, modificado: f.modificado };
  }

  async abrir(rel: string, faixa?: string): Promise<ArquivoAberto | null> {
    const f = await this.resolver(rel);
    if (!f || f.pasta) return null;
    const lida = lerFaixa(faixa, f.tamanho);
    const pedaco = lida && lida !== 'invalida' ? lida : null;
    const r = await this.drive.files.get(
      { fileId: f.id, alt: 'media', supportsAllDrives: true },
      { responseType: 'stream', headers: pedaco ? { Range: `bytes=${pedaco.ini}-${pedaco.fim}` } : {} },
    );
    return { corpo: r.data as unknown as Readable, tamanho: f.tamanho, faixa: pedaco };
  }

  async gravar(rel: string, dados: Buffer | string) {
    this.exigirGravacao();
    const { mae, nome } = this.separar(rel);
    const pasta = await this.garantirPasta(mae);
    const existente = (await this.filhos(pasta.id)).filter((f) => f.nome === nome && !f.pasta).sort((a, b) => b.modificado - a.modificado)[0];
    const corpo = Readable.from([Buffer.isBuffer(dados) ? dados : Buffer.from(dados, 'utf8')]);
    if (existente) {
      await this.drive.files.update({ fileId: existente.id, media: { body: corpo }, supportsAllDrives: true });
    } else {
      await this.drive.files.create({ requestBody: { name: nome, parents: [pasta.id] }, media: { body: corpo }, fields: 'id', supportsAllDrives: true });
    }
    this.esquecer(pasta.id);
  }

  async gravarEnvio(rel: string, corpo: Readable) {
    this.exigirGravacao();
    const { mae, nome } = this.separar(rel);
    const pasta = await this.garantirPasta(mae);
    await this.drive.files.create({ requestBody: { name: nome, parents: [pasta.id] }, media: { body: corpo }, fields: 'id', supportsAllDrives: true });
    this.esquecer(pasta.id);
  }

  private async autorizacao(): Promise<string> {
    const { token } = await this.auth.getAccessToken();
    if (!token) throw new Error('O login do Google Drive não devolveu acesso.');
    return `Bearer ${token}`;
  }

  /** Envio "resumable" do Google: a sessão é um endereço que só serve para criar este arquivo. */
  async iniciarEnvio(rel: string, tamanho: number) {
    this.exigirGravacao();
    const { mae, nome } = this.separar(rel);
    const pasta = await this.garantirPasta(mae);
    const r = await fetch(URL_ENVIO, {
      method: 'POST',
      headers: {
        Authorization: await this.autorizacao(),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(tamanho),
      },
      body: JSON.stringify({ name: nome, parents: [pasta.id] }),
    });
    const sessao = r.headers.get('location');
    if (!r.ok || !sessao) throw new Error(`O Google respondeu ${r.status} ao começar o envio.`);
    return sessao;
  }

  async continuarEnvio(sessao: string, rel: string, inicio: number, tamanho: number, dados: Buffer): Promise<AndamentoEnvio> {
    this.exigirGravacao();
    const r = await fetch(sessao, {
      method: 'PUT',
      // 308 aqui quer dizer "falta mandar o resto", não é um redirecionamento.
      redirect: 'manual',
      headers: {
        Authorization: await this.autorizacao(),
        'Content-Range': dados.length ? `bytes ${inicio}-${inicio + dados.length - 1}/${tamanho}` : `bytes */${tamanho}`,
      },
      body: dados.length ? new Uint8Array(dados) : undefined,
    });
    if (r.status === 200 || r.status === 201) {
      const pasta = await this.resolver(this.separar(rel).mae);
      if (pasta) this.esquecer(pasta.id);
      return { recebido: tamanho, pronto: true };
    }
    if (r.status === 308) {
      const ate = /bytes=0-(\d+)/.exec(r.headers.get('range') ?? '')?.[1];
      return { recebido: ate ? Number(ate) + 1 : 0, pronto: false };
    }
    throw Object.assign(new Error(`O Google respondeu ${r.status} no envio.`), { status: r.status === 404 || r.status === 410 ? 410 : 503 });
  }

  async criarPasta(rel: string) {
    this.exigirGravacao();
    await this.garantirPasta(rel);
  }

  async mover(de: string, para: string) {
    this.exigirGravacao();
    const origem = this.separar(de);
    const maeOrigem = await this.resolver(origem.mae);
    const item = await this.resolver(de);
    if (!item || !maeOrigem) throw naoAchou(de);
    const destino = this.separar(para);
    const maeDestino = await this.garantirPasta(destino.mae);
    await this.drive.files.update({
      fileId: item.id,
      requestBody: { name: destino.nome },
      ...(maeDestino.id !== maeOrigem.id ? { addParents: maeDestino.id, removeParents: maeOrigem.id } : {}),
      supportsAllDrives: true,
    });
    this.esquecer(maeOrigem.id);
    this.esquecer(maeDestino.id);
  }

  async copiar(de: string, para: string) {
    this.exigirGravacao();
    const item = await this.resolver(de);
    if (!item || item.pasta) throw naoAchou(de);
    const destino = this.separar(para);
    const mae = await this.garantirPasta(destino.mae);
    // Já existe um arquivo com esse nome no destino: substitui o conteúdo (o Drive aceitaria dois com o mesmo nome).
    const antigo = (await this.filhos(mae.id)).filter((f) => f.nome === destino.nome && !f.pasta);
    for (const a of antigo) await this.drive.files.delete({ fileId: a.id, supportsAllDrives: true });
    await this.drive.files.copy({ fileId: item.id, requestBody: { name: destino.nome, parents: [mae.id] }, supportsAllDrives: true });
    this.esquecer(mae.id);
  }

  async apagar(rel: string) {
    this.exigirGravacao();
    const { mae } = this.separar(rel);
    const item = await this.resolver(rel);
    if (!item) return;
    // Vai para a lixeira do Drive (dá para recuperar por 30 dias).
    await this.drive.files.update({ fileId: item.id, requestBody: { trashed: true }, supportsAllDrives: true });
    const pastaMae = await this.resolver(mae);
    if (pastaMae) this.esquecer(pastaMae.id);
  }

  async linkPasta(rel: string) {
    const f = await this.resolver(rel);
    return f?.pasta ? `https://drive.google.com/drive/folders/${f.id}` : null;
  }

  async md5(rel: string) {
    const f = await this.resolver(rel);
    return f && !f.pasta ? f.md5 : null;
  }
}

/**
 * A fonte em uso, que pode mudar com o servidor no ar: começa com a conta de serviço (ou a pasta local)
 * e passa para o login da conta dona da pasta quando o admin liga o Google Drive no site.
 */
export class FonteDinamica implements FonteEstudio {
  constructor(private atual: FonteEstudio, private readonly padrao: FonteEstudio = atual) {}

  get tipo() { return this.atual.tipo; }
  get podeGravar() { return this.atual.podeGravar; }

  /** Troca a fonte (null = volta para a de antes, a da conta de serviço). */
  trocar(nova: FonteEstudio | null) {
    this.atual = nova ?? this.padrao;
  }

  listar(rel: string) { return this.atual.listar(rel); }
  lerTexto(rel: string) { return this.atual.lerTexto(rel); }
  lerBinario(rel: string) { return this.atual.lerBinario(rel); }
  abrir(rel: string, faixa?: string) { return this.atual.abrir(rel, faixa); }
  gravar(rel: string, dados: Buffer | string) { return this.atual.gravar(rel, dados); }
  gravarEnvio(rel: string, corpo: Readable) { return this.atual.gravarEnvio(rel, corpo); }
  iniciarEnvio(rel: string, tamanho: number) { return this.atual.iniciarEnvio(rel, tamanho); }
  continuarEnvio(sessao: string, rel: string, inicio: number, tamanho: number, dados: Buffer) {
    return this.atual.continuarEnvio(sessao, rel, inicio, tamanho, dados);
  }
  criarPasta(rel: string) { return this.atual.criarPasta(rel); }
  mover(de: string, para: string) { return this.atual.mover(de, para); }
  copiar(de: string, para: string) { return this.atual.copiar(de, para); }
  apagar(rel: string) { return this.atual.apagar(rel); }
  linkPasta(rel: string) { return this.atual.linkPasta(rel); }
  md5(rel: string) { return this.atual.md5(rel); }
}

/**
 * Escolhe a fonte pelas variáveis de ambiente:
 * - ESTUDIO_DRIVE_PASTA_ID + GOOGLE_SERVICE_ACCOUNT_JSON (JSON da chave, puro ou em base64) → Google Drive, só leitura;
 * - ESTUDIO_DIR → pasta local (desenvolvimento);
 * - nenhuma → o site mostra que o Estúdio ainda não está ligado.
 */
export function criarFonte(get: (k: string) => string | undefined, logger: Logger): FonteEstudio {
  const pastaId = get('ESTUDIO_DRIVE_PASTA_ID')?.trim();
  const json = get('GOOGLE_SERVICE_ACCOUNT_JSON')?.trim();
  if (pastaId && json) {
    try {
      const texto = json.startsWith('{') ? json : Buffer.from(json, 'base64').toString('utf8');
      return FonteDrive.daContaDeServico(JSON.parse(texto), pastaId);
    } catch {
      logger.error('GOOGLE_SERVICE_ACCOUNT_JSON inválido — o Estúdio fica desligado no site');
    }
  }
  const dir = get('ESTUDIO_DIR')?.trim();
  if (dir) return new FonteLocal(dir);
  return new FonteNenhuma();
}
