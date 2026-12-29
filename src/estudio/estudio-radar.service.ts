import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { EstudioBanco, StatusAvaliacao } from './estudio-banco';
import { EstudioTrabalhosService } from './estudio-trabalhos.service';
import { AvaliacaoPublica, ClienteEstudio, EstudioService } from './estudio.service';
import {
  CAMPOS_EDITAVEIS, Pauta, RemendoPauta, SLUG, aplicarRemendos, chaveRadar, coletaAutomaticaLigada, etapaDaVersao, hojeBrasil,
  inicioJanelaColeta, lerJsonSeguro, proximaParaRoteiro, texto1, versaoPauta,
} from './estudio-util';
import { Diagnostico } from './radar-diagnostico';
import { ClienteRadar, Modelos, ProdutoRadar, UsoIa, escreverPlano, escreverReplano, escreverRoteiro, modelosDoAmbiente, pautaParaReplano } from './radar-ia';
import {
  OrigemPlano, PlanoSocial, mixDasPautas, normalizarPlanoSocial, planoCalculado, remendosDeNome, remendosDoReplano, renomeadas, travada,
} from './radar-plano';
import { PedidoRetorno, aplicarRetorno, retornoDe, textoRetorno } from './radar-relatorio';
import { RITMOS, Ritmo, frequenciaDe, frequenciaDoRitmo, ritmoDe } from './radar-ritmo';

/**
 * Quem faz a pesquisa e o plano da quinzena:
 * - manual (padrão desde 27/12/2026, pedido do usuário): o servidor coleta e grava o diagnóstico no Drive, e a
 *   equipe cola o comando no chat do Claude Code (Antigravity), dentro da assinatura;
 * - computador: o mesmo, mas sozinho, pela fila do computador do estúdio;
 * - api: o servidor chama o Claude pela API (custo por token).
 * Roteiros e "refazer os próximos posts" seguem pelo computador (manual ou computador) ou pela API.
 */
export type MotorRadar = 'manual' | 'computador' | 'api';
const MOTORES: MotorRadar[] = ['manual', 'computador', 'api'];

/** O que o Claude recebe sobre o cliente (igual para o plano e para os roteiros). */
export interface ContextoCliente {
  cliente: ClienteRadar;
  produtos: ProdutoRadar[];
  perfilEmpresa: string;
  formatos: string[];
  frequencia: string;
  /** completo (padrão) ou leve (começo leve, para perfil parado ou que está começando). */
  ritmo: Ritmo;
  quemGrava: string;
}

/** O ritmo do plano como o site mostra e o Claude Code lê (vai junto do diagnóstico). */
export interface SituacaoRitmo {
  ritmo: Ritmo;
  nome: string;
  /** Por semana. */
  frequencia: Record<string, number>;
  /** true = a equipe combinou os números (social.json › frequencia); false = os do ritmo. */
  combinada: boolean;
}

/** A resposta do cliente a uma pauta: a mesma das peças, mais o que ele viu (só a ideia ou já o roteiro). */
/** O plano de social media como a tela recebe: o que vale, de onde veio e o mix real da quinzena. */
export interface SituacaoPlano extends PlanoSocial {
  origem: OrigemPlano;
  mixReal: PlanoSocial['mix'] | null;
}

export interface RespostaPauta extends AvaliacaoPublica {
  etapa: 'pauta' | 'roteiro';
}

interface CustoIa {
  em: string;
  etapa: string;
  modelo: string;
  custoUsd: number;
  entrada: number;
  saida: number;
  cacheLeitura: number;
  buscas: number;
}

const PASTA_ROTEIROS = 'radar-roteiros';
/** O comando que a equipe cola no chat do Claude Code para a pesquisa da quinzena (motor manual). */
export const comandoRadar = (slug: string) => `/criativo ${slug} radar`;
/** Os posts refeitos pelo computador quando a equipe muda o plano de social media (postagens/radar-replano.json). */
const ARQ_REPLANO = 'radar-replano.json';
const MAX_REMENDOS = 300;
const corte = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : v);

/**
 * Radar de conteúdo v2: quem escreve o plano da quinzena e os roteiros, as edições da equipe no site,
 * a resposta do cliente a cada pauta e o custo de IA por cliente.
 *
 * Motor ("radar-motor", vale para todos os clientes):
 * - computador (padrão): o servidor coleta e calcula o diagnóstico de graça e põe o pedido na fila do
 *   computador do estúdio, que roda o Claude Code com a assinatura (sem custo de API) e grava no Drive;
 * - api: o servidor chama o Claude pela API (custo por token, registrado por cliente).
 * Sem o computador configurado, usa a API (se houver chave); sem os dois, só os números são atualizados.
 *
 * Edições do site e roteiros escritos pela API ficam no banco ("radar-edicoes") como remendos sobre o
 * radar da vez; os roteiros do computador ficam no Drive (postagens/radar-roteiros/<id>.json). Um radar
 * novo começa sem remendos.
 *
 * Cliente: a equipe revisa e envia o plano ("radar-envio", por versão do radar). Só então o cliente vê as
 * pautas (menos as descartadas) e responde a cada uma (estudio_avaliacoes, tipo "pauta"). Aprovada pelo
 * cliente, a pauta fica aprovada e, com o motor no computador, o roteiro entra sozinho na fila (um por vez).
 */
@Injectable()
export class EstudioRadarService {
  private readonly logger = new Logger('EstudioRadar');
  readonly ia: Anthropic | null;
  readonly modelos: Modelos;
  private readonly coletaAutomatica: boolean;
  private readonly cacheDrive = new Map<string, { mod: number; json: any }>();

  constructor(
    config: ConfigService,
    private readonly banco: EstudioBanco,
    private readonly estudio: EstudioService,
    private readonly trabalhos: EstudioTrabalhosService,
  ) {
    const get = (k: string) => config.get<string>(k);
    const chave = get('ANTHROPIC_API_KEY')?.trim();
    this.ia = chave ? new Anthropic({ apiKey: chave }) : null;
    this.modelos = modelosDoAmbiente(get);
    this.coletaAutomatica = coletaAutomaticaLigada(get);
    // Terminou um roteiro no computador: pede o próximo que o cliente aprovou (um por vez).
    this.trabalhos.aoTerminar?.((t, status) => {
      if (t.acao !== 'roteiro' || status !== 'ok') return;
      void this.roteiroAutomatico(t.customerId).catch((e) => this.logger.warn(`Roteiro automático (${t.customerId}): ${(e as Error).message}`));
    });
  }

  // ── motor ──────────────────────────────────────────────────────────────────

  async motor(): Promise<MotorRadar> {
    const d = (await this.banco.coleta<{ motor?: string }>('_estudio', 'radar-motor').catch(() => null))?.dados;
    return MOTORES.includes(d?.motor as MotorRadar) ? (d!.motor as MotorRadar) : 'manual';
  }

  async definirMotor(motor: MotorRadar) {
    await this.banco.salvarColeta('_estudio', 'radar-motor', { motor: MOTORES.includes(motor) ? motor : 'manual', em: new Date().toISOString() });
    return this.situacaoMotor();
  }

  /**
   * O motor escolhido e o que de fato vai rodar agora: "plano" = quem faz a pesquisa da quinzena
   * (manual = o comando no chat); "usa" = quem escreve os roteiros e refaz os posts (computador ou API).
   */
  async situacaoMotor() {
    const [motor, pc] = await Promise.all([this.motor(), this.trabalhos.computador()]);
    const usa: 'computador' | 'api' | null =
      motor === 'api' ? (this.ia ? 'api' : pc.configurado ? 'computador' : null) : pc.configurado ? 'computador' : this.ia ? 'api' : null;
    const plano: MotorRadar | null = motor === 'manual' ? 'manual' : usa;
    return { motor, usa, plano, computador: pc, comIa: !!this.ia, modelos: this.ia ? this.modelos : null };
  }

  // ── o cliente para o Claude ────────────────────────────────────────────────

  async contextoCliente(c: ClienteEstudio): Promise<ContextoCliente> {
    const f = c.ficha ?? {};
    const [social, perfilEmpresa, produtos] = await Promise.all([
      this.estudio.lerJson(`${c.pasta}/postagens/social.json`).then((s) => s ?? {}),
      this.estudio.lerTexto(`${c.pasta}/perfil.md`).then((t) => t ?? ''),
      this.estudio.produtosDoCliente(c),
    ]);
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
    const freq = social?.frequencia && typeof social.frequencia === 'object' ? social.frequencia : null;
    const conformidade = Array.isArray(f.conformidade) ? f.conformidade.map(texto1).join('; ') : texto1(f.conformidade);
    return {
      cliente: {
        nome: texto1(f.nome) || c.pasta,
        segmento: texto1(f.segmento),
        cidade: texto1(f.cidade),
        instagram: texto1(f.instagram),
        tiktok,
        conformidade,
        responsavel: [texto1(f.responsavel), texto1(f.registro)].filter(Boolean).join(', '),
      },
      produtos: perfis,
      perfilEmpresa,
      formatos: ['reels', 'carrossel', 'post', 'stories', ...(tiktok ? ['tiktok'] : [])],
      frequencia: freq
        ? Object.entries(freq)
            .filter(([, n]) => Number(n) > 0)
            .map(([k, n]) => (k === 'stories' ? `stories em ${n} dia(s)` : `${k} ${n}`))
            .join(', ')
        : '',
      ritmo: ritmoDe(social),
      quemGrava: [texto1(social?.quemGrava), texto1(social?.observacoes)].filter(Boolean).join(' · ').slice(0, 600),
    };
  }

  // ── ritmo do plano (completo ou começo leve) ──────────────────────────────

  private situacaoRitmo(social: any): SituacaoRitmo {
    const ritmo = ritmoDe(social);
    return { ritmo, nome: RITMOS[ritmo].nome, ...frequenciaDe(social) };
  }

  private async social(c: ClienteEstudio): Promise<any> {
    return (await this.estudio.lerJson(`${c.pasta}/postagens/social.json`).catch(() => null)) ?? {};
  }

  async ritmoDoCliente(c: ClienteEstudio): Promise<SituacaoRitmo> {
    return this.situacaoRitmo(await this.social(c));
  }

  /** O plano que vale: o da equipe (social.json › plano), o que o radar propôs ou o tirado do radar antigo. */
  private planoQueVale(social: any, radar: any): { plano: PlanoSocial; origem: OrigemPlano } | null {
    const daEquipe = normalizarPlanoSocial(social?.plano);
    if (daEquipe) return { plano: daEquipe, origem: 'equipe' };
    if (radar?.plano) return { plano: radar.plano, origem: 'plano' };
    return radar?.roteiros ? { plano: planoCalculado(radar), origem: 'calculado' } : null;
  }

  /**
   * Escolhe o ritmo do plano deste cliente e grava a frequência dele em postagens/social.json (a equipe
   * ajusta os números depois no Estúdio, em Postagens › Contas e ritmo). Vale a partir do próximo plano.
   */
  async definirRitmo(customerId: string, ritmo: Ritmo): Promise<SituacaoRitmo> {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    const fonte = this.estudio.arquivos;
    if (!fonte.podeGravar) {
      throw new BadRequestException('O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive".');
    }
    const arq = `${c.pasta}/postagens/social.json`;
    const atual = (await this.estudio.lerJson(arq).catch(() => null)) ?? {};
    const r: Ritmo = ritmo === 'leve' ? 'leve' : 'completo';
    const novo = { ...atual, ritmo: r, frequencia: frequenciaDoRitmo(r, atual.frequencia) };
    await fonte.gravar(arq, JSON.stringify(novo, null, 2) + '\n');
    return this.situacaoRitmo(novo);
  }

  // ── plano da quinzena ──────────────────────────────────────────────────────

  /**
   * O plano da quinzena: manual (grava o diagnóstico no Drive e a equipe cola o comando no chat), na fila do
   * computador do estúdio ou pela API. Devolve o passo para o registro da coleta.
   */
  async gerarPlano(
    customerId: string,
    c: ClienteEstudio,
    diagnostico: Diagnostico,
    ctx: ContextoCliente,
  ): Promise<{ ok: boolean; texto: string; uso?: UsoIa; modelo?: string }> {
    const m = await this.situacaoMotor();
    const [social, plano, presenca] = await Promise.all([this.social(c), this.planoParaNovo(customerId, c), this.presenca(customerId, c)]);
    const retorno = retornoDe(social);
    // O que o Claude Code lê em postagens/dados/diagnostico.json: os números, o ritmo, o plano de social media,
    // o que a equipe disse da pesquisa anterior e o site, as páginas e o Google Meu Negócio.
    const paraArquivo = { ...diagnostico, ritmo: this.situacaoRitmo(social), plano: planoPlano(plano), retorno, presenca: presenca.dados };
    if (m.plano === 'manual') {
      const fonte = this.estudio.arquivos;
      if (!fonte.podeGravar) {
        return { ok: false, texto: 'Números prontos, mas o site ainda não grava no Google Drive (Conexões › Conectar Google Drive). Dá para rodar o comando no chat mesmo assim: o Claude lê os números sozinho.' };
      }
      await fonte.gravar(`${c.pasta}/postagens/dados/diagnostico.json`, JSON.stringify(paraArquivo, null, 2) + '\n');
      return { ok: true, texto: `Números e diagnóstico prontos no Drive. Para a pesquisa da quinzena, copie o comando no Radar e cole no chat do Claude Code: ${comandoRadar(c.slug)}` };
    }
    if (m.plano === 'computador') {
      try {
        await this.trabalhos.pedir({
          customerId,
          slug: c.slug,
          acao: 'radar',
          params: { pasta: `${c.pasta}/postagens`, quinzena: diagnostico.quinzena, diagnostico: paraArquivo },
        });
        return {
          ok: true,
          texto: `Diagnóstico pronto e plano pedido ao computador do estúdio (Claude Code com a assinatura, sem custo de API)${m.computador.online ? '' : '. O computador está desligado: o pedido espera na fila'}.`,
        };
      } catch (e) {
        return { ok: false, texto: `Não deu para pedir o plano ao computador: ${(e as Error).message}` };
      }
    }
    if (m.plano !== 'api' || !this.ia) {
      return { ok: false, texto: 'Sem o computador do estúdio e sem a chave da API do Claude: os números foram atualizados, o plano não.' };
    }
    const { plano: novo, uso } = await escreverPlano(this.ia, this.modelos, {
      hoje: diagnostico.hoje,
      quinzena: diagnostico.quinzena,
      ...ctx,
      diagnostico,
      plano,
      retorno: textoRetorno(retorno),
      presenca: presenca.texto,
    });
    const radar = { ...novo, versao: 2, atualizado: diagnostico.hoje, atualizadoEm: new Date().toISOString(), quinzena: diagnostico.quinzena, origem: 'servidor', modelo: this.modelos.plano };
    const pautas = Array.isArray(radar.roteiros) ? radar.roteiros.length : 0;
    if (!pautas) throw new Error('O plano veio sem pautas.');
    await this.banco.salvarColeta(customerId, 'radar', radar);
    await this.registrarCusto(customerId, 'plano', this.modelos.plano, uso);
    return { ok: true, texto: `Plano da quinzena com ${pautas} pautas (${this.modelos.plano}, US$ ${(uso.custoUsd ?? 0).toFixed(2)}).`, uso, modelo: this.modelos.plano };
  }

  /**
   * O site, as páginas monitoradas (28 dias), o Google Meu Negócio e a medição do cliente, para o radar
   * analisar ("analises" no radar.json). Só números: nada de quem enviou formulário.
   */
  private async presenca(customerId: string, c: ClienteEstudio) {
    const f = c.ficha ?? {};
    const contas = f.contas ?? {};
    const [produtos, pags] = await Promise.all([
      this.estudio.produtosDoCliente(c).catch(() => [] as any[]),
      this.estudio.paginas(customerId, 28).catch(() => null),
    ]);
    const daFicha = (Array.isArray(f.urls) ? f.urls : [])
      .map((u: any) => (typeof u === 'string' ? u : texto1(u?.url)))
      .filter((u: string) => /^https?:\/\//i.test(u));
    const doProduto = (produtos as any[]).flatMap((p) => (p.links ?? []).map((l: any) => `${l.url} (${p.nome})`));
    const paginas = (pags?.paginas ?? []).map((p) => ({ nome: p.nome, url: p.url, acessos: p.acessos, pessoas: p.pessoas, clicaram: p.clicaram, formularios: p.formularios }));
    const gmn = /^https?:\/\//i.test(texto1(f.googleMeuNegocio)) ? texto1(f.googleMeuNegocio) : '';
    const medicao = { ga4: !!texto1(contas.ga4), gtm: !!texto1(contas.gtm), pixelMeta: !!texto1(contas.pixelMeta) };
    const sim = (b: boolean) => (b ? 'sim' : 'não informado');
    const texto = [
      `Site e páginas: ${[...daFicha, ...doProduto].join(' · ') || '(nenhum link na ficha)'}`,
      paginas.length
        ? `Páginas medidas (28 dias): ${paginas.map((p) => `${p.nome} ${p.url}: ${p.acessos} acessos, ${p.pessoas} pessoas, ${p.clicaram} clicaram no botão, ${p.formularios} formulários`).join(' | ')}`
        : 'Páginas medidas: nenhuma (sem o script de medição).',
      `Google Meu Negócio: ${gmn || 'link não informado'}${texto1(f.endereco) ? ` · endereço: ${texto1(f.endereco)}` : ''}${texto1(f.horario) ? ` · horário: ${texto1(f.horario)}` : ''}`,
      `Medição: Google Analytics 4 ${sim(medicao.ga4)} · Tag Manager ${sim(medicao.gtm)} · Pixel da Meta ${sim(medicao.pixelMeta)}`,
    ].join('\n');
    return { texto, dados: { site: [...daFicha, ...doProduto], paginas, googleMeuNegocio: gmn, medicao } };
  }

  /** O plano de social media que o próximo plano da quinzena segue (o da equipe, ou a proposta do radar da vez). */
  private async planoParaNovo(customerId: string, c: ClienteEstudio) {
    const [social, base] = await Promise.all([this.social(c), this.estudio.radar(customerId).catch(() => null) as Promise<any>]);
    const r = this.planoQueVale(social, base?.radar ?? null);
    return r && r.origem !== 'calculado' ? r : r && r.plano.series.length ? r : null;
  }

  // ── custo de IA por cliente ────────────────────────────────────────────────

  async registrarCusto(customerId: string, etapa: string, modelo: string, uso: UsoIa) {
    try {
      const atual = (await this.banco.coleta<{ lista: CustoIa[] }>(customerId, 'custos-ia'))?.dados?.lista ?? [];
      const item: CustoIa = {
        em: new Date().toISOString(),
        etapa,
        modelo,
        custoUsd: uso.custoUsd ?? 0,
        entrada: uso.entrada,
        saida: uso.saida,
        cacheLeitura: uso.cacheLeitura ?? 0,
        buscas: uso.buscas,
      };
      await this.banco.salvarColeta(customerId, 'custos-ia', { lista: [...atual, item].slice(-200) });
    } catch (e) {
      this.logger.warn(`Não deu para registrar o custo de IA (${customerId}): ${(e as Error).message}`);
    }
  }

  private async custos(customerId: string, pedidos: any[]) {
    const lista = (await this.banco.coleta<{ lista: CustoIa[] }>(customerId, 'custos-ia').catch(() => null))?.dados?.lista ?? [];
    const desde = inicioJanelaColeta().getTime();
    const daQuinzena = lista.filter((x) => Date.parse(x.em) >= desde);
    const soma = (l: { custoUsd?: number | null }[]) => Math.round(l.reduce((s, x) => s + (Number(x.custoUsd) || 0), 0) * 100) / 100;
    const doComputador = pedidos.filter((p) => (p.inicioEm ?? 0) >= desde);
    return {
      quinzenaApiUsd: soma(daQuinzena),
      totalApiUsd: soma(lista),
      /** Estimativa do Claude Code: com a assinatura, não é cobrado à parte. */
      quinzenaComputadorUsd: soma(doComputador),
      ultimos: lista.slice(-8).reverse(),
    };
  }

  // ── radar completo para a tela ─────────────────────────────────────────────

  /** Roteiros que o computador gravou no Drive (postagens/radar-roteiros/<id>.json) para este radar. */
  private async remendosDoDrive(pasta: string, base: string): Promise<RemendoPauta[]> {
    const dir = `${pasta}/postagens/${PASTA_ROTEIROS}`;
    const arquivos = (await this.estudio.arquivos.listar(dir).catch(() => [])).filter((e) => !e.pasta && /^R\d{1,3}\.json$/i.test(e.nome));
    const lidos = await Promise.all(
      arquivos.map(async (e) => {
        const rel = `${dir}/${e.nome}`;
        const cache = this.cacheDrive.get(rel);
        if (cache && cache.mod === e.modificado) return cache.json;
        const json = lerJsonSeguro(await this.estudio.lerTexto(rel).catch(() => null));
        this.cacheDrive.set(rel, { mod: e.modificado, json });
        return json;
      }),
    );
    return lidos
      .filter((j) => j && typeof j === 'object' && texto1(j.base) === base && j.roteiro && typeof j.roteiro === 'object')
      .map((j) => remendoDoRoteiro(String(j.id ?? '').toUpperCase(), texto1(j.em) || new Date(0).toISOString(), j.roteiro, j.pauta));
  }

  /** Os próximos posts que o computador refez com o plano novo (postagens/radar-replano.json), para este radar. */
  private async replanoDoDrive(pasta: string, base: string, livres?: Set<string>): Promise<RemendoPauta[]> {
    const rel = `${pasta}/postagens/${ARQ_REPLANO}`;
    const info = (await this.estudio.arquivos.listar(`${pasta}/postagens`).catch(() => [])).find((e) => !e.pasta && e.nome === ARQ_REPLANO);
    if (!info) return [];
    let json = this.cacheDrive.get(rel)?.mod === info.modificado ? this.cacheDrive.get(rel)!.json : null;
    if (!json) {
      json = lerJsonSeguro(await this.estudio.lerTexto(rel).catch(() => null));
      this.cacheDrive.set(rel, { mod: info.modificado, json });
    }
    if (!json || texto1(json.base) !== base) return [];
    const ids = livres ?? new Set<string>((Array.isArray(json.livres) ? json.livres : []).map((x: unknown) => texto1(x).toUpperCase()));
    return remendosDoReplano(json, ids, texto1(json.em) || new Date(0).toISOString());
  }

  private async edicoes(customerId: string, base: string) {
    const d = (await this.banco.coleta<{ base: string; remendos: RemendoPauta[] }>(customerId, 'radar-edicoes').catch(() => null))?.dados;
    return d && d.base === base && Array.isArray(d.remendos) ? d.remendos : [];
  }

  private async salvarRemendo(customerId: string, base: string, ...r: RemendoPauta[]) {
    if (!r.length) return;
    const atuais = await this.edicoes(customerId, base);
    await this.banco.salvarColeta(customerId, 'radar-edicoes', { base, remendos: [...atuais, ...r].slice(-MAX_REMENDOS) });
  }

  /** As respostas do cliente às pautas deste radar (a de uma versão anterior da pauta vem marcada). */
  private async respostas(customerId: string, chave: string, pautas: Pauta[]): Promise<Record<string, RespostaPauta>> {
    const salvas = await this.banco.avaliacoes(customerId, 'pauta').catch(() => new Map());
    const r: Record<string, RespostaPauta> = {};
    for (const p of pautas) {
      const a = salvas.get(`${chave}|${p.id}`);
      if (!a) continue;
      r[p.id] = {
        status: a.status,
        comentario: a.comentario,
        autor: a.autor,
        atualizadoEm: a.atualizadoEm,
        desatualizada: a.versao !== versaoPauta(p),
        etapa: etapaDaVersao(a.versao),
      };
    }
    return r;
  }

  /** Quando a equipe enviou este radar ao cliente (null = o cliente ainda não vê). */
  private async envio(customerId: string, chave: string): Promise<{ em: string } | null> {
    const d = (await this.banco.coleta<{ chave: string; em: string }>(customerId, 'radar-envio').catch(() => null))?.dados;
    return d && d.chave === chave ? { em: d.em } : null;
  }

  /**
   * O que a tela do radar recebe: o radar (com as edições e os roteiros), o diagnóstico, o motor, os pedidos,
   * o custo, o envio e as respostas do cliente. Com `cliente`, só o que o cliente pode ver (paraCliente).
   */
  async radarCompleto(customerId: string, opcoes: { cliente?: boolean } = {}) {
    const base: any = await this.estudio.radar(customerId);
    if (!base?.vinculado) return base;
    const c = await this.estudio.clienteDo(customerId);
    const [diagB, diagDrive, motor, todos, produtos, social] = await Promise.all([
      this.banco.coleta<Diagnostico>(customerId, 'diagnostico').catch(() => null),
      c ? this.estudio.lerJson<Diagnostico>(`${c.pasta}/postagens/dados/diagnostico.json`).catch(() => null) : Promise.resolve(null),
      this.situacaoMotor(),
      this.trabalhos.lista(customerId),
      c ? this.estudio.produtosDoCliente(c).catch(() => []) : Promise.resolve([]),
      c ? this.social(c) : Promise.resolve({}),
    ]);
    let radar = base.radar;
    const chave = radar ? chaveRadar(radar) : '';
    // Calendário recomeçado pela equipe: o plano desta versão fica sem posts até o próximo radar.
    const recomeco = chave ? await this.recomeco(customerId, chave) : null;
    if (radar && recomeco) radar = { ...radar, roteiros: [] };
    if (radar && chave && c && !recomeco) {
      const [doBanco, doDrive, replano] = await Promise.all([
        this.edicoes(customerId, chave),
        this.remendosDoDrive(c.pasta, chave),
        this.replanoDoDrive(c.pasta, chave),
      ]);
      radar = aplicarRemendos(radar, [...doDrive, ...replano, ...doBanco]);
    }
    const diagnostico =
      diagB?.dados && (!diagDrive || texto1(diagB.dados.calculadoEm) >= texto1(diagDrive.calculadoEm)) ? diagB.dados : diagDrive;
    const pedidos = todos.filter((t: any) => ['radar', 'roteiro', 'replanejar'].includes(t.acao)).slice(0, 6);
    const [respostas, envio] = radar && chave
      ? await Promise.all([this.respostas(customerId, chave, radar.roteiros), this.envio(customerId, chave)])
      : [{} as Record<string, RespostaPauta>, null];
    const completo = {
      ...base,
      radar,
      chave,
      diagnostico: diagnostico ?? null,
      motor,
      pedidos,
      custos: await this.custos(customerId, pedidos),
      automatico: this.coletaAutomatica && (motor.usa !== null),
      envio,
      respostas,
      produtos: (produtos as any[]).map((p) => ({ slug: texto1(p.slug), nome: texto1(p.nome) || texto1(p.slug) })),
      ritmo: this.situacaoRitmo(social),
      plano: this.situacaoPlano(social, radar),
      /** O que a equipe disse da pesquisa (perfis que quer ou não e achados certos ou errados). */
      retorno: retornoDe(social),
      /** A pesquisa da quinzena pelo chat (motor manual): o comando para colar no Claude Code. */
      comando: c ? comandoRadar(c.slug) : '',
      recomecado: recomeco,
    };
    return opcoes.cliente ? paraCliente(completo) : completo;
  }

  /** A equipe recomeçou o calendário deste radar? (null = não; o próximo radar volta a mostrar os posts) */
  private async recomeco(customerId: string, chave: string): Promise<{ em: string } | null> {
    const d = (await this.banco.coleta<{ chave: string; em: string }>(customerId, 'radar-recomeco').catch(() => null))?.dados;
    return d && d.chave === chave ? { em: d.em } : null;
  }

  /**
   * Recomeça o calendário: os posts do plano da vez saem do Instagram e do TikTok (para a equipe e para o
   * cliente) até chegar o próximo radar. Nada é apagado: o radar.json, as edições e as respostas ficam
   * guardados, e "desfazer" traz tudo de volta.
   */
  async recomecar(customerId: string, desfazer = false) {
    const base: any = await this.estudio.radar(customerId);
    if (!base?.vinculado) throw new NotFoundException(base?.motivo ?? 'Este cliente não está ligado ao Estúdio.');
    const chave = base.radar ? chaveRadar(base.radar) : '';
    if (!chave) throw new NotFoundException('Este cliente ainda não tem plano da quinzena.');
    if (desfazer) await this.banco.apagarColeta(customerId, 'radar-recomeco');
    else await this.banco.salvarColeta(customerId, 'radar-recomeco', { chave, em: new Date().toISOString() });
    return this.radarCompleto(customerId);
  }

  /**
   * O que a equipe disse da pesquisa: perfil de referência que quer (entra na lista e fica) ou não quer (sai
   * e não volta), e achado certo ou errado. Fica em postagens/social.json e vai para o próximo radar.
   */
  async salvarRetorno(customerId: string, pedido: PedidoRetorno) {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    const fonte = this.estudio.arquivos;
    if (!fonte.podeGravar) {
      throw new BadRequestException('O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive".');
    }
    const arq = `${c.pasta}/postagens/social.json`;
    const atual = (await this.estudio.lerJson(arq).catch(() => null)) ?? {};
    let novo: any;
    try {
      novo = aplicarRetorno(atual, pedido, new Date().toISOString());
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await fonte.gravar(arq, JSON.stringify(novo, null, 2) + '\n');
    return this.radarCompleto(customerId);
  }

  private situacaoPlano(social: any, radar: any): SituacaoPlano | null {
    const r = this.planoQueVale(social, radar);
    if (!r) return null;
    return { ...r.plano, origem: r.origem, mixReal: radar?.roteiros ? mixDasPautas(radar.roteiros) : null };
  }

  // ── edições da equipe ──────────────────────────────────────────────────────

  private async pautaAtual(customerId: string, id: string) {
    const completo: any = await this.radarCompleto(customerId);
    if (!completo?.vinculado) throw new NotFoundException(completo?.motivo ?? 'Este cliente não está ligado ao Estúdio.');
    const radar = completo.radar;
    if (!radar || !completo.chave) throw new NotFoundException('Este cliente ainda não tem radar.');
    const pauta: Pauta | undefined = radar.roteiros.find((p: Pauta) => p.id === id);
    if (!pauta) throw new NotFoundException('Pauta não encontrada neste radar (ele pode ter sido refeito).');
    return { completo, pauta, chave: completo.chave as string };
  }

  /** Edita a pauta direto (texto, dia, gancho escolhido, status). */
  async editarPauta(customerId: string, id: string, campos: Record<string, unknown>, chaveEsperada?: string) {
    const pid = String(id ?? '').toUpperCase();
    const { chave } = await this.pautaAtual(customerId, pid);
    if (chaveEsperada && chaveEsperada !== chave) throw new BadRequestException('O radar foi refeito enquanto você editava. Recarregue a tela.');
    const limpos: Record<string, unknown> = {};
    for (const k of CAMPOS_EDITAVEIS) {
      if (!(k in (campos ?? {}))) continue;
      const v = (campos as any)[k];
      if (k === 'partes') limpos.partes = Array.isArray(v) ? v.slice(0, 40).map((p: any) => (p && typeof p === 'object' ? Object.fromEntries(Object.entries(p).map(([a, b]) => [a, corte(b, 2000)])) : p)) : [];
      else if (k === 'ganchos') limpos.ganchos = Array.isArray(v) ? v.slice(0, 3).map((g) => corte(g, 400)) : [];
      else limpos[k] = corte(v, 6000);
    }
    if (!Object.keys(limpos).length) throw new BadRequestException('Nada para mudar.');
    const em = new Date().toISOString();
    // Mudar só o status (aprovar, descartar, produzida) não muda o conteúdo: a resposta do cliente continua valendo.
    const soStatus = Object.keys(limpos).every((k) => k === 'status');
    await this.salvarRemendo(customerId, chave, { id: pid, em, campos: soStatus ? limpos : { ...limpos, editadoEm: em } });
    return this.radarCompleto(customerId);
  }

  // ── plano de social media ──────────────────────────────────────────────────

  /**
   * Salva o plano de social media em postagens/social.json › plano: daí em diante ele vale para os planos da
   * quinzena. Série renomeada: o nome muda nos posts de hoje em diante do plano da vez (sem pedir nova
   * resposta do cliente). Com `refazer`, os próximos posts livres são refeitos com o plano novo.
   */
  async salvarPlano(customerId: string, dados: unknown, opcoes: { refazer?: boolean; mudou?: string; chave?: string } = {}) {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    const fonte = this.estudio.arquivos;
    if (!fonte.podeGravar) {
      throw new BadRequestException('O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive".');
    }
    const novo = normalizarPlanoSocial(dados);
    if (!novo) throw new BadRequestException('Plano inválido.');
    const completo: any = await this.radarCompleto(customerId);
    if (opcoes.chave && completo?.chave && opcoes.chave !== completo.chave) {
      throw new BadRequestException('O plano da quinzena foi refeito enquanto você editava. Recarregue a tela.');
    }
    const em = new Date().toISOString();
    novo.editadoEm = em;
    const social = await this.social(c);
    const antes = this.planoQueVale(social, completo?.radar)?.plano ?? null;
    await fonte.gravar(`${c.pasta}/postagens/social.json`, JSON.stringify({ ...social, plano: novo }, null, 2) + '\n');
    let renomeados = 0;
    if (completo?.radar && completo.chave) {
      const r = remendosDeNome(completo.radar.roteiros, renomeadas(antes, novo), novo, hojeBrasil(), em);
      await this.salvarRemendo(customerId, completo.chave, ...r);
      renomeados = r.length;
    }
    if (!opcoes.refazer || !completo?.radar) return { renomeados, refeitos: 0, pedido: null, radar: await this.radarCompleto(customerId) };
    const refeito = await this.replanejar(customerId, texto1(opcoes.mudou));
    return { renomeados, ...refeito };
  }

  /**
   * Refaz os próximos posts livres do plano da vez com o plano de social media que vale agora: o dia e a hora
   * ficam, o resto pode mudar. Livres = de hoje em diante, sem aprovação nem resposta do cliente (ver travada).
   */
  async replanejar(customerId: string, mudou = '') {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente não está ligado ao Estúdio.');
    const completo: any = await this.radarCompleto(customerId);
    if (!completo?.radar || !completo.chave) throw new NotFoundException('Este cliente ainda não tem plano da quinzena.');
    const hoje = hojeBrasil();
    const respondida = (id: string) => !!completo.respostas?.[id] && !completo.respostas[id].desatualizada;
    const pautas: Pauta[] = completo.radar.roteiros;
    const livres = pautas.filter((p) => !travada(p, respondida(p.id), hoje));
    const travadas = pautas.filter((p) => p.status !== 'descartada' && travada(p, respondida(p.id), hoje));
    if (!livres.length) {
      throw new BadRequestException('Nenhum post daqui em diante está livre para refazer: os próximos já foram aprovados ou respondidos. Ajuste um por um em "Pedir ajuste".');
    }
    const plano = this.planoQueVale(await this.social(c), completo.radar);
    if (!plano) throw new BadRequestException('Este cliente ainda não tem plano de social media.');
    const resumoTravada = (p: Pauta) => ({ id: p.id, dia: p.dia, formato: p.formato, pilar: p.pilar, titulo: p.titulo, serieId: p.serieId });
    const m = await this.situacaoMotor();
    if (m.usa === 'computador') {
      const t = await this.trabalhos.pedir({
        customerId,
        slug: c.slug,
        acao: 'replanejar',
        params: {
          pasta: `${c.pasta}/postagens`,
          base: completo.chave,
          plano,
          mudou: texto1(mudou).slice(0, 1500),
          livres: livres.map(pautaParaReplano),
          travadas: travadas.map(resumoTravada),
        },
      });
      return { refeitos: 0, pedido: t, radar: await this.radarCompleto(customerId) };
    }
    if (m.usa !== 'api' || !this.ia) {
      throw new BadRequestException('Sem o computador do estúdio e sem a chave da API do Claude não dá para refazer os posts.');
    }
    const ctx = await this.contextoCliente(c);
    const diag = (await this.banco.coleta<Diagnostico>(customerId, 'diagnostico').catch(() => null))?.dados;
    const { json, uso } = await escreverReplano(this.ia, this.modelos, {
      hoje,
      cliente: ctx.cliente,
      produtos: ctx.produtos,
      perfilEmpresa: ctx.perfilEmpresa,
      formatos: ctx.formatos,
      plano,
      mudou: texto1(mudou),
      livres,
      travadas,
      ganchosQueFuncionam: diag?.posts?.ganchos ?? [],
    });
    const r = remendosDoReplano(json, new Set(livres.map((p) => p.id)), new Date().toISOString());
    await this.salvarRemendo(customerId, completo.chave, ...r);
    await this.registrarCusto(customerId, 'replano', this.modelos.plano, uso);
    return { refeitos: r.length, pedido: null, radar: await this.radarCompleto(customerId) };
  }

  /** Escreve (ou ajusta, com instrução) o roteiro de uma pauta: na fila do computador ou pela API. */
  async roteiro(customerId: string, id: string, instrucao = '') {
    const pid = String(id ?? '').toUpperCase();
    const { pauta, chave } = await this.pautaAtual(customerId, pid);
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente não está ligado ao Estúdio.');
    const pedido = texto1(instrucao).slice(0, 1500);
    const m = await this.situacaoMotor();
    if (m.usa === 'computador') {
      const t = await this.trabalhos.pedir({
        customerId,
        slug: c.slug,
        acao: 'roteiro',
        params: { pasta: `${c.pasta}/postagens`, id: pid, base: chave, pauta, instrucao: pedido },
      });
      return { pedido: t, radar: await this.radarCompleto(customerId) };
    }
    if (m.usa !== 'api' || !this.ia) {
      throw new BadRequestException('Sem o computador do estúdio e sem a chave da API do Claude não dá para escrever o roteiro.');
    }
    const ctx = await this.contextoCliente(c);
    const diag = (await this.banco.coleta<Diagnostico>(customerId, 'diagnostico').catch(() => null))?.dados;
    const { roteiro, uso } = await escreverRoteiro(this.ia, this.modelos, {
      hoje: hojeBrasil(),
      cliente: ctx.cliente,
      produto: ctx.produtos.find((p) => p.slug === pauta.produto) ?? null,
      perfilEmpresa: ctx.perfilEmpresa,
      pauta,
      instrucao: pedido,
      ganchosQueFuncionam: diag?.posts?.ganchos ?? [],
    });
    const em = new Date().toISOString();
    await this.salvarRemendo(customerId, chave, remendoDoRoteiro(pid, em, roteiro, roteiro?.pauta));
    await this.registrarCusto(customerId, pedido ? 'ajuste' : 'roteiro', this.modelos.roteiro, uso);
    return { pedido: null, radar: await this.radarCompleto(customerId) };
  }

  // ── o cliente ──────────────────────────────────────────────────────────────

  /** Envia o plano da vez ao cliente (ou recolhe). As respostas ficam guardadas por versão do radar. */
  async enviarAoCliente(customerId: string, chaveEsperada: string, enviar: boolean) {
    const completo: any = await this.radarCompleto(customerId);
    if (!completo?.vinculado) throw new NotFoundException(completo?.motivo ?? 'Este cliente não está ligado ao Estúdio.');
    if (!completo.radar || !completo.chave) throw new NotFoundException('Este cliente ainda não tem plano da quinzena.');
    if (chaveEsperada && chaveEsperada !== completo.chave) throw new BadRequestException('O plano foi refeito enquanto você olhava. Recarregue a tela.');
    if (enviar) await this.banco.salvarColeta(customerId, 'radar-envio', { chave: completo.chave, em: new Date().toISOString() });
    else await this.banco.apagarColeta(customerId, 'radar-envio');
    return this.radarCompleto(customerId);
  }

  /**
   * O cliente aprova, pede ajuste ou recusa uma pauta do plano enviado (a equipe pode registrar o que ele
   * respondeu por fora). Aprovada: a pauta fica aprovada e, com o motor no computador, o roteiro entra
   * sozinho na fila (sem custo de API). Ajuste e recusa ficam para a equipe decidir.
   */
  async responder(
    customerId: string,
    id: string,
    d: { status: StatusAvaliacao; comentario?: string },
    quem: { admin: boolean; email: string | null },
  ): Promise<RespostaPauta> {
    const pid = String(id ?? '').toUpperCase();
    const { completo, pauta, chave } = await this.pautaAtual(customerId, pid);
    if (!quem.admin && !completo.envio) throw new ForbiddenException('Este plano ainda não foi enviado para você.');
    if (!quem.admin && pauta.status === 'descartada') throw new NotFoundException('Pauta não encontrada.');
    const comentario = texto1(d.comentario).slice(0, 2000);
    if (d.status === 'ajuste' && !comentario) throw new BadRequestException('Escreva o que precisa mudar.');
    const versao = versaoPauta(pauta);
    const salva = await this.banco.salvarAvaliacao({
      customerId,
      tipo: 'pauta',
      semana: chave,
      item: pid,
      status: d.status,
      comentario,
      autor: quem.admin ? 'equipe' : 'cliente',
      autorEmail: quem.email,
      versao,
    });
    if (d.status === 'aprovado') {
      if (pauta.status !== 'aprovada' && pauta.status !== 'produzida') {
        await this.salvarRemendo(customerId, chave, { id: pid, em: new Date().toISOString(), campos: { status: 'aprovada' } });
      }
      await this.roteiroAutomatico(customerId).catch((e) => this.logger.warn(`Roteiro automático (${customerId}): ${(e as Error).message}`));
    }
    return {
      status: salva.status,
      comentario: salva.comentario,
      autor: salva.autor,
      atualizadoEm: salva.atualizadoEm,
      desatualizada: false,
      etapa: etapaDaVersao(versao),
    };
  }

  /**
   * Escreve sozinho o roteiro da próxima pauta que o cliente aprovou, pela ordem do calendário. Só com o
   * motor no computador (sem custo de API) e um por vez: quando ele termina, o próximo entra na fila.
   */
  async roteiroAutomatico(customerId: string) {
    const m = await this.situacaoMotor();
    if (m.usa !== 'computador') return null;
    if (await this.banco.ocupado(customerId)) return null;
    const completo: any = await this.radarCompleto(customerId);
    if (!completo?.radar || !completo.chave) return null;
    const pedidos = (await this.banco.trabalhosDo(customerId, 80))
      .filter((t) => t.acao === 'roteiro' && t.params?.base === completo.chave)
      .map((t) => ({ id: String(t.params?.id ?? ''), criadoEm: t.criadoEm }));
    const id = proximaParaRoteiro(completo.radar.roteiros, completo.respostas, pedidos);
    if (!id) return null;
    return this.roteiro(customerId, id, '').catch(() => null);
  }

  /** Para a Visão geral: as respostas do cliente ao plano enviado (null = plano não enviado). */
  async contagemRespostas(customerId: string) {
    const completo: any = await this.radarCompleto(customerId);
    if (!completo?.radar || !completo.envio) return null;
    const r = { aguardando: 0, aprovados: 0, ajustes: 0, recusados: 0, ultimaResposta: null as string | null, enviadoEm: completo.envio.em as string };
    for (const p of completo.radar.roteiros as Pauta[]) {
      if (p.status === 'descartada') continue;
      const a: RespostaPauta | undefined = completo.respostas[p.id];
      if (!a || a.desatualizada) {
        r.aguardando++;
        continue;
      }
      if (a.status === 'aprovado') r.aprovados++;
      else if (a.status === 'ajuste') r.ajustes++;
      else r.recusados++;
      if (a.autor === 'cliente' && (!r.ultimaResposta || a.atualizadoEm > r.ultimaResposta)) r.ultimaResposta = a.atualizadoEm;
    }
    return r;
  }

  /**
   * Para o computador do estúdio (Criativos/scripts/radar-site.mjs): o plano como está no site, com o status
   * de cada pauta, as edições da equipe e a resposta do cliente. Vira postagens/radar-site.json.
   */
  async radarParaComputador(slug: string) {
    const s = texto1(slug);
    if (!SLUG.test(s)) throw new BadRequestException('Cliente inválido.');
    const { pastas } = await this.estudio.pastas();
    const pasta = pastas.find((p) => p.slug === s);
    if (!pasta?.ligadaA) throw new NotFoundException('Esta pasta do Estúdio não está ligada a nenhum cliente do site.');
    const completo: any = await this.radarCompleto(String(pasta.ligadaA));
    if (!completo?.radar || !completo.chave) return { slug: s, geradoEm: new Date().toISOString(), chave: null, pautas: [] };
    return {
      slug: s,
      geradoEm: new Date().toISOString(),
      chave: completo.chave,
      quinzena: completo.radar.quinzena ?? null,
      enviadoAoClienteEm: completo.envio?.em ?? null,
      pautas: (completo.radar.roteiros as Pauta[]).map((p) => {
        const r: RespostaPauta | undefined = completo.respostas[p.id];
        return {
          ...p,
          respostaDoCliente: r
            ? { status: r.status, comentario: r.comentario, em: r.atualizadoEm, quem: r.autor, desatualizada: r.desatualizada, etapa: r.etapa }
            : null,
        };
      }),
    };
  }
}

/** O plano no diagnostico.json do computador: os campos do plano + a origem ("equipe" = siga). */
const planoPlano = (r: { plano: PlanoSocial; origem: OrigemPlano } | null) => (r ? { ...r.plano, origem: r.origem } : null);

/** Um roteiro escrito pelo Claude vira remendo da pauta (os campos da pauta, no ajuste, também). */
export function remendoDoRoteiro(id: string, em: string, roteiro: any, pauta?: any): RemendoPauta {
  const campos: Record<string, unknown> = {};
  const r = roteiro && typeof roteiro === 'object' ? roteiro : {};
  for (const k of ['gancho', 'loop', 'duracao', 'partes', 'legenda', 'cta', 'hashtags', 'edicao', 'kit', 'visual']) if (r[k] != null && r[k] !== '') campos[k] = r[k];
  const p = pauta && typeof pauta === 'object' ? pauta : {};
  for (const k of ['titulo', 'ganchos', 'porque', 'formato', 'estilo', 'dia', 'hora']) if (p[k] != null && p[k] !== '' && !(Array.isArray(p[k]) && !p[k].length)) campos[k] = p[k];
  // Pauta que ganhou roteiro conta como aprovada (a equipe pediu o roteiro dela).
  return { id, em, campos: { ...campos, roteiroEm: em, status: 'aprovada' } };
}

/**
 * O que o cliente recebe: só o plano que a equipe enviou, sem as pautas descartadas e sem o que é da
 * equipe (custo de IA, motor, pedidos do computador, o porquê e a origem de cada ideia).
 */
export function paraCliente(completo: any) {
  const c = { ...completo, paraCliente: true };
  delete c.motor;
  delete c.pedidos;
  delete c.custos;
  delete c.automatico;
  delete c.ritmo;
  delete c.retorno;
  delete c.comando;
  delete c.diagnostico;
  delete c.numerosPerfis;
  delete c.perfisAcompanhados;
  delete c.comentarios;
  if (!c.radar) return c;
  if (!c.envio) return { ...c, radar: null, plano: null, respostas: {}, aguardandoEquipe: true };
  // O porquê e a origem da ideia ("padrão do @perfil") são da equipe.
  const roteiros = (c.radar.roteiros as Pauta[])
    .filter((p) => p.status !== 'descartada')
    .map((p) => ({ ...p, porque: '', fonte: '' }));
  const visiveis = new Set(roteiros.map((p) => p.id));
  // A pesquisa (de onde veio cada ideia) fica no Radar, que é só da equipe: o cliente recebe o plano, o
  // calendário, os artigos do blog e a análise do site e do Google Meu Negócio.
  const { relatorio: _r, pesquisa: _p, fontes: _f, concorrentes: _c, perguntas: _q, seguidores: _s, sementes: _m, emAlta: _a, novidades: _n, decisoes: _d, ...plano } = c.radar;
  return {
    ...c,
    radar: { ...plano, relatorio: null, pesquisa: [], fontes: [], concorrentes: [], perguntas: [], seguidores: null, sementes: [], emAlta: [], novidades: [], decisoes: [], roteiros },
    respostas: Object.fromEntries(Object.entries(c.respostas ?? {}).filter(([id]) => visiveis.has(id))),
  };
}
