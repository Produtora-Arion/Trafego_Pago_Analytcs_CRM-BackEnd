import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { EstudioBanco, TrabalhoSalvo } from './estudio-banco';

/**
 * O que o site pede e o COMPUTADOR DO ESTÚDIO faz: o Claude Code (com a assinatura, sem API paga),
 * o render das peças (Edge) e os coletores. O site só põe na fila; o computador (painel local
 * ligado, com ESTUDIO_TRABALHADOR_TOKEN igual nos dois lados) pega, faz na pasta do Google Drive
 * dele e conta o andamento. Com o computador desligado, o pedido espera na fila.
 */
export const ACOES_TRABALHO: Record<string, string> = {
  ajustes: 'Aplicar os ajustes da semana',
  'ajustes-postagens': 'Aplicar os ajustes das postagens',
  radar: 'Escrever o plano da quinzena (radar de conteúdo)',
  roteiro: 'Escrever o roteiro de uma pauta do radar',
  replanejar: 'Refazer os próximos posts com o plano novo',
  render: 'Gerar as imagens da semana',
  'render-postagens': 'Gerar as imagens das postagens',
  modelos: 'Refazer as prévias dos modelos',
  aprendizados: 'Atualizar os dados das campanhas',
  social: 'Atualizar os números do Instagram',
};

/** Arquivo que o computador precisa ter igual ao do Drive antes de começar (o Drive dele baixa as mudanças sozinho). */
export interface EsperaArquivo {
  rel: string;
  md5: string;
}

/** Sem aviso do computador por este tempo, ele conta como desligado. */
const ONLINE_MS = 90_000;
/** Trabalho rodando sem aviso por este tempo volta como erro (computador caiu no meio). */
const ESQUECIDO_MIN = 15;

@Injectable()
export class EstudioTrabalhosService {
  private readonly logger = new Logger('EstudioTrabalhos');
  private readonly token: Buffer | null;
  private visto: { em: number; nome: string; claude: boolean } | null = null;
  private gravadoVistoEm = 0;

  constructor(config: ConfigService, private readonly banco: EstudioBanco) {
    const t = (config.get<string>('ESTUDIO_TRABALHADOR_TOKEN') ?? '').trim();
    this.token = t.length >= 24 ? createHash('sha256').update(t).digest() : null;
    if (t && !this.token) this.logger.warn('ESTUDIO_TRABALHADOR_TOKEN curto demais (mínimo 24 caracteres): o computador do estúdio fica desligado do site.');
  }

  // ── lado do site (admin) ───────────────────────────────────────────────────

  /** Formato que a tela do Estúdio já conhece (o mesmo do painel local). */
  publico(t: TrabalhoSalvo) {
    const naFila = t.status === 'fila';
    const etapas = naFila && !t.etapas.length
      ? [{ quando: Date.parse(t.criadoEm), texto: 'Na fila: esperando o computador do estúdio (ligado, com o painel aberto)' }]
      : t.etapas;
    return {
      id: t.id,
      slug: t.slug,
      acao: t.acao,
      nome: ACOES_TRABALHO[t.acao] ?? t.acao,
      inicio: t.params?.inicio ?? '',
      produto: t.params?.produto ?? '',
      /** Pauta do radar (pedidos de roteiro). */
      pauta: typeof t.params?.id === 'string' ? t.params.id : '',
      ajuste: !!t.params?.instrucao,
      status: naFila ? 'rodando' : t.status === 'parado' ? 'erro' : t.status,
      naFila,
      inicioEm: Date.parse(t.iniciadoEm ?? t.criadoEm),
      fimEm: t.fimEm ? Date.parse(t.fimEm) : null,
      etapas: etapas.slice(-12),
      resumo: t.resumo,
      erro: t.erro,
      saida: t.saida,
      custoUsd: t.custoUsd,
      bloqueios: [] as string[],
    };
  }

  async pedir(p: { customerId: string; slug: string; acao: string; params?: Record<string, unknown>; esperar?: EsperaArquivo[] }) {
    if (!ACOES_TRABALHO[p.acao]) throw new NotFoundException('Ação desconhecida.');
    const ocupado = await this.banco.ocupado(p.customerId);
    if (ocupado) {
      throw new ConflictException(
        ocupado.status === 'fila'
          ? 'Já tem um pedido deste cliente esperando o computador do estúdio. Espere ele começar.'
          : 'O computador do estúdio já está trabalhando neste cliente. Espere terminar.',
      );
    }
    const id = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
    const t = await this.banco.novoTrabalho({
      id, customerId: p.customerId, slug: p.slug, acao: p.acao,
      params: { ...(p.params ?? {}), esperar: (p.esperar ?? []).filter((e) => e.rel && e.md5) },
    });
    return this.publico(t);
  }

  async lista(customerId: string) {
    return (await this.banco.trabalhosDo(customerId).catch(() => [])).map((t) => this.publico(t));
  }

  async um(id: string, customerId: string) {
    const t = await this.banco.trabalho(id);
    if (!t || t.customerId !== customerId) throw new NotFoundException('Trabalho não encontrado.');
    return this.publico(t);
  }

  async parar(id: string, customerId: string) {
    const t = await this.banco.pararTrabalho(id, customerId);
    if (!t) throw new NotFoundException('Nada rodando com esse código.');
    return { ok: true };
  }

  /** O computador do estúdio está ligado? (último aviso há menos de 90 s) */
  async computador() {
    let v = this.visto;
    if (!v) {
      const salvo = (await this.banco.coleta<{ em: number; nome: string; claude: boolean }>('_estudio', 'trabalhador').catch(() => null))?.dados;
      if (salvo) v = salvo;
    }
    return {
      configurado: !!this.token,
      online: !!v && Date.now() - v.em < ONLINE_MS,
      vistoEm: v ? new Date(v.em).toISOString() : null,
      nome: v?.nome ?? null,
      claude: !!v?.claude,
    };
  }

  // ── lado do computador do estúdio ──────────────────────────────────────────

  tokenValido(cabecalho: string | undefined): boolean {
    if (!this.token) return false;
    const recebido = String(cabecalho ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!recebido) return false;
    return timingSafeEqual(createHash('sha256').update(recebido).digest(), this.token);
  }

  private async avisoDoComputador(nome: string, claude: boolean) {
    this.visto = { em: Date.now(), nome: String(nome || 'computador do estúdio').slice(0, 60), claude: !!claude };
    // No banco no máximo 1 vez por minuto (vale para outra instância do servidor e depois de reiniciar).
    if (Date.now() - this.gravadoVistoEm > 60_000) {
      this.gravadoVistoEm = Date.now();
      await this.banco.salvarColeta('_estudio', 'trabalhador', this.visto).catch(() => undefined);
    }
  }

  /** O computador pergunta se há trabalho: devolve o próximo da fila (já marcado como dele) ou null. */
  async pegar(info: { nome?: string; claude?: boolean }) {
    await this.avisoDoComputador(info.nome ?? '', !!info.claude);
    await this.banco.encerrarEsquecidos(ESQUECIDO_MIN).catch(() => undefined);
    const t = await this.banco.pegarTrabalho(this.visto!.nome);
    return t ? { id: t.id, customerId: t.customerId, slug: t.slug, acao: t.acao, params: t.params } : null;
  }

  private readonly ouvintes: ((t: TrabalhoSalvo, status: 'ok' | 'erro' | 'parado') => void)[] = [];

  /** Avisa quando um trabalho termina (o radar usa para pedir o próximo roteiro que o cliente aprovou). */
  aoTerminar(fn: (t: TrabalhoSalvo, status: 'ok' | 'erro' | 'parado') => void) {
    this.ouvintes.push(fn);
  }

  /** Andamento contado pelo computador. Responde se o admin pediu para parar. */
  async andamento(id: string, d: { status?: string; etapas?: unknown; resumo?: string; erro?: string; saida?: string; custoUsd?: number; nome?: string; claude?: boolean }) {
    await this.avisoDoComputador(d.nome ?? this.visto?.nome ?? '', d.claude ?? this.visto?.claude ?? false);
    const atual = await this.banco.trabalho(id);
    if (!atual) throw new NotFoundException('Trabalho não encontrado.');
    if (atual.status !== 'rodando') return { parar: true };
    const status = ['ok', 'erro', 'parado'].includes(String(d.status)) ? (d.status as 'ok' | 'erro' | 'parado') : undefined;
    const etapas = Array.isArray(d.etapas)
      ? d.etapas.slice(-60).map((e: any) => ({ quando: Number(e?.quando) || Date.now(), texto: String(e?.texto ?? '').slice(0, 300) })).filter((e) => e.texto)
      : undefined;
    const curto = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
    await this.banco.atualizarTrabalho(id, {
      status, etapas,
      resumo: curto(d.resumo, 20_000),
      erro: curto(d.erro, 2_000),
      saida: curto(d.saida, 60_000),
      custoUsd: Number.isFinite(Number(d.custoUsd)) && d.custoUsd != null ? Number(d.custoUsd) : undefined,
    });
    if (status) {
      for (const fn of this.ouvintes) {
        try {
          fn(atual, status);
        } catch (e) {
          this.logger.warn(`Aviso de fim de trabalho falhou: ${(e as Error).message}`);
        }
      }
    }
    return { parar: atual.pedidoParar };
  }
}
