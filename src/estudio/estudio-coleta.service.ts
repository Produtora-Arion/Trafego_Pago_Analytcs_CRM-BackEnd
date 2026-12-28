import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { GoogleAdsService } from '../google-ads/google-ads.service';
import { WebhookConfigService } from '../webhook-config/webhook-config.service';
import { EstudioBanco } from './estudio-banco';
import { ContextoCliente, EstudioRadarService } from './estudio-radar.service';
import { ClienteEstudio, EstudioService } from './estudio.service';
import { DIAS_CICLO, coletaAutomaticaLigada, hojeBrasil, impressao, inicioJanelaColeta, planoCobre, quinzenaDoPlano, texto1 } from './estudio-util';
import { ErroColeta, HistoricoNicho, baixarImagem, coletarInstagram, lerConcorrentes, limparArroba } from './instagram-coleta';
import { Busca, montarDiagnostico } from './radar-diagnostico';
import { UsoIa, somarUso, sugerirPerfisDoNicho, sugerirSementes, usoVazio } from './radar-ia';

/** O registro de uma rodada (estudio_coletas, tipo "execucao"). */
export interface Execucao {
  origem: 'semanal' | 'quinzenal' | 'manual';
  emAndamento: boolean;
  tentativaEm: string;
  fimEm?: string;
  /** Última vez que o Instagram foi coletado com sucesso. */
  okEm?: string;
  /** Última vez que o Claude escreveu o radar. */
  radarEm?: string;
  /** Até que dia vai o último plano pedido (AAAA-MM-DD). */
  planoAte?: string;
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
/** Perfil de referência do nicho é modelo: de 10 mil seguidores para cima (ou 3 vezes o cliente, até 100 mil). */
const MIN_REFERENCIA = 10000;
/** 2 = perfis grandes, que servem de modelo (desde 21/12/2026; antes, os que mais cresciam, mesmo pequenos). Mudou: busca de novo. */
const CRITERIO_NICHO = 2;

/**
 * Coleta quinzenal do servidor: a cada 14 dias, na segunda de manhã (Brasília), para cada cliente com a
 * Meta conectada e ligado a uma pasta do Estúdio:
 * 1. lê o Instagram (perfil, posts, comentários) e os perfis do nicho (Business Discovery);
 * 2. mede no Google o que o público procura (Planejador de palavras-chave, volume e tendência);
 * 3. calcula o diagnóstico no código (sem IA): nota dos posts, melhores e piores, ganchos, perguntas, nicho;
 * 4. pede o plano da quinzena: ao computador do estúdio (Claude Code com a assinatura, padrão) ou à API.
 * Um cliente por vez.
 *
 * Tudo vai para o banco (estudio_coletas / estudio_midias); o Drive continua só leitura. O site
 * mostra o mais novo entre o que o servidor coletou e o que o Estúdio gravou no Drive.
 */
@Injectable()
export class EstudioColetaService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('EstudioColeta');
  private readonly automatica: boolean;
  private readonly dono = randomBytes(6).toString('hex');
  private readonly rodando = new Map<string, Promise<Execucao>>();
  private timers: NodeJS.Timeout[] = [];
  private ocupado = false;

  constructor(
    config: ConfigService,
    private readonly banco: EstudioBanco,
    private readonly estudio: EstudioService,
    private readonly webhookConfig: WebhookConfigService,
    private readonly radar: EstudioRadarService,
    private readonly googleAds: GoogleAdsService,
  ) {
    this.automatica = coletaAutomaticaLigada((k: string) => config.get<string>(k));
  }

  private get ia() {
    return this.radar.ia;
  }

  onApplicationBootstrap() {
    if (!this.automatica) return;
    this.logger.warn(`Coleta quinzenal do Estúdio ligada (Instagram, Google, diagnóstico e plano: computador do estúdio${this.ia ? ` ou API com ${this.radar.modelos.plano}` : ''})`);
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

  /** Está na hora deste cliente? (ainda não coletou nesta quinzena e não falhou nas últimas 20 h) */
  static vence(ex: Partial<Execucao> | undefined, agora = new Date()): boolean {
    const janela = inicioJanelaColeta(agora).getTime();
    const ok = Date.parse(ex?.okEm ?? '') || 0;
    if (ok >= janela) return false;
    // Plano feito pouco antes da virada (vai até a virada seguinte): não refaz agora.
    if (planoCobre(ex?.planoAte, hojeBrasil(agora))) return false;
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
        await this.atualizar(customerId, 'quinzenal');
      }
    } catch (e) {
      this.logger.warn(`Coleta quinzenal falhou: ${(e as Error).message}`);
    } finally {
      if (comVez) await this.banco.soltarVez(this.dono).catch(() => undefined);
      this.ocupado = false;
    }
  }

  // ── uma rodada ───────────────────────────────────────────────────────────

  /** Roda agora para um cliente (se já estiver rodando, devolve a mesma rodada). */
  atualizar(customerId: string, origem: 'quinzenal' | 'manual'): Promise<Execucao> {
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
      modelo: this.ia ? this.radar.modelos.plano : null,
      motor: await this.radar.situacaoMotor().catch(() => null),
      dias: DIAS_CICLO,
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
    const passo = DIAS_CICLO * 24 * HORA;
    if ((Date.parse(ex?.okEm ?? '') || 0) >= janela || planoCobre(ex?.planoAte, hojeBrasil(new Date(agora)))) {
      let virada = janela + passo;
      while (planoCobre(ex?.planoAte, hojeBrasil(new Date(virada)))) virada += passo;
      return new Date(virada).toISOString();
    }
    const tentativa = Date.parse(ex?.tentativaEm ?? '') || 0;
    if (tentativa < janela) return new Date(agora + 30 * MIN).toISOString();
    return new Date(Math.max(tentativa + ESPERA_ERRO, agora + 30 * MIN)).toISOString();
  }

  private async executar(customerId: string, origem: 'quinzenal' | 'manual'): Promise<Execucao> {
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
    let uso: UsoIa = usoVazio();
    const somar = (u: UsoIa) => {
      uso = somarUso(uso, u);
    };
    try {
      const c = await this.estudio.clienteDo(customerId);
      if (!c) throw new ErroColeta('Este cliente não está ligado a uma pasta do Estúdio.');
      const { accessToken: token } = await this.webhookConfig.getMetaConfig(customerId);
      if (!token) throw new ErroColeta('Este cliente não tem a Meta conectada no painel (Conexões).', 'sem-meta');
      const hoje = hojeBrasil();
      const social = (await this.estudio.lerJson(`${c.pasta}/postagens/social.json`)) ?? {};
      const ctx = await this.radar.contextoCliente(c);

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
      // Perfil de referência é modelo: grande (10 mil seguidores, ou 3 vezes o cliente até 100 mil). Os pequenos saem da lista.
      const minimo = Math.max(MIN_REFERENCIA, Math.min(3 * (Number(r.dados.conta.seguidores) || 0), 100000));
      const grande = (p: any) => (Number(p?.seguidores) || 0) >= minimo;
      const peso = (p: any) => (Number(p?.seguidores) || 0) * Math.max(Number(p?.engajamento) || 0, 0.1);
      const pequenos = new Set(daLista(nichoBanco.pequenos));
      // O que a equipe disse no Radar: recusado sai e não volta; querido fica mesmo sendo menor que o mínimo.
      const naoQuer = new Set(daLista(social.perfisRecusados).map((u) => u.toLowerCase()));
      const quer = new Set(daLista(social.perfisQueridos).map((u) => u.toLowerCase()));
      for (const u of [...pequenos]) if (quer.has(u.toLowerCase())) pequenos.delete(u);
      let lista = [
        ...new Set([
          ...daLista(social.concorrentes),
          ...daLista(nichoBanco.perfis),
          ...daLista((radarAnterior?.concorrentes ?? []).map((x: any) => x?.arroba)),
        ]),
      ].filter((u) => !pequenos.has(u) && !naoQuer.has(u.toLowerCase()));
      const buscouEm = Date.parse(nichoBanco.buscadoEm ?? '') || 0;
      const validos = (nichoBanco.validos ?? lista.length) as number;
      const desde = Date.now() - buscouEm;
      // Procura perfis novos: critério novo, poucos grandes na lista (no máximo a cada 3 dias) ou 28 dias sem procurar.
      const buscar = nichoBanco.criterio !== CRITERIO_NICHO || (validos < 5 && desde > 3 * 24 * HORA) || desde > DIAS_BUSCA_NICHO * 24 * HORA;
      if (this.ia && buscar) {
        try {
          const sugestao = await sugerirPerfisDoNicho(this.ia, this.radar.modelos.plano, ctx, [...lista, ...daLista(nichoBanco.recusados), ...pequenos, ...naoQuer]);
          somar(sugestao.uso);
          await this.radar.registrarCusto(customerId, 'nicho', this.radar.modelos.plano, sugestao.uso);
          const candidatos = daLista(sugestao.perfis).filter((u) => !lista.includes(u) && !naoQuer.has(u.toLowerCase()));
          if (candidatos.length) {
            const teste = await lerConcorrentes(token, r.igId, candidatos, historico, hoje);
            const lidos = teste.concorrentes.perfis.filter((p: any) => !p.erro);
            // Os maiores com engajamento de verdade primeiro (antes: postar muito e engajar, mesmo pequeno).
            const bons = lidos
              .filter(grande)
              .sort((a: any, b: any) => peso(b) - peso(a))
              .slice(0, 8)
              .map((p: any) => limparArroba(p.arroba));
            for (const p of lidos) if (!grande(p)) pequenos.add(limparArroba(p.arroba));
            const recusados = teste.concorrentes.perfis.filter((p: any) => p.erro).map((p: any) => limparArroba(p.arroba));
            lista = [...new Set([...bons, ...lista])].slice(0, 12);
            nichoBanco.recusados = [...new Set([...daLista(nichoBanco.recusados), ...recusados])].slice(-60);
          }
          nichoBanco.buscadoEm = new Date().toISOString();
          nichoBanco.criterio = CRITERIO_NICHO;
        } catch (e) {
          reg.passos.buscaNicho = { ok: false, texto: `A busca de perfis novos do nicho falhou: ${(e as Error).message}` };
        }
      }
      let concorrentes: any = null;
      if (lista.length) {
        const nicho = await lerConcorrentes(token, r.igId, lista, historico, hoje);
        // Só os grandes servem de modelo; com menos de 3 grandes, ficam os 3 maiores que houver.
        const lidos = nicho.concorrentes.perfis
          .filter((p: any) => !p.erro)
          .sort((a: any, b: any) => (Number(b.seguidores) || 0) - (Number(a.seguidores) || 0));
        const grandes = lidos.filter(grande);
        const manter = new Set((grandes.length >= 3 ? grandes : lidos.slice(0, 3)).map((p: any) => limparArroba(p.arroba)));
        for (const p of lidos) if (quer.has(limparArroba(p.arroba).toLowerCase())) manter.add(limparArroba(p.arroba));
        for (const p of lidos) if (!manter.has(limparArroba(p.arroba))) pequenos.add(limparArroba(p.arroba));
        concorrentes = { ...nicho.concorrentes, perfis: nicho.concorrentes.perfis.filter((p: any) => p.erro || manter.has(limparArroba(p.arroba))) };
        await this.banco.salvarColeta(customerId, 'concorrentes', concorrentes);
        await this.banco.salvarColeta(customerId, 'concorrentes-historico', nicho.historico);
        const ok = concorrentes.perfis.filter((p: any) => !p.erro);
        await this.banco.salvarColeta(customerId, 'nicho', {
          ...nichoBanco,
          perfis: ok.map((p: any) => p.arroba),
          validos: grandes.length,
          pequenos: [...pequenos].slice(-80),
          minimo,
          atualizadoEm: new Date().toISOString(),
        });
        const tirados = lidos.length - ok.length;
        reg.passos.nicho = {
          ok: true,
          texto: `${ok.length} perfis de referência lidos (de ${minimo.toLocaleString('pt-BR')} seguidores para cima)${tirados > 0 ? `; ${tirados} pequenos saíram da lista` : ''}.`,
        };
      } else {
        await this.banco.salvarColeta(customerId, 'nicho', { ...nichoBanco, validos: 0, pequenos: [...pequenos].slice(-80), minimo });
        reg.passos.nicho = { ok: false, texto: 'Nenhum perfil de referência do nicho na lista ainda.' };
      }

      // 3) O que o público procura no Google (volume e tendência)
      let buscas: Busca[] | null = null;
      try {
        const b = await this.buscasDoGoogle(customerId, c, ctx, radarAnterior);
        buscas = b.termos;
        if (b.uso) somar(b.uso);
        reg.passos.buscas = {
          ok: true,
          texto: b.termos.length ? `${b.termos.length} buscas do Google medidas (${b.sementes.slice(0, 4).join(', ')}…).` : 'O Google não devolveu buscas para os termos do cliente.',
        };
      } catch (e) {
        reg.passos.buscas = { ok: false, texto: `As buscas do Google não vieram: ${(e as Error).message}` };
      }

      // 4) Diagnóstico no código (sem IA)
      const [aprendizados, dadosCampanhas] = await Promise.all([
        this.estudio.lerTexto(`${c.pasta}/aprendizados.md`).catch(() => null),
        this.estudio.lerJson(`${c.pasta}/aprendizados/dados.json`).catch(() => null),
      ]);
      const diagnostico = montarDiagnostico({
        hoje,
        quinzena: quinzenaDoPlano(hoje),
        dados: r.dados,
        comentarios: r.comentarios,
        concorrentes,
        buscas,
        aprendizados: aprendizados ?? '',
        destaquesCampanhas: Array.isArray(dadosCampanhas?.destaques) ? dadosCampanhas.destaques : [],
        pautasAnteriores: (Array.isArray(radarAnterior?.roteiros) ? radarAnterior.roteiros : []).map((x: any) => texto1(x?.titulo)),
      });
      await this.banco.salvarColeta(customerId, 'diagnostico', diagnostico);
      reg.passos.diagnostico = {
        ok: true,
        texto: `${diagnostico.posts.analisados} posts com nota, ${diagnostico.perguntas.total} comentários lidos, ${diagnostico.nicho.length} perfis do nicho e ${diagnostico.buscas.termos.length} buscas.`,
      };

      // 5) Plano da quinzena (computador do estúdio ou API)
      try {
        const plano = await this.radar.gerarPlano(customerId, c, diagnostico, ctx);
        if (plano.uso) somar(plano.uso);
        if (plano.ok && plano.uso) reg.radarEm = new Date().toISOString();
        if (plano.ok) reg.planoAte = diagnostico.quinzena.fim;
        reg.passos.radar = { ok: plano.ok, texto: plano.texto };
      } catch (e) {
        reg.passos.radar = { ok: false, texto: `O Claude não conseguiu escrever o plano: ${(e as Error).message}` };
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
      if (uso.entrada || uso.saida || uso.buscas) reg.uso = uso;
      await this.banco.salvarColeta(customerId, 'execucao', reg).catch(() => undefined);
    }
    return reg;
  }

  /**
   * Buscas do Google pelo Planejador de palavras-chave. Sementes: as que o plano anterior sugeriu; na falta,
   * o Claude barato escolhe uma vez (guardadas). Conta: a do Google Ads do cliente ou a conta do Planejador.
   */
  private async buscasDoGoogle(customerId: string, c: ClienteEstudio, ctx: ContextoCliente, radarAnterior: any) {
    const salvo = (await this.banco.coleta<any>(customerId, 'buscas').catch(() => null))?.dados ?? {};
    let uso: UsoIa | null = null;
    let sementes = [
      ...new Set(
        [...(Array.isArray(radarAnterior?.sementes) ? radarAnterior.sementes : []), ...(Array.isArray(salvo.sementes) ? salvo.sementes : [])]
          .map((x: unknown) => texto1(x).toLowerCase())
          .filter((x: string) => x.length >= 3),
      ),
    ].slice(0, 10) as string[];
    if (sementes.length < 3 && this.ia) {
      const s = await sugerirSementes(this.ia, this.radar.modelos.barato, ctx);
      uso = s.uso;
      await this.radar.registrarCusto(customerId, 'sementes', this.radar.modelos.barato, s.uso);
      sementes = [...new Set([...sementes, ...s.sementes])].slice(0, 10);
    }
    if (sementes.length < 3) {
      sementes = [...new Set([...sementes, ctx.cliente.segmento, ...ctx.produtos.map((p) => p.nome)].map((x) => texto1(x).toLowerCase()).filter((x) => x.length >= 3))].slice(0, 10);
    }
    if (!sementes.length) return { termos: [] as Busca[], sementes, uso };
    const conta = texto1(c.ficha?.contas?.googleAds).replace(/\D/g, '') || (await this.googleAds.contaParaPalavras());
    if (!conta) throw new Error('nenhuma conta do Google Ads para usar o Planejador.');
    const hash = impressao(sementes);
    // Mesmas sementes há menos de 10 dias: usa o que já mediu (o volume é mensal).
    if (salvo.hash === hash && Date.now() - (Date.parse(salvo.em ?? '') || 0) < 10 * 24 * HORA && Array.isArray(salvo.termos)) {
      return { termos: salvo.termos as Busca[], sementes, uso };
    }
    const termos = await this.googleAds.ideiasDePalavras(conta, sementes, 40);
    await this.banco.salvarColeta(customerId, 'buscas', { sementes, hash, em: new Date().toISOString(), termos });
    return { termos, sementes, uso };
  }
}
