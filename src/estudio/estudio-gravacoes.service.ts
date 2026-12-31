import {
  BadRequestException, ForbiddenException, GoneException, HttpException, Injectable, Logger, NotFoundException, PayloadTooLargeException,
  ServiceUnavailableException, UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Readable } from 'stream';
import { nomeDaGravacao, PASTA_GRAVACOES } from './estudio-roteiros';
import { EstudioService } from './estudio.service';

const MB = 1024 * 1024;
/** Cada pedaço do envio (o Google pede múltiplos de 256 KB). */
export const PEDACO = 8 * MB;
const MULTIPLO = 256 * 1024;
const LIMITE = 4 * 1024 * MB;
const MAX_POR_VIDEO = 40;
const VALIDADE_MS = 24 * 3600_000;

interface Envio {
  c: string; // customerId
  r: string; // caminho do arquivo no Estúdio
  t: number; // tamanho total
  s: string; // sessão de envio da fonte (Drive)
  e: number; // vence em
}

/**
 * As gravações brutas dos vídeos de anúncio: o cliente aprova o roteiro, grava e manda o arquivo pelo site, que
 * grava em <semana>/gravacoes/ no Drive para a equipe editar.
 *
 * Vídeo de celular é grande e a internet cai no meio: o navegador manda em pedaços de 8 MB e, se falhar, pergunta
 * até onde chegou e continua. Nada fica no servidor: cada pedaço vai direto para a sessão de envio do Drive, e a
 * sessão volta para o navegador dentro de um código assinado (só serve para aquele arquivo, daquele cliente).
 */
@Injectable()
export class EstudioGravacoesService {
  private readonly logger = new Logger('EstudioGravacoes');
  private readonly chave: Buffer;

  constructor(config: ConfigService, private readonly estudio: EstudioService) {
    const segredo = config.get<string>('ESTUDIO_URL_SECRET') || config.get<string>('SUPABASE_SECRET_KEY') || randomBytes(32).toString('hex');
    this.chave = createHmac('sha256', segredo).update('estudio-gravacoes-v1').digest();
  }

  async iniciar(customerId: string, p: { semana: string; item: string; nome: string; tamanho: number }, admin: boolean) {
    const video = await this.estudio.videoDaSemana(customerId, p.semana, p.item);
    if (!admin && !video.liberada) throw new ForbiddenException('Este vídeo ainda não foi enviado para você.');
    if (!admin && !video.roteiro) throw new BadRequestException('A equipe ainda vai mandar o roteiro deste vídeo. Grave depois de ler.');
    if (!this.estudio.arquivos.podeGravar) {
      throw new ServiceUnavailableException(admin
        ? 'O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive".'
        : 'Não dá para receber arquivos agora. Avise a equipe.');
    }
    if (p.tamanho > LIMITE) throw new PayloadTooLargeException('O arquivo passa de 4 GB. Divida a gravação em partes.');
    const pasta = `${video.pasta}/${PASTA_GRAVACOES}`;
    const existentes = (await this.estudio.arquivos.listar(pasta)).map((e) => e.nome);
    if (existentes.filter((n) => n.startsWith(`${video.conceito}__`)).length >= MAX_POR_VIDEO) {
      throw new UnprocessableEntityException('Este vídeo já tem muitas gravações. Tire as que não servem antes de mandar outra.');
    }
    const nome = nomeDaGravacao(video.conceito, p.nome, existentes);
    if (!nome) throw new UnprocessableEntityException('Envie um vídeo (MP4, MOV ou WEBM) ou um áudio (M4A, MP3, WAV ou OGG).');
    const rel = `${pasta}/${nome}`;
    const sessao = await this.estudio.arquivos.iniciarEnvio(rel, p.tamanho).catch((e) => this.falhou(e));
    return { envio: this.assinar({ c: customerId, r: rel, t: p.tamanho, s: sessao, e: Date.now() + VALIDADE_MS }), pedaco: PEDACO };
  }

  /** Um pedaço do arquivo, a partir de `inicio`; com inicio = -1 e sem corpo, só diz até onde chegou. */
  async pedaco(customerId: string, codigo: string, inicio: number, corpo: Readable) {
    const envio = this.conferir(customerId, codigo);
    const dados = await this.lerCorpo(corpo);
    if (inicio !== -1) {
      const fim = inicio + dados.length;
      if (!Number.isInteger(inicio) || inicio < 0 || !dados.length || fim > envio.t || (fim < envio.t && dados.length % MULTIPLO)) {
        throw new BadRequestException('Pedaço do arquivo inválido.');
      }
    } else if (dados.length) {
      throw new BadRequestException('Pedaço do arquivo inválido.');
    }
    return this.estudio.arquivos.continuarEnvio(envio.s, envio.r, inicio, envio.t, dados).catch((e) => this.falhou(e));
  }

  /** Tira uma gravação enviada por engano (no Drive, vai para a lixeira, por 30 dias). */
  async tirar(customerId: string, p: { semana: string; item: string; arquivo: string }, admin: boolean) {
    const video = await this.estudio.videoDaSemana(customerId, p.semana, p.item);
    if (!admin && !video.liberada) throw new ForbiddenException('Este vídeo ainda não foi enviado para você.');
    const pasta = `${video.pasta}/${PASTA_GRAVACOES}`;
    const existe = p.arquivo.startsWith(`${video.conceito}__`) && (await this.estudio.arquivos.listar(pasta)).some((e) => !e.pasta && e.nome === p.arquivo);
    if (!existe) throw new NotFoundException('Gravação não encontrada.');
    await this.estudio.arquivos.apagar(`${pasta}/${p.arquivo}`);
    return { ok: true };
  }

  // ── apoio ──────────────────────────────────────────────────────────────────

  private hmac(texto: string) {
    return createHmac('sha256', this.chave).update(texto).digest('base64url');
  }

  private assinar(e: Envio): string {
    const corpo = Buffer.from(JSON.stringify(e), 'utf8').toString('base64url');
    return `${corpo}.${this.hmac(corpo)}`;
  }

  private conferir(customerId: string, codigo: string): Envio {
    const [corpo = '', assinatura = ''] = String(codigo ?? '').split('.');
    const a = Buffer.from(assinatura);
    const b = Buffer.from(this.hmac(corpo));
    if (!corpo || a.length !== b.length || !timingSafeEqual(a, b)) throw new BadRequestException('Envio inválido. Comece de novo.');
    const e = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8')) as Envio;
    if (e.c !== customerId) throw new ForbiddenException('Este envio é de outro cliente.');
    if (e.e < Date.now()) throw new GoneException('O envio venceu. Comece de novo.');
    return e;
  }

  private async lerCorpo(corpo: Readable): Promise<Buffer> {
    const partes: Buffer[] = [];
    let total = 0;
    for await (const p of corpo) {
      total += p.length;
      if (total > PEDACO) throw new PayloadTooLargeException('Pedaço grande demais.');
      partes.push(Buffer.from(p));
    }
    return Buffer.concat(partes);
  }

  /** Falha da fonte: 410 = recomeçar; o resto é passageiro (o navegador tenta de novo). */
  private falhou(e: unknown): never {
    if (e instanceof HttpException) throw e;
    const status = (e as any)?.status;
    this.logger.warn(`Envio de gravação falhou: ${(e as Error)?.message}`);
    if (status === 410) throw new GoneException('O envio venceu. Comece de novo.');
    throw new ServiceUnavailableException('O Google Drive não respondeu. Tentando de novo…');
  }
}
