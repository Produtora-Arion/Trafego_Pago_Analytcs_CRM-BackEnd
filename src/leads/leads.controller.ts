import { Controller, Get, Patch, Post, Delete, Param, Body, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { LeadsService, CreateLeadDto, UpdateLeadFieldsDto } from './leads.service';
import { Lead } from './lead.entity';
import { CrmStage } from '../crm-stages/crm-stage.entity';
import { GoogleAdsService } from '../google-ads/google-ads.service';
import { CrmStagesService } from '../crm-stages/crm-stages.service';
import { CrmBoardsService } from '../crm-stages/crm-boards.service';
import { WebhookConfigService } from '../webhook-config/webhook-config.service';
import { LossReasonsService } from '../loss-reasons/loss-reasons.service';
import { SupabaseAuthGuard, AuthUser } from '../auth/supabase-auth.guard';

@Controller('leads')
@UseGuards(SupabaseAuthGuard)
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly googleAds: GoogleAdsService,
    private readonly crmStages: CrmStagesService,
    private readonly crmBoards: CrmBoardsService,
    private readonly webhookConfig: WebhookConfigService,
    private readonly lossReasons: LossReasonsService,
  ) {}

  /** null para admin (acesso total), customerId do token para cliente */
  private tenant(req: any): string | null {
    const u = req.user as AuthUser | undefined;
    return u && u.role !== 'admin' ? u.customerId : null;
  }

  /**
   * Tenta enviar a conversão offline pro Google Ads e já grava o resultado no
   * lead (sucesso ou motivo da falha). Usado tanto no fluxo normal de marcar
   * "Ganho" quanto no reenvio manual depois de corrigir uma config.
   *
   * Nunca usa um valor emprestado de outra conta: se esta conta específica
   * não tem Conversion Action ID configurado (⚡ Webhook), nem tenta a API —
   * cada cliente só pode subir conversão pra sua própria conta Google Ads,
   * nunca pra ação de conversão de outro cliente por engano.
   */
  private async attemptGoogleUpload(
    lead: Lead,
    customerId: string,
  ): Promise<{ success: boolean; detail: string }> {
    const conversionActionId = await this.webhookConfig.getConversionActionId(customerId);
    if (!conversionActionId) {
      const detail = 'Conversion Action ID não configurado para esta conta — configure em ⚡ Webhook → Conversão do Google Ads.';
      await this.leads.markConversionUploadFailed(lead.id, detail);
      return { success: false, detail };
    }

    const { success, detail } = await this.googleAds.uploadOfflineConversion(
      customerId,
      lead.gclid,
      conversionActionId,
      lead.convertedAt,
      lead.conversionValue ?? 0,
      lead.phone,
      lead.email,
    );

    if (success) {
      await this.leads.markConversionUploaded(lead.id);
      return { success: true, detail: detail ?? 'Conversão enviada com sucesso.' };
    }

    // O detalhe bruto do erro (estrutura de conta, IDs internos do Google Ads)
    // já foi logado no servidor por uploadOfflineConversion — pro cliente final
    // (e pro que fica salvo/visível no card) só uma mensagem genérica, nunca a
    // resposta crua da API do Google.
    const genericDetail = 'Não foi possível registrar a conversão no Google Ads. Nossa equipe foi notificada.';
    await this.leads.markConversionUploadFailed(lead.id, genericDetail);
    return { success: false, detail: genericDetail };
  }

  /**
   * Envia uma conversão SECUNDÁRIA (formulário enviado / perdido) — mesmo
   * mecanismo do "Ganho" acima, mas melhor-esforço: nunca lança erro pro
   * chamador (não pode derrubar o fluxo principal de mover/perder um lead).
   * Grava o resultado nos campos formConversionUploadedAt/Error.
   */
  private async uploadSecondaryConversion(
    lead: Lead,
    customerId: string,
    conversionActionId: string | null,
  ): Promise<void> {
    if (!conversionActionId) {
      await this.leads.markFormConversionUploadFailed(lead.id, 'Conversion Action ID de Formulário Enviado não configurado nesta conta.');
      return;
    }
    if (!lead.gclid) {
      await this.leads.markFormConversionUploadFailed(lead.id, 'Lead sem gclid — não veio de um clique de anúncio rastreável.');
      return;
    }
    try {
      const result = await this.googleAds.uploadOfflineConversion(
        customerId,
        lead.gclid,
        conversionActionId,
        new Date(),
        0,
        lead.phone,
        lead.email,
      );
      if (result.success) {
        await this.leads.markFormConversionUploaded(lead.id);
      } else {
        // best-effort — nunca deve derrubar o fluxo principal (mover/perder um lead)
        console.error(`[uploadSecondaryConversion] Google recusou — lead #${lead.id}:`, result.detail);
        await this.leads.markFormConversionUploadFailed(lead.id, 'O Google recusou o envio — ver logs do servidor pro detalhe técnico.');
      }
    } catch (err) {
      // best-effort — nunca deve derrubar o fluxo principal (mover/perder um lead)
      console.error(`[uploadSecondaryConversion] falha ao subir conversão secundária — lead #${lead.id}:`, err);
      await this.leads.markFormConversionUploadFailed(lead.id, 'Erro de conexão ao enviar pro Google — ver logs do servidor.');
    }
  }

  /**
   * Dispara "Formulário Enviado" na primeira vez que o lead sai de "Novo
   * Lead" pra qualquer outra etapa — Em Atendimento, Negociação, Falta
   * Documento, Ganho, ou Perdido por motivo legítimo. Nunca repete pro mesmo
   * lead (guarda por formConversionUploadedAt/Error — se já tentou antes,
   * com sucesso ou não, não tenta de novo). `skip=true` é usado só pelo caso
   * "saiu direto de Novo Lead pra Perdido com motivo Fantasma/Desqualificado"
   * (ver lose()) — aí nunca foi um contato validado de verdade.
   */
  private async maybeUploadFormConversion(lead: Lead, skip = false): Promise<void> {
    if (skip) return;
    if (lead.formConversionUploadedAt || lead.formConversionUploadError) return;
    if (!lead.customerId) return;
    const formActionId = await this.webhookConfig.getFormSubmittedConversionActionId(lead.customerId);
    void this.uploadSecondaryConversion(lead, lead.customerId, formActionId);
  }

  /** Cliente sempre força o próprio customerId (nunca confia no query param); admin pode listar tudo ou filtrar. */
  @Get()
  async findAll(
    @Query('customerId') customerId: string | undefined,
    @Query('boardId') boardId: string | undefined,
    @Req() req: any,
  ) {
    const id = this.tenant(req) ?? customerId;
    return id && boardId ? this.leads.findAll(id, await this.crmBoards.chave(id, boardId)) : this.leads.findAll(id);
  }

  /**
   * Funil simples do mês: quantos leads (que chegaram naquele mês) estão
   * hoje em cada etapa. Inclui etapas com zero leads pra manter a forma do
   * funil sempre completa, na mesma ordem das colunas do Kanban. Sem boardId,
   * soma todos os CRMs do cliente e diz de qual CRM é cada etapa.
   */
  @Get('funnel')
  async getFunnel(
    @Query('customerId') customerId: string | undefined,
    @Query('month') month: string,
    @Query('boardId') boardId: string | undefined,
    @Req() req: any,
  ) {
    const effectiveCustomerId = this.tenant(req) ?? customerId;
    if (!effectiveCustomerId) throw new BadRequestException('customerId é obrigatório');
    if (!/^\d{4}-\d{2}$/.test(month || '')) throw new BadRequestException('month deve estar no formato YYYY-MM');

    const crm = boardId ? await this.crmBoards.chave(effectiveCustomerId, boardId) : undefined;
    const [stages, counts, boards] = await Promise.all([
      crm === undefined ? this.crmStages.findAllBoards(effectiveCustomerId) : this.crmStages.findAll(effectiveCustomerId, crm),
      this.leads.getMonthlyFunnel(effectiveCustomerId, month, crm),
      crm === undefined ? this.crmBoards.listar(effectiveCustomerId) : [],
    ]);
    const crmDaEtapa = (s: CrmStage) => boards.find((b) => (b.isMain ? null : b.id) === (s.boardId ?? null))?.name;

    const countMap = new Map(counts.map((c) => [c.stageId, c.count]));
    const total = counts.reduce((sum, c) => sum + c.count, 0);

    return {
      month,
      total,
      stages: stages.map((s) => ({ stageId: s.id, label: s.label, color: s.color, count: countMap.get(s.id) ?? 0, board: crmDaEtapa(s) })),
    };
  }

  /** Converte um período do Google Ads (LAST_7_DAYS, THIS_MONTH, CUSTOM:from:to) num intervalo de datas real. */
  private periodToRange(period: string): { from: Date; to: Date } {
    const to = new Date();
    if (period.startsWith('CUSTOM:')) {
      const [, from, toStr] = period.split(':');
      return { from: new Date(`${from}T00:00:00.000Z`), to: new Date(`${toStr}T23:59:59.999Z`) };
    }
    const days = period === 'THIS_MONTH' || period === 'LAST_MONTH'
      ? 31
      : Number(period.replace(/\D/g, '')) || 7;
    const from = new Date(to);
    from.setDate(from.getDate() - days);
    return { from, to };
  }

  /**
   * Cruza o desempenho de cada palavra-chave (dados do Google Ads) com os
   * leads REAIS do CRM daquele mesmo período — pra além do que o Google
   * reporta como "conversions" (que pode estar contando o sinal errado,
   * como descobrimos na conta da Patricia). Mostra, por keyword: quantos
   * leads de verdade ela trouxe, e marca como "fantasma" quem gastou sem
   * trazer nenhum.
   */
  @Get('keywords-real/:customerId')
  async getKeywordsReal(
    @Param('customerId') customerIdParam: string,
    @Query('campaignId') campaignId: string | undefined,
    @Query('period') period = 'LAST_30_DAYS',
    @Req() req: any,
  ) {
    const customerId = this.tenant(req) ?? customerIdParam;
    if (!customerId) throw new BadRequestException('customerId é obrigatório');

    const { from, to } = this.periodToRange(period);

    const [keywordRows, leadsComGclid] = await Promise.all([
      this.googleAds.getKeywordPerformance(customerId, campaignId, period),
      this.leads.findWithGclidInRange(customerId, from, to),
    ]);

    const brasiliaDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const keywordMap = await this.googleAds.resolveKeywordsForClicks(
      customerId,
      leadsComGclid.map((l) => ({ gclid: l.gclid, date: brasiliaDate(l.firstContactAt) })),
    );

    // Agrega "quantos leads reais" e "quantos viraram conversão de verdade"
    // por palavra-chave (texto + tipo de correspondência).
    const leadsPorKeyword = new Map<string, { leads: number; convertidos: number }>();
    let naoIdentificados = 0;
    for (const lead of leadsComGclid) {
      const kw = keywordMap.get(lead.gclid);
      if (!kw) { naoIdentificados++; continue; }
      const key = `${kw.texto}|${kw.tipo_correspondencia}`;
      const acc = leadsPorKeyword.get(key) ?? { leads: 0, convertidos: 0 };
      acc.leads++;
      if (lead.convertedAt) acc.convertidos++;
      leadsPorKeyword.set(key, acc);
    }

    const resultado = keywordRows.map((r) => {
      const key = `${r.palavra_chave}|${r.tipo_correspondencia}`;
      const agg = leadsPorKeyword.get(key);
      const leadsReais = agg?.leads ?? 0;
      const custoNumero = Number(r.custo.replace('R$', '').replace(',', '.').trim()) || 0;
      return {
        ...r,
        leads_reais: leadsReais,
        convertidos_reais: agg?.convertidos ?? 0,
        custo_por_lead_real: leadsReais > 0 ? `R$ ${(custoNumero / leadsReais).toFixed(2)}` : null,
        fantasma: custoNumero > 0 && leadsReais === 0,
      };
    });

    return {
      periodo: period,
      keywords: resultado,
      leads_nao_identificados: naoIdentificados,
    };
  }

  /** Cliente sempre força o próprio customerId (nunca confia no body); admin pode informar qualquer um.
   * "Formulário Enviado" NÃO dispara aqui — só chegar em "Novo Lead" não prova
   * nada ainda; dispara em maybeUploadFormConversion, na primeira vez que o
   * lead sai dessa etapa (ver updateStage/lose/convert abaixo). */
  @Post()
  async create(@Body() body: CreateLeadDto, @Req() req: any) {
    const tenantId = this.tenant(req);
    if (tenantId) body.customerId = tenantId;
    const { lead } = await this.leads.upsertFromWebhook(body);
    return lead;
  }

  @Delete(':id')
  deleteById(@Param('id') id: string, @Req() req: any) {
    return this.leads.deleteById(Number(id), this.tenant(req));
  }

  /** Edição manual dos campos do lead (contato, UTMs, valor da conversão etc.) no modal de rastreamento */
  @Patch(':id')
  updateFields(@Param('id') id: string, @Body() body: UpdateLeadFieldsDto, @Req() req: any) {
    return this.leads.updateFields(Number(id), body, this.tenant(req));
  }

  /** Substitui a lista inteira de lembretes do lead — máximo 3 */
  @Patch(':id/reminders')
  updateReminders(@Param('id') id: string, @Body('reminders') reminders: any[], @Req() req: any) {
    if (!Array.isArray(reminders) || reminders.length > 3) {
      throw new BadRequestException('Máximo de 3 lembretes por lead');
    }
    return this.leads.updateReminders(Number(id), JSON.stringify(reminders), this.tenant(req));
  }

  /**
   * Move o lead para outra etapa pelo ID (imutável) — nunca pelo nome.
   * findById() já garante que a etapa pertence ao tenant certo.
   */
  @Patch(':id/stage')
  async updateStage(@Param('id') id: string, @Body('stageId') stageId: number, @Req() req: any) {
    const tenantId = this.tenant(req);
    const stage = await this.crmStages.findById(Number(stageId), tenantId);
    const lead = await this.leads.updateStage(Number(id), stage.id, stage.label, tenantId);
    void this.maybeUploadFormConversion(lead);
    return lead;
  }

  /**
   * Move o lead pra etapa fixa "Perdido", exigindo um motivo pré-cadastrado
   * (ativo e do próprio tenant). findById()/findById() garantem que tanto a
   * etapa quanto o motivo pertencem ao cliente certo.
   */
  @Post(':id/lose')
  async lose(
    @Param('id') id: string,
    @Body('stageId') stageId: number,
    @Body('lossReasonId') lossReasonId: number,
    @Req() req: any,
  ) {
    const tenantId = this.tenant(req);
    if (!lossReasonId) throw new BadRequestException('lossReasonId é obrigatório');

    const stage = await this.crmStages.findById(Number(stageId), tenantId);
    if (stage.kind !== 'lost') throw new BadRequestException('A etapa informada não é a etapa fixa "Perdido"');

    const reason = await this.lossReasons.findById(Number(lossReasonId), tenantId);
    if (!reason.active) throw new BadRequestException('Este motivo está desativado — escolha outro');

    // Precisa da etapa de ANTES de mover, pra saber se saiu direto de "Novo
    // Lead" — único caso em que "Formulário Enviado" não deve disparar junto
    // com a perda (ver maybeUploadFormConversion abaixo).
    const leadAntes = await this.leads.findScoped(Number(id), tenantId);
    const ruim = reason.kind === 'fantasma' || reason.kind === 'desqualificado';
    let saiuDiretoDeNovoLead = false;
    if (ruim && leadAntes.customerId) {
      const entryStage = await this.crmStages.findEntryStage(leadAntes.customerId, stage.boardId ?? null);
      saiuDiretoDeNovoLead = !!entryStage && leadAntes.stageId === entryStage.id;
    }

    const lead = await this.leads.markLost(Number(id), stage.id, stage.label, reason.id, tenantId);

    // Conversão secundária "Lead Desqualificado" — só dispara quando o
    // motivo é um dos 2 fixos ("Fantasma" ou "Lead Desqualificado", ver
    // LossReasonsService). Um lead perdido por motivo de negócio legítimo
    // (preço, não se enquadra, documentação, não respondeu) é tráfego bom
    // que só não fechou — reportar isso ensinaria o algoritmo a evitar
    // tráfego de qualidade só porque a taxa de fechamento não é 100%.
    if (lead.customerId && ruim) {
      const lostActionId = await this.webhookConfig.getLostConversionActionId(lead.customerId);
      await this.uploadSecondaryConversion(lead, lead.customerId, lostActionId);
    }

    // "Formulário Enviado" dispara normalmente mesmo em perda — exceto quando
    // saiu direto de "Novo Lead" pra Fantasma/Desqualificado: nesse caso
    // nunca foi um contato validado de verdade, então não vira sinal nenhum.
    void this.maybeUploadFormConversion(lead, ruim && saiuDiretoDeNovoLead);

    return lead;
  }

  @Post(':id/convert')
  async convert(
    @Param('id') id: string,
    @Req() req: any,
    @Body('value') value: number,
    @Body('customerId') customerIdBody: string,
    @Body('stageId') stageId?: number,
  ) {
    const tenantId = this.tenant(req);
    // Cliente: sempre a própria conta (nunca confia no body). Admin: o que veio
    // no body. Sem fallback pra nenhuma outra conta — se faltar customerId
    // aqui, é erro de chamada, não motivo pra emprestar a conta de outro cliente.
    const customerId = tenantId || customerIdBody;
    if (!customerId) throw new BadRequestException('customerId é obrigatório');

    let stageLabel: string | undefined;
    let resolvedStageId: number | undefined;
    if (stageId) {
      const stage = await this.crmStages.findById(Number(stageId), tenantId);
      stageLabel = stage.label;
      resolvedStageId = stage.id;
    }

    // conversionActionId gravado no lead é só o registro histórico de qual
    // ação de conversão esta conta tinha configurada no momento da conversão
    // — o envio de verdade sempre resolve de novo em attemptGoogleUpload (nunca
    // usa esse valor direto, pra nunca ficar preso a uma config antiga/errada).
    const conversionActionId = await this.webhookConfig.getConversionActionId(customerId);
    const lead = await this.leads.markConverted(
      Number(id),
      value ?? 0,
      customerId,
      conversionActionId ?? '',
      tenantId,
      resolvedStageId,
      stageLabel,
    );

    // Fechar negócio também conta como "saiu de Novo Lead" — dispara se ainda não tinha.
    void this.maybeUploadFormConversion(lead);

    if (lead.gclid) {
      const { success, detail } = await this.attemptGoogleUpload(lead, customerId);
      return { ...lead, uploadSuccess: success, uploadDetail: detail, conversionUploadError: success ? null : detail };
    }

    return { ...lead, uploadSuccess: false, uploadDetail: 'Lead sem GCLID — não veio de anúncio rastreado' };
  }

  /**
   * Reenvia manualmente a conversão pro Google Ads — pra usar depois de
   * corrigir uma config que faltava (ex: Conversion Action ID) sem precisar
   * mover o lead de etapa de novo. Só faz sentido pra lead já convertido e
   * com GCLID; resolve a config da conta na hora, nunca usa a de outro cliente.
   */
  @Post(':id/retry-conversion')
  async retryConversion(@Param('id') id: string, @Req() req: any) {
    const tenantId = this.tenant(req);
    const lead = await this.leads.findScoped(Number(id), tenantId);

    if (!lead.gclid) throw new BadRequestException('Lead sem GCLID — não há conversão pra reenviar');
    if (!lead.convertedAt) throw new BadRequestException('Lead ainda não foi marcado como Ganho');
    if (!lead.customerId) throw new BadRequestException('Lead sem conta (customerId) associada');

    const { success, detail } = await this.attemptGoogleUpload(lead, lead.customerId);
    return { ...lead, uploadSuccess: success, uploadDetail: detail, conversionUploadError: success ? null : detail };
  }
}
