import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { CrmStagesService } from '../crm-stages/crm-stages.service';
import { CrmBoardsService } from '../crm-stages/crm-boards.service';
import { LeadsService } from '../leads/leads.service';
import { WebhookConfigService } from '../webhook-config/webhook-config.service';
import { CrmStage } from '../crm-stages/crm-stage.entity';
import { LeadMeta, PerguntaMeta, ehLeadDeTeste, mapearLead, variantesTelefone } from './meta-leads.util';

const GRAPH = 'https://graph.facebook.com/v20.0';
const MIN = 60_000;
const DIA = 24 * 60 * MIN;
/** A Meta só devolve leads de formulário instantâneo dos últimos 90 dias. */
const DIAS_META = 90;
/** Coluna criada quando o cliente não marcou nenhuma como "recebe leads novos". */
const ETAPA_FORMULARIO = { label: 'Novo Lead (Formulário)', color: '#0ea5e9' };

const TABELAS = [
  `create table if not exists meta_lead_imports (
     leadgen_id text primary key,
     customer_id text not null,
     form_id text,
     lead_id integer,
     criado_meta timestamptz not null,
     importado_em timestamptz not null default now())`,
  `create index if not exists meta_lead_imports_cliente on meta_lead_imports (customer_id, criado_meta desc)`,
  `alter table meta_lead_imports enable row level security`,
  `create table if not exists meta_lead_sync (
     customer_id text primary key,
     ok_ate timestamptz,
     ultima timestamptz not null,
     situacao text not null,
     detalhe text not null default '',
     formularios jsonb not null default '[]')`,
  `alter table meta_lead_sync enable row level security`,
  `create table if not exists meta_lead_etapas (
     customer_id text not null,
     board_id integer not null default 0,
     etapa_id integer not null,
     primary key (customer_id, board_id))`,
  `alter table meta_lead_etapas enable row level security`,
];

export type SituacaoSync = 'ok' | 'sem_token' | 'sem_permissao' | 'sem_pagina' | 'varias_paginas' | 'erro';

export interface ResultadoSync {
  situacao: SituacaoSync;
  detalhe: string;
  novos: number;
  atualizados: number;
  falhas: number;
}

const parado = (situacao: SituacaoSync, detalhe: string): ResultadoSync => ({ situacao, detalhe, novos: 0, atualizados: 0, falhas: 0 });

/**
 * Leads de formulário instantâneo (Meta Lead Ads) → CRM. A cada 5 minutos, para cada cliente com a
 * importação ligada em Conexões, lê os formulários da Página e cria no CRM os leads que ainda não entraram. Só funciona para
 * token com `leads_retrieval` e que enxergue uma única Página — é isso que garante que lead de um cliente
 * nunca caia no CRM de outro.
 */
@Injectable()
export class MetaLeadsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('MetaLeads');
  private readonly automatica: boolean;
  private readonly rodando = new Map<string, Promise<ResultadoSync>>();
  private preparo: Promise<void> | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    config: ConfigService,
    private readonly ds: DataSource,
    private readonly leads: LeadsService,
    private readonly crmStages: CrmStagesService,
    private readonly crmBoards: CrmBoardsService,
    private readonly webhookConfig: WebhookConfigService,
  ) {
    // Ligada no Render; em desenvolvimento só com META_LEADS_AUTOMATICO=true, pra não importar da máquina local.
    const flag = config.get<string>('META_LEADS_AUTOMATICO')?.trim().toLowerCase();
    this.automatica = process.env.SERVER_MODE === 'http'
      && (flag ? ['true', '1', 'sim'].includes(flag) : !!config.get<string>('RENDER'));
  }

  onApplicationBootstrap() {
    if (!this.automatica) return;
    this.logger.log('Importação de leads do formulário instantâneo ligada (a cada 5 minutos)');
    const primeira = setTimeout(() => void this.sincronizarTodos(), MIN);
    const periodica = setInterval(() => void this.sincronizarTodos(), 5 * MIN);
    primeira.unref?.();
    periodica.unref?.();
    this.timers = [primeira, periodica];
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearTimeout(t));
  }

  private async sincronizarTodos() {
    try {
      await this.pronto();
      for (const { customerId } of await this.webhookConfig.listMetaClients()) {
        if (!(await this.ligada(customerId))) continue;
        const r = await this.sincronizar(customerId);
        if (r.novos || r.atualizados || r.falhas) {
          this.logger.log(`${customerId}: ${r.novos} novo(s), ${r.atualizados} já existia(m), ${r.falhas} falha(s)`);
        }
      }
    } catch (e) {
      this.logger.warn(`Importação de leads falhou: ${(e as Error).message}`);
    }
  }

  /**
   * A rotina só cuida de quem já foi ligado em Conexões: alguém escolheu o CRM dos formulários ou clicou em
   * "Importar agora". Sem isso, os leads cairiam no CRM principal antes de alguém decidir para onde vão.
   */
  private async ligada(customerId: string): Promise<boolean> {
    const [linha] = await this.ds.query(
      `select (exists (select 1 from meta_lead_sync where customer_id = $1)
            or exists (select 1 from crm_board_links where customer_id = $1 and origem = 'meta_form')) as sim`, [customerId]);
    return linha.sim;
  }

  /** Importa agora para um cliente (se já estiver rodando, devolve a mesma rodada). */
  sincronizar(customerId: string): Promise<ResultadoSync> {
    const atual = this.rodando.get(customerId);
    if (atual) return atual;
    const p = this.executar(customerId).finally(() => this.rodando.delete(customerId));
    this.rodando.set(customerId, p);
    return p;
  }

  /** Como está a importação deste cliente (para a tela de Conexões). */
  async situacao(customerId: string) {
    await this.pronto();
    const [sync] = await this.ds.query(
      `select situacao, detalhe, ultima, formularios from meta_lead_sync where customer_id = $1`, [customerId]);
    const [total] = await this.ds.query(
      `select count(*)::int as total, max(criado_meta) as ultimo_lead from meta_lead_imports
        where customer_id = $1 and lead_id is not null`, [customerId]);
    return {
      situacao: (sync?.situacao as SituacaoSync) ?? null,
      detalhe: sync?.detalhe ?? '',
      formularios: (sync?.formularios ?? []) as { id: string; nome: string; ativo: boolean }[],
      ultimaVerificacao: sync?.ultima ? new Date(sync.ultima).toISOString() : null,
      total: total?.total ?? 0,
      ultimoLead: total?.ultimo_lead ? new Date(total.ultimo_lead).toISOString() : null,
    };
  }

  private async executar(customerId: string): Promise<ResultadoSync> {
    await this.pronto();
    const inicio = new Date();
    let r: ResultadoSync;
    try {
      r = await this.importar(customerId);
    } catch (e) {
      r = parado('erro', (e as Error).message.slice(0, 500));
      this.logger.warn(`${customerId}: ${r.detalhe}`);
    }
    // Só avança a janela quando tudo entrou; com falha, a próxima rodada relê o mesmo período.
    const okAte = r.situacao === 'ok' && r.falhas === 0 ? inicio : null;
    await this.ds.query(
      `insert into meta_lead_sync (customer_id, ok_ate, ultima, situacao, detalhe) values ($1, $2, now(), $3, $4)
       on conflict (customer_id) do update set ok_ate = coalesce(excluded.ok_ate, meta_lead_sync.ok_ate),
         ultima = now(), situacao = excluded.situacao, detalhe = excluded.detalhe`,
      [customerId, okAte, r.situacao, r.detalhe],
    );
    return r;
  }

  private async importar(customerId: string): Promise<ResultadoSync> {
    const { accessToken } = await this.webhookConfig.getMetaConfig(customerId);
    if (!accessToken) return parado('sem_token', 'Cliente sem token da Meta em Conexões.');

    const permissoes = await this.listar<{ permission: string; status: string }>('/me/permissions', accessToken);
    if (!permissoes.some((p) => p.permission === 'leads_retrieval' && p.status === 'granted')) {
      return parado('sem_permissao', 'O token não tem a permissão leads_retrieval.');
    }
    const paginas = await this.listar<{ id: string; access_token?: string }>('/me/accounts', accessToken, { fields: 'id,access_token' });
    if (!paginas.length) return parado('sem_pagina', 'O usuário do sistema não tem acesso à Página do cliente.');
    if (paginas.length > 1) {
      return parado('varias_paginas', `O token enxerga ${paginas.length} Páginas. Deixe o usuário do sistema só com a Página deste cliente.`);
    }
    const tokenPagina = paginas[0].access_token ?? accessToken;

    const desde = await this.desde(customerId);
    const formularios = await this.listar<{ id: string; name?: string; status?: string; questions?: PerguntaMeta[] }>(
      `/${paginas[0].id}/leadgen_forms`, tokenPagina, { fields: 'id,name,status,questions{key,label,type}' });
    // A tela de Conexões mostra esta lista para escolher o CRM de cada formulário.
    await this.ds.query(
      `insert into meta_lead_sync (customer_id, ultima, situacao, formularios) values ($1, now(), 'ok', $2)
       on conflict (customer_id) do update set formularios = excluded.formularios`,
      [customerId, JSON.stringify(formularios.map((f) => ({ id: f.id, nome: f.name ?? f.id, ativo: f.status === 'ACTIVE' })))]);

    const r: ResultadoSync = { situacao: 'ok', detalhe: '', novos: 0, atualizados: 0, falhas: 0 };
    let semContato = 0;
    for (const formulario of formularios) {
      let etapa: CrmStage | null = null;
      const leads = await this.listar<LeadMeta>(`/${formulario.id}/leads`, tokenPagina, {
        fields: 'id,created_time,ad_name,adset_name,campaign_id,campaign_name,platform,is_organic,field_data',
        filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(desde.getTime() / 1000) }]),
      });
      for (const bruto of leads) {
        if (ehLeadDeTeste(bruto)) continue;
        const m = mapearLead(bruto, formulario.questions ?? [], formulario.name);
        if (!m.phone && !m.email) { semContato += 1; continue; }
        if (!(await this.reservar(customerId, formulario.id, bruto))) continue;
        try {
          etapa ??= await this.etapaDeEntrada(customerId, await this.crmBoards.destino(customerId, 'meta_form', formulario.id));
          if (m.phone) m.phone = (await this.leads.telefoneExistente(customerId, etapa.id, variantesTelefone(m.phone))) ?? m.phone;
          const { extras, ...campos } = m;
          const { lead, isNew } = await this.leads.upsertFromWebhook(
            { customerId, status: etapa.label, stageId: etapa.id, ...campos, extraData: JSON.stringify(extras) },
            { firstContactAt: new Date(bruto.created_time) },
          );
          if (!isNew) await this.leads.completarExtras(lead, extras);
          await this.ds.query(`update meta_lead_imports set lead_id = $2 where leadgen_id = $1`, [bruto.id, lead.id]);
          if (isNew) r.novos += 1; else r.atualizados += 1;
        } catch (e) {
          r.falhas += 1;
          this.logger.error(`${customerId}: lead ${bruto.id} não entrou — ${(e as Error).message}`);
          await this.ds.query(`delete from meta_lead_imports where leadgen_id = $1 and lead_id is null`, [bruto.id]).catch(() => undefined);
        }
      }
    }
    r.detalhe = `${formularios.length} formulário(s)`
      + (r.falhas ? `; ${r.falhas} lead(s) com erro, tentando de novo` : '')
      + (semContato ? `; ${semContato} sem telefone nem e-mail` : '');
    return r;
  }

  /**
   * Coluna onde o lead entra, no CRM ligado ao formulário: a marcada como "recebe leads novos"; sem marcação, a coluna própria do
   * formulário (guardada pelo id, pra renomear no board não criar outra). Nunca cai na primeira coluna
   * por acaso — no CRM da Fabi ela é da Hotmart.
   */
  private async etapaDeEntrada(customerId: string, crm: number | null): Promise<CrmStage> {
    const etapas = await this.crmStages.findAll(customerId, crm);
    const marcada = etapas.find((e) => e.isEntryStage);
    if (marcada) return marcada;
    const [propria] = await this.ds.query(
      `select etapa_id from meta_lead_etapas where customer_id = $1 and board_id = $2`, [customerId, crm ?? 0]);
    const guardada = etapas.find((e) => e.id === propria?.etapa_id) ?? etapas.find((e) => e.label === ETAPA_FORMULARIO.label);
    const etapa = guardada ?? await this.crmStages.createFirst(customerId, ETAPA_FORMULARIO.label, ETAPA_FORMULARIO.color, crm);
    await this.ds.query(
      `insert into meta_lead_etapas (customer_id, board_id, etapa_id) values ($1, $2, $3)
       on conflict (customer_id, board_id) do update set etapa_id = excluded.etapa_id`,
      [customerId, crm ?? 0, etapa.id],
    );
    return etapa;
  }

  /** Início do período a reler: um dia antes da última rodada completa, ou os 90 dias que a Meta guarda. */
  private async desde(customerId: string): Promise<Date> {
    const [linha] = await this.ds.query(`select ok_ate from meta_lead_sync where customer_id = $1`, [customerId]);
    return linha?.ok_ate ? new Date(new Date(linha.ok_ate).getTime() - DIA) : new Date(Date.now() - DIAS_META * DIA);
  }

  /**
   * Marca o lead como "em importação" antes de criar, pra duas instâncias no ar (durante um deploy) nunca
   * criarem o mesmo lead. Reserva sem lead há mais de 10 minutos é de uma rodada que caiu: pode retomar.
   */
  private async reservar(customerId: string, formId: string, lead: LeadMeta): Promise<boolean> {
    const linhas = await this.ds.query(
      `insert into meta_lead_imports (leadgen_id, customer_id, form_id, criado_meta) values ($1, $2, $3, $4)
       on conflict (leadgen_id) do update set importado_em = now()
         where meta_lead_imports.lead_id is null and meta_lead_imports.importado_em < now() - interval '10 minutes'
       returning leadgen_id`,
      [lead.id, customerId, formId, new Date(lead.created_time)],
    );
    return linhas.length > 0;
  }

  /** Cria as tabelas na primeira vez (idempotente). */
  private pronto(): Promise<void> {
    if (!this.preparo) {
      this.preparo = (async () => { for (const sql of TABELAS) await this.ds.query(sql); })();
      this.preparo.catch(() => { this.preparo = null; });
    }
    return this.preparo;
  }

  /** Lê uma lista da Graph API, seguindo as páginas. Nunca loga a URL: o `next` da Meta leva o token. */
  private async listar<T>(caminho: string, token: string, params: Record<string, string> = {}): Promise<T[]> {
    const url = new URL(GRAPH + caminho);
    url.searchParams.set('access_token', token);
    url.searchParams.set('limit', '100');
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    const itens: T[] = [];
    let proxima: string | undefined = url.toString();
    for (let pagina = 0; proxima && pagina < 50; pagina += 1) {
      const res = await fetch(proxima, { signal: AbortSignal.timeout(30_000) });
      const json = (await res.json()) as { data?: T[]; paging?: { next?: string }; error?: { message: string } };
      if (json.error) throw new Error(`Meta (${caminho.split('?')[0]}): ${json.error.message}`);
      itens.push(...(json.data ?? []));
      proxima = json.paging?.next;
    }
    return itens;
  }
}
