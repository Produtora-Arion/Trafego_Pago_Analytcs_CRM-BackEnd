import { Logger } from '@nestjs/common';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { google, drive_v3 } from 'googleapis';

/** Um item de uma pasta do Estúdio. */
export interface EntradaEstudio {
  nome: string;
  pasta: boolean;
  /** Última alteração, em milissegundos. */
  modificado: number;
  tamanho: number;
}

/**
 * De onde vêm os arquivos do Estúdio de Criativos. Os arquivos dos clientes ficam
 * só no Google Drive ("Estúdio de Criativos/<Cliente>/…"): o backend só LÊ, nunca
 * grava nem copia para outro lugar.
 *
 * - Produção: Google Drive pela API, com uma conta de serviço que é leitora da
 *   pasta "Estúdio de Criativos" (ESTUDIO_DRIVE_PASTA_ID + GOOGLE_SERVICE_ACCOUNT_JSON).
 * - Desenvolvimento: a mesma pasta no computador (Google Drive para computador),
 *   em ESTUDIO_DIR.
 *
 * Caminhos são relativos à pasta do Estúdio e usam "/" (ex.: "Patricia Heck/postagens/radar.json").
 */
export interface FonteEstudio {
  readonly tipo: 'drive' | 'local' | 'nenhuma';
  listar(rel: string): Promise<EntradaEstudio[]>;
  lerTexto(rel: string): Promise<string | null>;
  lerBinario(rel: string): Promise<{ dados: Buffer; modificado: number } | null>;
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

export class FonteNenhuma implements FonteEstudio {
  readonly tipo = 'nenhuma' as const;
  async listar() { return []; }
  async lerTexto() { return null; }
  async lerBinario() { return null; }
}

export class FonteLocal implements FonteEstudio {
  readonly tipo = 'local' as const;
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
}

const MIME_PASTA = 'application/vnd.google-apps.folder';
const TTL_PASTA_MS = 60_000;
const LIMITE_CACHE_ARQUIVO = 2 * 1024 * 1024;

type ItemDrive = EntradaEstudio & { id: string };

/** Google Drive (só leitura). Guarda por 1 minuto o conteúdo de cada pasta e os arquivos pequenos já lidos. */
export class FonteDrive implements FonteEstudio {
  readonly tipo = 'drive' as const;
  private readonly drive: drive_v3.Drive;
  private readonly pastas = new Map<string, { exp: number; itens: Promise<ItemDrive[]> }>();
  private readonly arquivos = new Map<string, Buffer>();

  constructor(credenciais: Record<string, unknown>, private readonly raizId: string) {
    const auth = new google.auth.GoogleAuth({
      credentials: credenciais as any,
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    });
    this.drive = google.drive({ version: 'v3', auth });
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
          fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, size)',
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

  private async resolver(rel: string): Promise<ItemDrive | null> {
    let atual: ItemDrive = { id: this.raizId, nome: '', pasta: true, modificado: 0, tamanho: 0 };
    for (const parte of segmentos(rel)) {
      if (!atual.pasta) return null;
      const iguais = (await this.filhos(atual.id)).filter((f) => f.nome === parte);
      if (!iguais.length) return null;
      // Nome repetido na mesma pasta (o Drive permite): vale o mais recente.
      atual = iguais.sort((a, b) => b.modificado - a.modificado)[0];
    }
    return atual;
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
}

/**
 * Escolhe a fonte pelas variáveis de ambiente:
 * - ESTUDIO_DRIVE_PASTA_ID + GOOGLE_SERVICE_ACCOUNT_JSON (JSON da chave, puro ou em base64) → Google Drive;
 * - ESTUDIO_DIR → pasta local (desenvolvimento);
 * - nenhuma → o site mostra que o Estúdio ainda não está ligado.
 */
export function criarFonte(get: (k: string) => string | undefined, logger: Logger): FonteEstudio {
  const pastaId = get('ESTUDIO_DRIVE_PASTA_ID')?.trim();
  const json = get('GOOGLE_SERVICE_ACCOUNT_JSON')?.trim();
  if (pastaId && json) {
    try {
      const texto = json.startsWith('{') ? json : Buffer.from(json, 'base64').toString('utf8');
      return new FonteDrive(JSON.parse(texto), pastaId);
    } catch {
      logger.error('GOOGLE_SERVICE_ACCOUNT_JSON inválido — o Estúdio fica desligado no site');
    }
  }
  const dir = get('ESTUDIO_DIR')?.trim();
  if (dir) return new FonteLocal(dir);
  return new FonteNenhuma();
}
