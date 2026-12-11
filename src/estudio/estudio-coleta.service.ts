import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes } from 'crypto';
import { WebhookConfigService } from '../webhook-config/webhook-config.service';
import { EstudioBanco } from './estudio-banco';
import { EstudioService } from './estudio.service';
import { coletaAutomaticaLigada, hojeBrasil, inicioJanelaColeta, normalizarRadar, texto1 } from './estudio-util';
import { ErroColeta, HistoricoNicho, baixarImagem, coletarInstagram, lerConcorrentes, limparArroba } from './instagram-coleta';
import { MODELO_PADRAO, UsoIa, escreverRadar, sugerirPerfisDoNicho } from './radar-ia';

/** O registro de uma rodada (estudio_coletas, tipo "execucao"). */
export interface Execucao {
  origem: 'semanal' | 'manual';
  emAndamento: boolean;
  tentativaEm: string;
  fimEm?: string;
  /** Última vez que o Instagram foi coletado com sucesso. */
  okEm?: string;
  /** Última vez que o Claude escreveu o radar. */
  radarEm?: string;
  status?: 'ok' | 'parcial' | 'erro';
  codigo?: string;
  erro?: string;
  passos: Record<string, { ok: boolean; texto: string }>;
  uso?: UsoIa;
}

const MIN = 60_000;
const HORA = 60 * MIN;
/** Depois de uma rodada com erro, espera isto para tentar de novo sozinho. */
const ESPERA_ERRO = 20 * HORA;
/** De quantos em quantos dias o servidor procura perfis novos do nicho. */
const DIAS_BUSCA_NICHO = 28;

/**
 * Coleta semanal do servidor: toda segunda de manhã (Brasília), para cada cliente com a Meta
 * conectada e ligado a uma pasta do Estúdio, lê o Instagram (perfil, posts, comentários e perfis
 * do nicho) e, com a chave da API do Claude, escreve o Radar de conteúdo. Um cliente por vez.
 *
 * Tudo vai para o banco (estudio_coletas / estudio_midias); o Drive continua só leitura. O site
 * mostra o mais novo entre o que o servidor coletou e o que o Estúdio gravou no Drive.
 */
@Injectable()
export class EstudioColetaService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('EstudioColeta');
  private readonly automatica: boolean;
  private readonly ia: Anthropic | null;
  private readonly modelo: string;
  private readonly dono = randomBytes(6).toString('hex');
  private readonly rodando = new Map<string, Promise<Execucao>>();
  private timers: NodeJS.Timeout[] = [];
  private ocupado = false;

  constructor(
    config: ConfigService,
    private readonly banco: EstudioBanco,
    private readonly estudio: EstudioService,
    private readonly webhookConfig: WebhookConfigService,
  ) {
    const get = (k: string) => config.get<string>(k);
    const chave = get('ANTHROPIC_API_KEY')?.trim();
    this.ia = chave ? new Anthropic({ apiKey: chave }) : null;
    this.modelo = get('ESTUDIO_CLAUDE_MODELO')?.trim() || MODELO_PADRAO;
    this.automatica = coletaAutomaticaLigada(get);
  }

  onApplicationBootstrap() {
    if (!this.automatica) return;
    this.logger.warn(`Coleta semanal do Estúdio ligada (Instagram${this.ia ? ` + Radar com ${this.modelo}` : '; Radar sem a chave do Claude'})`);
    const primeira = setTimeout(() => void this.verificar(), 3 * MIN);
    const periodica = setInterval(() => void this.verificar(), 30 * MIN);
    primeira.unref?.();
    periodica.unref?.();
    this.timers = [primeira, periodica];
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearTimeout(t));
  }

  get comIa(): boolean {
    return !!this.ia;
  }

  // ── agenda ────────────────────────────────────────────────────────────────

  /** Está na hora deste cliente? (ainda não coletou nesta semana e não falhou nas últimas 20 h) */
  static vence(ex: Partial<Execucao> | undefined, agora = new Date()): boolean {
    const janela = inicioJanelaColeta(agora).getTime();
    const ok = Date.parse(ex?.okEm ?? '') || 0;
    if (ok >= janela) return false;
    const tentativa = Date.parse(ex?.tentativaEm ?? '') || 0;
    return tentativa < janela || agora.getTime() - tentativa >= ESPERA_ERRO;
  }

  private async verificar() {
    if (this.ocupado) return;
    this.ocupado = true;
    let comVez = false;
    try {
      comVez = await this.banco.pegarVez(this.dono, 2 * HORA);
      if (!comVez) return;
      const [clientes, execucoes] = await Promise.all([this.webhookConfig.listMetaClients(), this.banco.execucoes()]);
      for (const { customerId } of clientes) {
        if (!(await this.estudio.clienteDo(customerId))) continue;
        if (!EstudioColetaService.vence(execucoes.get(customerId))) continue;
        await this.atualizar(customerId, 'semanal');
      }
    } catch (e) {
      this.logger.warn(`Coleta semanal falhou: ${(e as Error).message}`);
    } finally {
      if (comVez) await this.banco.soltarVez(this.dono).catch(() => undefined);
      this.ocupado = false;
    }
  }

  // ── uma rodada ───────────────────────────────────────────────────────────

  /** Roda agora para um cliente (se já estiver rodando, devolve a mesma rodada). */
  atualizar(customerId: string, origem: 'semanal' | 'manual'): Promise<Execucao> {
    const atual = this.rodando.get(customerId);
    if (atual) return atual;
    const p = this.executar(customerId, origem).finally(() => this.rodando.delete(customerId));
    this.rodando.set(customerId, p);
    return p;
  }

  emAndamento(customerId: string): boolean {
    return this.rodando.has(customerId);
  }

  async ultima(customerId: string): Promise<Execucao | null> {
    return ((await this.banco.coleta<Execucao>(customerId, 'execucao'))?.dados as Execucao) ?? null;
  }

  /** Como está a coleta deste cliente (para o painel do admin). */
  async situacao(customerId: string) {
    const ultima = await this.ultima(customerId).catch(() => null);
    const rodando = this.emAndamento(customerId);
    return {
      automatica: this.automatica,
      comIa: !!this.ia,
      modelo: this.ia ? this.modelo : null,
      emAndamento: rodando,
      // Se o servidor reiniciou no meio de uma rodada, o registro ficou "em andamento": vale o que roda agora.
      ultima: ultima ? { ...ultima, emAndamento: rodando } : null,
      proxima: this.proxima(ultima),
    };
  }

  /** Quando a coleta automática deve passar de novo (aproximado: a verificação é de 30 em 30 minutos). */
  private proxima(ex: Execucao | null): string | null {
    if (!this.automatica) return null;
    const agora = Date.now();
    const janela = inicioJanelaColeta(new Date(agora)).getTime();
    if ((Date.parse(ex?.okEm ?? '') || 0) >= janela) return new Date(janela + 7 * 24 * HORA).toISOString();
    const tentativa = Date.parse(ex?.tentativaEm ?? '') || 0;
    if (tentativa < janela) return new Date(agora + 30 * MIN).toISOString();
    return new Date(Math.max(tentativa + ESPERA_ERRO, agora + 30 * MIN)).toISOString();
  }

  private async executar(customerId: string, origem: 'semanal' | 'manual'): Promise<Execucao> {
    const anterior = await this.ultima(customerId).catch(() => null);
    const reg: Execucao = {
      ...(anterior ?? {}),
      origem,
      emAndamento: true,
      tentativaEm: new Date().toISOString(),
      fimEm: undefined,
      status: undefined,
      codigo: undefined,
      erro: undefined,
      passos: {},
      uso: undefined,
    };
    await this.banco.salvarColeta(customerId, 'execucao', reg);
    const uso: UsoIa = { entrada: 0, saida: 0, buscas: 0 };
    const somarUso = (u: UsoIa) => {
      uso.entrada += u.entrada;
      uso.saida += u.saida;
      uso.buscas += u.buscas;
    };
    try {
      const c = await this.estudio.clienteDo(customerId);
      if (!c) throw new ErroColeta('Este cliente não está ligado a uma pasta do Estúdio.');
      const { accessToken: token } = await this.webhookConfig.getMetaConfig(customerId);
      if (!token) throw new ErroColeta('Este cliente não tem a Meta conectada no painel (Conexões).', 'sem-meta');
      const hoje = hojeBrasil();
      const social = (await this.estudio.lerJson(`${c.pasta}/postagens/social.json`)) ?? {};

      // 1) Instagram do cliente
      const r = await coletarInstagram({ token, arroba: texto1(c.ficha?.instagram), hoje });
      const salvas = await this.banco.midiasSalvas(customerId);
      const manter: string[] = [];
      for (const m of r.miniaturas) {
        let ok = salvas.has(m.id);
        if (!ok) {
          const img = await baixarImagem(m.url);
          if (img) {
            await this.banco.salvarMidia(customerId, m.id, img.dados, img.tipo);
            ok = true;
          }
        }
        if (ok) manter.push(m.id);
      }
      await this.banco.limparMidias(customerId, manter);
      const comImagem = new Set(manter);
      for (const p of r.dados.posts) p.miniatura = comImagem.has(p.id) ? `__midia__/${p.id}` : null;
      await this.banco.salvarColeta(customerId, 'instagram', r.dados);
      await this.banco.salvarColeta(customerId, 'comentarios', r.comentarios);
      reg.okEm = new Date().toISOString();
      reg.passos.instagram = {
        ok: true,
        texto: `${r.dados.conta.usuario}: ${r.dados.conta.seguidores} seguidores, ${r.dados.posts.length} posts e ${r.comentarios.total} comentários lidos.`,
      };

      // 2) Perfis do nicho (os do Estúdio + os que o servidor achou)
      const radarAnterior = await this.estudio.radarMaisNovo(customerId, c);
      const nichoBanco = (await this.banco.coleta<any>(customerId, 'nicho'))?.dados ?? {};
      const historico: HistoricoNicho = (await this.banco.coleta<HistoricoNicho>(customerId, 'concorrentes-historico'))?.dados ?? {};
      const proprio = limparArroba(r.dados.conta.usuario);
      const daLista = (l: unknown) => (Array.isArray(l) ? l : []).map(limparArroba).filter((u) => u && u !== proprio);
      let lista = [
        ...new Set([
          ...daLista(social.concorrentes),
          ...daLista(nichoBanco.perfis),
          ...daLista((radarAnterior?.concorrentes ?? []).map((x: any) => x?.arroba)),
        ]),
      ];
      const buscouEm = Date.parse(nichoBanco.buscadoEm ?? '') || 0;
      const validos = (nichoBanco.validos ?? lista.length) as number;
      if (this.ia && (validos < 5 || Date.now() - buscouEm > DIAS_BUSCA_NICHO * 24 * HORA)) {
        try {
          const sugestao = await sugerirPerfisDoNicho(
            this.ia,
            this.modelo,
            await this.entradaRadar(c, hoje, r.dados, r.comentarios, null, null, social),
            [...lista, ...daLista(nichoBanco.recusados)],
          );
          somarUso(sugestao.uso);
          const candidatos = daLista(sugestao.perfis).filter((u) => !lista.includes(u));
          if (candidatos.length) {
            const teste = await lerConcorrentes(token, r.igId, candidatos, historico, hoje);
            const bons = teste.concorrentes.perfis
              .filter((p: any) => !p.erro)
              .sort((a: any, b: any) => (b.porSemana ?? 0) * (b.engajamento ?? 0) - (a.porSemana ?? 0) * (a.engajamento ?? 0))
              .slice(0, 8)
              .map((p: any) => limparArroba(p.arroba));
            const recusados = teste.concorrentes.perfis.filter((p: any) => p.erro).map((p: any) => limparArroba(p.arroba));
            lista = [...new Set([...lista, ...bons])].slice(0, 12);
            nichoBanco.recusados = [...new Set([...daLista(nichoBanco.recusados), ...recusados])].slice(-60);
          }
          nichoBanco.buscadoEm = new Date().toISOString();
        } catch (e) {
          reg.passos.buscaNicho = { ok: false, texto: `A busca de perfis novos do nicho falhou: ${(e as Error).message}` };
        }
      }
      let concorrentes: any = null;
      if (lista.length) {
        const nicho = await lerConcorrentes(token, r.igId, lista, historico, hoje);
        concorrentes = nicho.concorrentes;
        await this.banco.salvarColeta(customerId, 'concorrentes', concorrentes);
        await this.banco.salvarColeta(customerId, 'concorrentes-historico', nicho.historico);
        const ok = concorrentes.perfis.filter((p: any) => !p.erro);
        await this.banco.salvarColeta(customerId, 'nicho', {
          ...nichoBanco,
          perfis: ok.map((p: any) => p.arroba),
          validos: ok.length,
          atualizadoEm: new Date().toISOString(),
        });
        reg.passos.nicho = { ok: true, texto: `${ok.length} de ${lista.length} perfis do nicho lidos.` };
      } else {
        reg.passos.nicho = { ok: false, texto: 'Nenhum perfil do nicho na lista ainda.' };
      }

      // 3) Radar escrito pelo Claude
      if (this.ia) {
        try {
          const entrada = await this.entradaRadar(c, hoje, r.dados, r.comentarios, concorrentes, radarAnterior, social);
          const { radar, uso: u } = await escreverRadar(this.ia, this.modelo, entrada);
          somarUso(u);
          const normal = normalizarRadar(radar);
          if (!normal || (!normal.roteiros.length && !normal.perguntas.length)) throw new Error('O radar veio vazio.');
          await this.banco.salvarColeta(customerId, 'radar', { ...radar, origem: 'servidor', modelo: this.modelo });
          reg.radarEm = new Date().toISOString();
          reg.passos.radar = {
            ok: true,
            texto: `${normal.roteiros.length} roteiros, ${normal.perguntas.length} perguntas e ${normal.concorrentes.length} perfis do nicho.`,
          };
        } catch (e) {
          reg.passos.radar = { ok: false, texto: `O Claude não conseguiu escrever o radar: ${(e as Error).message}` };
        }
      } else {
        reg.passos.radar = {
          ok: false,
          texto: 'Sem a chave da API do Claude (ANTHROPIC_API_KEY) no servidor: os números foram atualizados, e os roteiros continuam os do último radar do Estúdio.',
        };
      }
      reg.status = Object.values(reg.passos).every((p) => p.ok) ? 'ok' : 'parcial';
    } catch (e) {
      reg.status = 'erro';
      reg.codigo = e instanceof ErroColeta ? e.codigo : 'erro';
      reg.erro = (e as Error).message;
      this.logger.warn(`Coleta do Estúdio (${customerId}) falhou: ${reg.erro}`);
    } finally {
      reg.emAndamento = false;
      reg.fimEm = new Date().toISOString();
      if (uso.entrada || uso.saida) reg.uso = uso;
      await this.banco.salvarColeta(customerId, 'execucao', reg).catch(() => undefined);
    }
    return reg;
  }

  /** O que o Claude recebe: a ficha, o perfil da empresa e dos produtos, os números e o radar anterior. */
  private async entradaRadar(
    c: { pasta: string; slug: string; ficha: any },
    hoje: string,
    dados: any,
    comentarios: any,
    concorrentes: any,
    radarAnterior: any,
    social: any,
  ) {
    const f = c.ficha ?? {};
    const produtos = await this.estudio.produtosDoCliente(c);
    const perfis = await Promise.all(
      produtos
        .filter((p) => p.status !== 'arquivado')
        .slice(0, 4)
        .map(async (p) => ({
          slug: p.slug,
          nome: p.nome,
          resumo: p.resumo,
          perfil: (await this.estudio.lerTexto(`${c.pasta}/produtos/${p.slug}/perfil.md`)) ?? '',
        })),
    );
    const tiktok = texto1(social?.tiktok);
    return {
      hoje,
      cliente: {
        nome: texto1(f.nome) || c.pasta,
        segmento: texto1(f.segmento),
        cidade: texto1(f.cidade),
        instagram: texto1(f.instagram),
        tiktok,
      },
      formatos: ['reels', 'carrossel', 'post', 'stories', ...(tiktok ? ['tiktok'] : [])],
      produtos: perfis,
      perfilEmpresa: (await this.estudio.lerTexto(`${c.pasta}/perfil.md`)) ?? '',
      dados,
      comentarios,
      concorrentes,
      radarAnterior,
    };
  }
}
