import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { TrackedUrl } from './tracked-url.entity';
import { TrackedUrlAccessEvent } from './tracked-url-access-event.entity';
import { TrackedUrlButtonEvent } from './tracked-url-button-event.entity';
import { TrackedUrlFormSubmission } from './tracked-url-form-submission.entity';
import { UpdateTrackedUrlDto } from './tracked-urls.dto';

const MAX_VISITOR_ID_LEN = 100;
const MAX_UTM_LEN = 150;
const MAX_LABEL_LEN = 80;
const MAX_HREF_LEN = 500;
const MAX_FORM_DATA_LEN = 10_000;
const DIRECT_LABEL = '(direto)';
const NO_CAMPAIGN_LABEL = '(sem campanha)';
const DEFAULT_BUTTON_LABEL = 'clique';

function todayBrasilia(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

function removeAccents(str: string): string {
  return Array.from(str).map(c => {
    const code = c.charCodeAt(0);
    if ((code >= 0xC0 && code <= 0xC5) || (code >= 0xE0 && code <= 0xE5)) return 'a';
    if ((code >= 0xC8 && code <= 0xCB) || (code >= 0xE8 && code <= 0xEB)) return 'e';
    if ((code >= 0xCC && code <= 0xCF) || (code >= 0xEC && code <= 0xEF)) return 'i';
    if ((code >= 0xD2 && code <= 0xD6) || (code >= 0xF2 && code <= 0xF6)) return 'o';
    if ((code >= 0xD9 && code <= 0xDC) || (code >= 0xF9 && code <= 0xFC)) return 'u';
    if (code === 0xC7 || code === 0xE7) return 'c';
    if (code === 0xD1 || code === 0xF1) return 'n';
    return c;
  }).join('');
}

/**
 * Alguns links de anúncio chegam com a UTM codificada duas vezes (ex: o texto já
 * veio com "%7C"/"%20" e foi codificado de novo ao montar a URL final do anúncio).
 * O `URLSearchParams` do pixel só desfaz UMA camada, então sobra "%7C"/"%2F"/"+"
 * literal no valor — decodifica de novo aqui (até 3 camadas, parando se não mudar
 * mais ou se a sequência não for percent-encoding válido) pra nunca gravar esses
 * resíduos no banco.
 */
function decodeResidual(v: string): string {
  let out = v;
  for (let i = 0; i < 3; i++) {
    if (!/%[0-9A-Fa-f]{2}/.test(out)) break;
    try {
      const next = decodeURIComponent(out);
      if (next === out) break;
      out = next;
    } catch {
      break;
    }
  }
  return out;
}

function cleanUtm(v?: string): string | null {
  const t = v ? decodeResidual(v).trim().slice(0, MAX_UTM_LEN) : undefined;
  return t ? t : null;
}

function titleCase(s: string): string {
  return s.replace(/\b\w/g, c => c.toUpperCase());
}

/** Classifica pra onde um clique leva de verdade, a partir do href capturado
 * pelo pixel e do domínio do site cadastrado. Ver comentário no tipo ClickDestination.
 * Não presume que todo link externo é "venda" (pode ser WhatsApp, Instagram etc.) —
 * só distingue "saiu do site" de "ficou na mesma página/site", que já resolve a
 * confusão de botão-âncora sendo contado igual a botão-de-compra. */
function classifyDestination(href: string | null, siteHostname: string | null): ClickDestination {
  if (!href) return 'desconhecido';
  try {
    const target = new URL(href).hostname.replace(/^www\./, '');
    if (!siteHostname) return target ? 'externo' : 'mesma-pagina';
    return target === siteHostname ? 'mesma-pagina' : 'externo';
  } catch {
    return 'mesma-pagina'; // href relativo/âncora que não parseou como URL absoluta — mesmo domínio
  }
}

export type TrackedUrlWithTotals = TrackedUrl & {
  totalAccess: number;
  totalUnique: number;
  totalClick: number;
  totalView: number;
  totalForm: number;
};

export type TrackedUrlMetricDay = {
  date: string;
  accessCount: number;
  uniqueCount: number;
};

export type TrackedUrlUtmRow = {
  source: string;
  medium: string;
  campaign: string;
  content: string | null;
  term: string | null;
  totalAccess: number;
  uniqueAccess: number;
};

export type TrackedUrlUtmDayRow = {
  date: string;
  source: string;
  totalAccess: number;
};

/**
 * Onde um clique leva de verdade, classificado a partir do href capturado:
 * - 'externo'      → sai do site (outro domínio — ex: checkout da Hotmart, WhatsApp, Instagram)
 * - 'mesma-pagina' → fica no mesmo site (ex: "#comprar" rolando a própria página)
 * - 'desconhecido' → clique registrado antes dessa captura existir, sem href salvo
 */
export type ClickDestination = 'externo' | 'mesma-pagina' | 'desconhecido';

export type TrackedUrlClickRow = {
  label: string;
  totalClick: number;
  /** Destino mais frequente desse botão no período — undefined se a URL do site não estiver cadastrada. */
  destination?: ClickDestination;
};

/** Um par (botão, visitante) — base pro front montar a união de "pessoas únicas
 * que clicaram em qualquer um dos botões selecionados", sem repetir quem clicou
 * em mais de um. Cada par aparece só uma vez, mesmo com vários cliques. */
export type TrackedUrlClickVisitorRow = {
  label: string;
  visitorId: string;
};

export type TrackedUrlClickDayRow = {
  date: string;
  label: string;
  totalClick: number;
};

export type TrackedUrlViewRow = {
  label: string;
  totalView: number;
  uniqueView: number;
};

export type TrackedUrlViewMetricDay = {
  date: string;
  viewCount: number;
  uniqueViewCount: number;
};

/** Cliques ou visualizações agrupados por UTM (não por botão) — pra saber qual
 * campanha/anúncio está gerando mais clique ou mais visualização de botão. */
export type TrackedUrlButtonUtmRow = {
  source: string;
  medium: string;
  campaign: string;
  content: string | null;
  term: string | null;
  total: number;
  unique: number;
};

/** Pessoas únicas em cada estágio, no período — não é soma de dias (uma mesma
 * pessoa que volta em dias diferentes conta uma vez só). Base pro funil. */
export type TrackedUrlFunnel = {
  accessUnique: number;
  viewUnique: number;
  clickUnique: number;
};

/** Uma célula do cruzamento botão × origem — quantos clique/view daquele botão
 * vieram de cada UTM (fonte normalizada, igual ao gráfico de acesso por dia). */
export type TrackedUrlButtonMatrixCell = {
  label: string;
  source: string;
  total: number;
};

/** Quantas vezes (e quantas pessoas únicas) rolaram a página até esse marco de
 * profundidade (25/50/75/95%) — base do funil de rolagem. */
export type TrackedUrlScrollRow = {
  depth: number;
  total: number;
  unique: number;
};

@Injectable()
export class TrackedUrlsService {
  constructor(
    @InjectRepository(TrackedUrl)
    private readonly repo: Repository<TrackedUrl>,
    @InjectRepository(TrackedUrlAccessEvent)
    private readonly accessRepo: Repository<TrackedUrlAccessEvent>,
    @InjectRepository(TrackedUrlButtonEvent)
    private readonly buttonRepo: Repository<TrackedUrlButtonEvent>,
    @InjectRepository(TrackedUrlFormSubmission)
    private readonly submissionRepo: Repository<TrackedUrlFormSubmission>,
  ) {}

  private generateSlug(name: string): string {
    const sanitized = removeAccents(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const code = randomBytes(4).toString('hex');
    return sanitized ? `${sanitized}-${code}` : `url-${code}`;
  }

  async create(name: string, url: string, customerId?: string): Promise<TrackedUrl> {
    const entry = this.repo.create({ name, url, slug: this.generateSlug(name), customerId: customerId || undefined });
    return this.repo.save(entry);
  }

  /** Ignora querystring/hash e barra final/protocolo — usado pra achar a URL
   * cadastrada de uma conta a partir da landingPage que o lead informou, sem
   * que um "?utm_source=..." diferente quebre o match. */
  private normalizeUrl(url: string): string {
    try {
      const u = new URL(url);
      return `${u.hostname.replace(/^www\./, '')}${u.pathname}`.replace(/\/+$/, '').toLowerCase();
    } catch {
      return url.trim().toLowerCase();
    }
  }

  /** URL cadastrada e ativa dessa conta cuja URL bate (ignorando querystring)
   * com a landingPage recebida — null se a conta não tem URL cadastrada ou
   * nenhuma bate. */
  private async findActiveByCustomerAndUrl(customerId: string, landingPage: string): Promise<TrackedUrl | null> {
    const target = this.normalizeUrl(landingPage);
    const candidates = await this.repo.find({ where: { customerId, active: true } });
    return candidates.find((c) => this.normalizeUrl(c.url) === target) ?? null;
  }

  /**
   * Chamado pelo webhook de lead real (LeadWebhookController) — só grava
   * "formulário enviado" quando o lead de fato chegou no CRM, diferente do
   * clique do pixel (que dispara mesmo se o envio falhar). Nunca lança erro:
   * se a conta não tiver URL cadastrada, ou nada bater, simplesmente não grava
   * nada — jamais pode derrubar a criação do lead em si.
   */
  async recordFormFromLead(customerId: string, landingPage: string | undefined, data: unknown): Promise<void> {
    if (!customerId || !landingPage) return;
    try {
      const entry = await this.findActiveByCustomerAndUrl(customerId, landingPage);
      if (!entry) return;
      await this.saveSubmission(entry.id, data);
    } catch {
      // melhor esforço — nunca deve afetar o fluxo do webhook de lead
    }
  }

  async findAll(customerId?: string): Promise<TrackedUrlWithTotals[]> {
    const urls = await this.repo.find({
      where: customerId ? { customerId } : {},
      order: { createdAt: 'DESC' },
    });
    if (urls.length === 0) return [];

    const [access, clicks, views, forms] = await Promise.all([
      this.accessRepo
        .createQueryBuilder('a')
        .select('a.trackedUrlId', 'trackedUrlId')
        .addSelect('COUNT(*)', 'totalAccess')
        .addSelect('COUNT(DISTINCT a.visitorId)', 'totalUnique')
        .groupBy('a.trackedUrlId')
        .getRawMany(),
      this.buttonRepo
        .createQueryBuilder('b')
        .select('b.trackedUrlId', 'trackedUrlId')
        .addSelect('COUNT(*)', 'totalClick')
        .where(`b.type = 'click'`)
        .groupBy('b.trackedUrlId')
        .getRawMany(),
      this.buttonRepo
        .createQueryBuilder('b')
        .select('b.trackedUrlId', 'trackedUrlId')
        .addSelect('COUNT(*)', 'totalView')
        .where(`b.type = 'view'`)
        .groupBy('b.trackedUrlId')
        .getRawMany(),
      this.submissionRepo
        .createQueryBuilder('s')
        .select('s.trackedUrlId', 'trackedUrlId')
        .addSelect('COUNT(*)', 'totalForm')
        .groupBy('s.trackedUrlId')
        .getRawMany(),
    ]);
    const aMap = new Map(access.map(r => [Number(r.trackedUrlId), r]));
    const cMap = new Map(clicks.map(r => [Number(r.trackedUrlId), r]));
    const vMap = new Map(views.map(r => [Number(r.trackedUrlId), r]));
    const fMap = new Map(forms.map(r => [Number(r.trackedUrlId), r]));

    return urls.map(u => ({
      ...u,
      totalAccess: Number(aMap.get(u.id)?.totalAccess ?? 0),
      totalUnique: Number(aMap.get(u.id)?.totalUnique ?? 0),
      totalClick: Number(cMap.get(u.id)?.totalClick ?? 0),
      totalView: Number(vMap.get(u.id)?.totalView ?? 0),
      totalForm: Number(fMap.get(u.id)?.totalForm ?? 0),
    }));
  }

  async update(id: number, patch: UpdateTrackedUrlDto): Promise<TrackedUrl> {
    const entry = await this.repo.findOne({ where: { id } });
    if (!entry) throw new NotFoundException('URL não encontrada');
    Object.assign(entry, patch);
    return this.repo.save(entry);
  }

  async delete(id: number): Promise<{ success: boolean }> {
    await this.accessRepo.delete({ trackedUrlId: id });
    await this.buttonRepo.delete({ trackedUrlId: id });
    await this.submissionRepo.delete({ trackedUrlId: id });
    await this.repo.delete({ id });
    return { success: true };
  }

  private async findActiveBySlug(slug: string): Promise<TrackedUrl | null> {
    return this.repo.findOne({ where: { slug, active: true } });
  }

  /** Pageview — grava um evento por acesso (não dedupa na escrita; "único" é calculado na leitura). */
  async recordAccess(
    slug: string,
    visitorId: string | undefined,
    utmSource?: string,
    utmMedium?: string,
    utmCampaign?: string,
    utmContent?: string,
    utmTerm?: string,
  ): Promise<boolean> {
    const entry = await this.findActiveBySlug(slug);
    if (!entry) return false;

    const vid = visitorId?.trim().slice(0, MAX_VISITOR_ID_LEN) || 'sem-id';
    const event = this.accessRepo.create({
      trackedUrlId: entry.id,
      date: todayBrasilia(),
      visitorId: vid,
      utmSource: cleanUtm(utmSource),
      utmMedium: cleanUtm(utmMedium),
      utmCampaign: cleanUtm(utmCampaign),
      utmContent: cleanUtm(utmContent),
      utmTerm: cleanUtm(utmTerm),
    });
    await this.accessRepo.save(event);
    return true;
  }

  /** Clique num botão/CTA — label identifica QUAL botão (ex: "whatsapp", "agendar"). */
  async recordClick(
    slug: string, label?: string, visitorId?: string, pos?: string,
    utmSource?: string, utmMedium?: string, utmCampaign?: string, href?: string,
    utmContent?: string, utmTerm?: string,
  ): Promise<boolean> {
    return this.recordButtonEvent(slug, 'click', label, visitorId, pos, utmSource, utmMedium, utmCampaign, href, utmContent, utmTerm);
  }

  /** Botão apareceu na tela da pessoa (impressão) — mesmo label/visitorId do clique, pra dar CTR e único. */
  async recordView(
    slug: string, label?: string, visitorId?: string, pos?: string,
    utmSource?: string, utmMedium?: string, utmCampaign?: string,
    utmContent?: string, utmTerm?: string,
  ): Promise<boolean> {
    return this.recordButtonEvent(slug, 'view', label, visitorId, pos, utmSource, utmMedium, utmCampaign, undefined, utmContent, utmTerm);
  }

  /**
   * A pessoa rolou até X% da página (25/50/75/95) — reaproveita a mesma tabela de
   * evento de botão (o "label" vira a profundidade, ex: "25"). Cada marco dispara
   * só uma vez por carregamento de página, então quem chega em 95% também gerou os
   * eventos de 25/50/75 — dá pra contar único por marco e montar um funil de rolagem.
   */
  async recordScroll(
    slug: string, depth: number, visitorId?: string,
    utmSource?: string, utmMedium?: string, utmCampaign?: string,
    utmContent?: string, utmTerm?: string,
  ): Promise<boolean> {
    const safeDepth = Number.isFinite(depth) ? Math.max(0, Math.min(100, Math.round(depth))) : 0;
    return this.recordButtonEvent(slug, 'scroll', String(safeDepth), visitorId, undefined, utmSource, utmMedium, utmCampaign, undefined, utmContent, utmTerm);
  }

  private async recordButtonEvent(
    slug: string, type: 'click' | 'view' | 'scroll', label?: string, visitorId?: string, pos?: string,
    utmSource?: string, utmMedium?: string, utmCampaign?: string, href?: string,
    utmContent?: string, utmTerm?: string,
  ): Promise<boolean> {
    const entry = await this.findActiveBySlug(slug);
    if (!entry) return false;

    const cleanLabel = label?.trim().slice(0, MAX_LABEL_LEN) || DEFAULT_BUTTON_LABEL;
    const vid = visitorId?.trim().slice(0, MAX_VISITOR_ID_LEN) || 'sem-id';
    const posNum = pos !== undefined && pos !== '' && Number.isFinite(Number(pos))
      ? Math.max(0, Math.min(9999, Math.trunc(Number(pos))))
      : null;
    const event = this.buttonRepo.create({
      trackedUrlId: entry.id,
      date: todayBrasilia(),
      label: cleanLabel,
      type,
      visitorId: vid,
      pos: posNum,
      utmSource: cleanUtm(utmSource),
      utmMedium: cleanUtm(utmMedium),
      utmCampaign: cleanUtm(utmCampaign),
      utmContent: cleanUtm(utmContent),
      utmTerm: cleanUtm(utmTerm),
      href: href?.trim().slice(0, MAX_HREF_LEN) || null,
    });
    await this.buttonRepo.save(event);
    return true;
  }

  /** Salva o formulário enviado — guarda os dados brutos (respeitando um limite de tamanho). */
  async recordForm(slug: string, data: unknown): Promise<boolean> {
    const entry = await this.findActiveBySlug(slug);
    if (!entry) return false;
    await this.saveSubmission(entry.id, data);
    return true;
  }

  private async saveSubmission(trackedUrlId: number, data: unknown): Promise<void> {
    const safeData = data && typeof data === 'object' ? data : {};
    const json = JSON.stringify(safeData).slice(0, MAX_FORM_DATA_LEN);
    const submission = this.submissionRepo.create({
      trackedUrlId,
      date: todayBrasilia(),
      data: json,
    });
    await this.submissionRepo.save(submission);
  }

  async getMetrics(id: number, from?: string, to?: string): Promise<TrackedUrlMetricDay[]> {
    const qb = this.accessRepo
      .createQueryBuilder('a')
      .select('a.date', 'date')
      .addSelect('COUNT(*)', 'total')
      .addSelect('COUNT(DISTINCT a.visitorId)', 'unique')
      .where('a.trackedUrlId = :id', { id })
      .groupBy('a.date')
      .orderBy('a.date', 'ASC');
    if (from) qb.andWhere('a.date >= :from', { from });
    if (to) qb.andWhere('a.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({ date: r.date, accessCount: Number(r.total), uniqueCount: Number(r.unique) }));
  }

  /** Breakdown de acessos por UTM (source/medium/campaign) — total e único, no período. */
  async getUtmBreakdown(id: number, from?: string, to?: string): Promise<TrackedUrlUtmRow[]> {
    const qb = this.accessRepo
      .createQueryBuilder('a')
      .select('a.utmSource', 'source')
      .addSelect('a.utmMedium', 'medium')
      .addSelect('a.utmCampaign', 'campaign')
      .addSelect('a.utmContent', 'content')
      .addSelect('a.utmTerm', 'term')
      .addSelect('COUNT(*)', 'totalAccess')
      .addSelect('COUNT(DISTINCT a.visitorId)', 'uniqueAccess')
      .where('a.trackedUrlId = :id', { id })
      .groupBy('a.utmSource')
      .addGroupBy('a.utmMedium')
      .addGroupBy('a.utmCampaign')
      .addGroupBy('a.utmContent')
      .addGroupBy('a.utmTerm')
      .orderBy('"totalAccess"', 'DESC');
    if (from) qb.andWhere('a.date >= :from', { from });
    if (to) qb.andWhere('a.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({
      source: r.source ?? DIRECT_LABEL,
      medium: r.medium ?? DIRECT_LABEL,
      campaign: r.campaign ?? DIRECT_LABEL,
      content: r.content ?? null,
      term: r.term ?? null,
      totalAccess: Number(r.totalAccess),
      uniqueAccess: Number(r.uniqueAccess),
    }));
  }

  /**
   * Acessos por dia, quebrado por origem — pra ver se são os anúncios (UTM) que estão
   * trazendo acesso ou se é tráfego direto. Agrupa por origem normalizada (minúsculo/sem
   * espaço nas pontas) pra não espalhar "Google"/"google"/"Googlee" em fatias separadas.
   */
  async getUtmBreakdownByDay(id: number, from?: string, to?: string): Promise<TrackedUrlUtmDayRow[]> {
    const qb = this.accessRepo
      .createQueryBuilder('a')
      .select('a.date', 'date')
      .addSelect(`LOWER(TRIM(COALESCE(a."utmSource", '${DIRECT_LABEL}')))`, 'sourceKey')
      .addSelect('COUNT(*)', 'totalAccess')
      .where('a.trackedUrlId = :id', { id })
      .groupBy('a.date')
      .addGroupBy('"sourceKey"')
      .orderBy('a.date', 'ASC');
    if (from) qb.andWhere('a.date >= :from', { from });
    if (to) qb.andWhere('a.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({
      date: r.date,
      source: r.sourceKey === DIRECT_LABEL ? DIRECT_LABEL : titleCase(r.sourceKey),
      totalAccess: Number(r.totalAccess),
    }));
  }

  /** Total de cliques por botão (label), no período — junto com pra onde cada
   * botão costuma levar de verdade (venda, outra página, ou só a mesma página). */
  async getClickBreakdown(id: number, from?: string, to?: string): Promise<TrackedUrlClickRow[]> {
    const [rows, destinationByLabel] = await Promise.all([
      this.buttonBreakdown(id, 'click', from, to),
      this.getClickDestinationByLabel(id, from, to),
    ]);
    return rows.map(r => ({ label: r.label, totalClick: r.total, destination: destinationByLabel.get(r.label) }));
  }

  /** Hostname do site cadastrado — usado só pra classificar destino de clique (venda x mesma página). */
  private async siteHostname(id: number): Promise<string | null> {
    const entry = await this.repo.findOne({ where: { id } });
    if (!entry?.url) return null;
    try { return new URL(entry.url).hostname.replace(/^www\./, ''); } catch { return null; }
  }

  /** Destino mais frequente de cada botão no período, já classificado. Href nulo
   * (clique antigo, de antes dessa captura existir, ou elemento sem link) vira 'desconhecido'. */
  private async getClickDestinationByLabel(id: number, from?: string, to?: string): Promise<Map<string, ClickDestination>> {
    const hostname = await this.siteHostname(id);
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect('b.href', 'href')
      .addSelect('COUNT(*)', 'cnt')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'click'`)
      .groupBy('"labelKey"')
      .addGroupBy('b.href')
      .orderBy('"labelKey"', 'ASC')
      .addOrderBy('cnt', 'DESC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany<{ labelKey: string; href: string | null; cnt: string }>();

    // Chave em titleCase — mesma transformação que buttonBreakdown() aplica no
    // label antes de devolver pro chamador, senão o Map nunca bate no merge.
    const out = new Map<string, ClickDestination>();
    for (const r of rows) {
      const key = titleCase(r.labelKey);
      if (out.has(key)) continue; // já pegou o href mais frequente desse label (primeira linha, maior cnt)
      out.set(key, classifyDestination(r.href, hostname));
    }
    return out;
  }

  /** Par (botão, visitante) único no período — pro front montar a união de quem
   * clicou em qualquer um dos botões que a pessoa escolher, sem repetir gente. */
  async getClickVisitors(id: number, from?: string, to?: string): Promise<TrackedUrlClickVisitorRow[]> {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect('b.visitorId', 'visitorId')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'click'`)
      .groupBy('"labelKey"')
      .addGroupBy('b.visitorId');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany<{ labelKey: string; visitorId: string }>();
    return rows.map(r => ({ label: titleCase(r.labelKey), visitorId: r.visitorId }));
  }

  /** Cliques por dia, quebrado por botão — pra ver qual CTA está performando melhor dia a dia. */
  async getClickBreakdownByDay(id: number, from?: string, to?: string): Promise<TrackedUrlClickDayRow[]> {
    const rows = await this.buttonBreakdownByDay(id, 'click', from, to);
    return rows.map(r => ({ date: r.date, label: r.label, totalClick: r.total }));
  }

  /** Total (e único) de visualizações — o botão apareceu na tela — por botão, no período. */
  async getViewBreakdown(id: number, from?: string, to?: string): Promise<TrackedUrlViewRow[]> {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect('COUNT(*)', 'total')
      .addSelect('COUNT(DISTINCT b.visitorId)', 'unique')
      .addSelect('MIN(b.pos)', 'pos')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'view'`)
      .groupBy('"labelKey"')
      // Ordem da página primeiro (quem não tem "pos" — dado antigo — vai pro final,
      // ordenado por popularidade como antes).
      .orderBy('"pos"', 'ASC', 'NULLS LAST')
      .addOrderBy('"total"', 'DESC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({ label: titleCase(r.labelKey), totalView: Number(r.total), uniqueView: Number(r.unique) }));
  }

  /** Visualizações por dia, agregado de todos os botões — total e único, no mesmo formato do getMetrics. */
  async getViewMetrics(id: number, from?: string, to?: string): Promise<TrackedUrlViewMetricDay[]> {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select('b.date', 'date')
      .addSelect('COUNT(*)', 'total')
      .addSelect('COUNT(DISTINCT b.visitorId)', 'unique')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'view'`)
      .groupBy('b.date')
      .orderBy('b.date', 'ASC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({ date: r.date, viewCount: Number(r.total), uniqueViewCount: Number(r.unique) }));
  }

  /**
   * Quantas pessoas ÚNICAS chegaram em cada estágio no período — a base do funil
   * "Acessou → Viu algum botão → Clicou em algum botão". Não é soma de
   * uniqueAccess/uniqueView por dia (uma mesma pessoa que volta em dois dias
   * diferentes só pode contar uma vez no funil do período inteiro).
   */
  async getFunnel(id: number, from?: string, to?: string): Promise<TrackedUrlFunnel> {
    const accessQb = this.accessRepo.createQueryBuilder('a')
      .select('COUNT(DISTINCT a.visitorId)', 'c')
      .where('a.trackedUrlId = :id', { id });
    if (from) accessQb.andWhere('a.date >= :from', { from });
    if (to) accessQb.andWhere('a.date <= :to', { to });

    const viewQb = this.buttonRepo.createQueryBuilder('b')
      .select('COUNT(DISTINCT b.visitorId)', 'c')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'view'`);
    if (from) viewQb.andWhere('b.date >= :from', { from });
    if (to) viewQb.andWhere('b.date <= :to', { to });

    const clickQb = this.buttonRepo.createQueryBuilder('b')
      .select('COUNT(DISTINCT b.visitorId)', 'c')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'click'`);
    if (from) clickQb.andWhere('b.date >= :from', { from });
    if (to) clickQb.andWhere('b.date <= :to', { to });

    const [a, v, c] = await Promise.all([accessQb.getRawOne(), viewQb.getRawOne(), clickQb.getRawOne()]);
    return {
      accessUnique: Number(a?.c ?? 0),
      viewUnique: Number(v?.c ?? 0),
      clickUnique: Number(c?.c ?? 0),
    };
  }

  /**
   * Total e único por marco de rolagem (25/50/75/95%) — base do funil "Acessou →
   * rolou até 25% → ... → 95%". Quem chega em 95% também gerou os eventos dos
   * marcos anteriores, então "único" já é naturalmente decrescente (25 >= 50 >= ...).
   */
  async getScrollBreakdown(id: number, from?: string, to?: string): Promise<TrackedUrlScrollRow[]> {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select('b.label', 'depth')
      .addSelect('COUNT(*)', 'total')
      .addSelect('COUNT(DISTINCT b.visitorId)', 'unique')
      .where('b.trackedUrlId = :id', { id })
      .andWhere(`b.type = 'scroll'`)
      .groupBy('b.label');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows
      .map(r => ({ depth: Number(r.depth), total: Number(r.total), unique: Number(r.unique) }))
      .sort((a, b) => a.depth - b.depth);
  }

  /**
   * Cruzamento botão × origem — quantos clique (ou visualização) de cada botão
   * vieram de cada UTM, pra ver exatamente qual campanha empurra qual botão
   * (não só "qual botão é mais clicado" e "qual UTM clica mais" separados).
   * Origem normalizada (minúsculo/sem espaço nas pontas), igual ao gráfico de
   * acesso por dia — evita "Instagram"/"instagram" virarem colunas diferentes.
   */
  /**
   * `dimension` escolhe o que cruza com o botão: 'source' (origem — Instagram,
   * direto etc.) ou 'campaign' (o nome do anúncio/campanha em si — bem mais
   * acionável, já que "Instagram" sozinho não diz qual criativo funcionou).
   */
  async getButtonMatrix(
    id: number, type: 'click' | 'view', from?: string, to?: string,
    dimension: 'source' | 'campaign' = 'source',
  ): Promise<TrackedUrlButtonMatrixCell[]> {
    const column = dimension === 'campaign' ? 'b.utmCampaign' : 'b.utmSource';
    const fallback = dimension === 'campaign' ? NO_CAMPAIGN_LABEL : DIRECT_LABEL;
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect(`LOWER(TRIM(COALESCE(${column}, '${fallback}')))`, 'sourceKey')
      .addSelect('COUNT(*)', 'total')
      .where('b.trackedUrlId = :id', { id })
      .andWhere('b.type = :type', { type })
      .groupBy('"labelKey"')
      .addGroupBy('"sourceKey"');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({
      label: titleCase(r.labelKey),
      source: r.sourceKey === fallback ? fallback : titleCase(r.sourceKey),
      total: Number(r.total),
    }));
  }

  /** Cliques agrupados por UTM (origem/mídia/campanha) — qual anúncio está gerando mais clique. */
  async getClickBreakdownByUtm(id: number, from?: string, to?: string): Promise<TrackedUrlButtonUtmRow[]> {
    return this.buttonUtmBreakdown(id, 'click', from, to);
  }

  /** Visualizações de botão agrupadas por UTM — complementa o clique: mostra se o anúncio
   * traz gente que VÊ o botão mesmo sem clicar, útil pra separar "página fraca" de "anúncio fraco". */
  async getViewBreakdownByUtm(id: number, from?: string, to?: string): Promise<TrackedUrlButtonUtmRow[]> {
    return this.buttonUtmBreakdown(id, 'view', from, to);
  }

  private async buttonUtmBreakdown(id: number, type: 'click' | 'view', from?: string, to?: string): Promise<TrackedUrlButtonUtmRow[]> {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select('b.utmSource', 'source')
      .addSelect('b.utmMedium', 'medium')
      .addSelect('b.utmCampaign', 'campaign')
      .addSelect('b.utmContent', 'content')
      .addSelect('b.utmTerm', 'term')
      .addSelect('COUNT(*)', 'total')
      .addSelect('COUNT(DISTINCT b.visitorId)', 'unique')
      .where('b.trackedUrlId = :id', { id })
      .andWhere('b.type = :type', { type })
      .groupBy('b.utmSource')
      .addGroupBy('b.utmMedium')
      .addGroupBy('b.utmCampaign')
      .addGroupBy('b.utmContent')
      .addGroupBy('b.utmTerm')
      .orderBy('"total"', 'DESC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({
      source: r.source ?? DIRECT_LABEL,
      medium: r.medium ?? DIRECT_LABEL,
      campaign: r.campaign ?? DIRECT_LABEL,
      content: r.content ?? null,
      term: r.term ?? null,
      total: Number(r.total),
      unique: Number(r.unique),
    }));
  }

  private async buttonBreakdown(id: number, type: 'click' | 'view', from?: string, to?: string) {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect('COUNT(*)', 'total')
      .addSelect('MIN(b.pos)', 'pos')
      .where('b.trackedUrlId = :id', { id })
      .andWhere('b.type = :type', { type })
      .groupBy('"labelKey"')
      .orderBy('"pos"', 'ASC', 'NULLS LAST')
      .addOrderBy('"total"', 'DESC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({ label: titleCase(r.labelKey), total: Number(r.total) }));
  }

  private async buttonBreakdownByDay(id: number, type: 'click' | 'view', from?: string, to?: string) {
    const qb = this.buttonRepo
      .createQueryBuilder('b')
      .select('b.date', 'date')
      .addSelect(`LOWER(TRIM(b.label))`, 'labelKey')
      .addSelect('COUNT(*)', 'total')
      .where('b.trackedUrlId = :id', { id })
      .andWhere('b.type = :type', { type })
      .groupBy('b.date')
      .addGroupBy('"labelKey"')
      .orderBy('b.date', 'ASC');
    if (from) qb.andWhere('b.date >= :from', { from });
    if (to) qb.andWhere('b.date <= :to', { to });
    const rows = await qb.getRawMany();
    return rows.map(r => ({ date: r.date, label: titleCase(r.labelKey), total: Number(r.total) }));
  }

  /** Só a contagem de envios no período (sem os dados enviados) — usada no resumo do site para o cliente. */
  async countSubmissions(id: number, from?: string, to?: string): Promise<number> {
    const qb = this.submissionRepo.createQueryBuilder('s').where('s.trackedUrlId = :id', { id });
    if (from) qb.andWhere('s.date >= :from', { from });
    if (to) qb.andWhere('s.date <= :to', { to });
    return qb.getCount();
  }

  async getSubmissions(id: number, from?: string, to?: string): Promise<{ id: number; data: any; createdAt: Date }[]> {
    const qb = this.submissionRepo
      .createQueryBuilder('s')
      .where('s.trackedUrlId = :id', { id })
      .orderBy('s.createdAt', 'DESC')
      .limit(200);
    if (from) qb.andWhere('s.date >= :from', { from });
    if (to) qb.andWhere('s.date <= :to', { to });
    const rows = await qb.getMany();
    return rows.map(r => {
      let data: any = {};
      try { data = JSON.parse(r.data); } catch { data = { raw: r.data }; }
      return { id: r.id, data, createdAt: r.createdAt };
    });
  }
}
