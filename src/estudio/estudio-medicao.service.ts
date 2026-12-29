import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WebhookConfigService } from '../webhook-config/webhook-config.service';
import { EstudioBanco } from './estudio-banco';
import { EstudioService } from './estudio.service';

const GRAPH = 'https://graph.facebook.com/v20.0';
const LIMITE_NOTA = 3000;
/** Páginas da resposta de estatísticas do Pixel (vem em blocos por hora). */
const MAX_PAGINAS_STATS = 40;

export type EventoPixel = { evento: string; total: number; conversao: boolean };
export type PixelLido = { id: string; nome: string; ultimoDisparo: string | null; eventos: EventoPixel[] };

export type MedicaoPixel =
  | { situacao: 'ok'; pixels: PixelLido[] }
  | { situacao: 'sem-conta' | 'sem-token' | 'erro'; motivo: string; pixels: [] };

export type NotasMedicao = { gtm: string; eventos: string; editadoEm: string | null };

/** Eventos padrão da Meta que contam como conversão (o resto é navegação ou personalizado). */
const CONVERSAO = new Set([
  'Lead', 'Contact', 'CompleteRegistration', 'Schedule', 'SubmitApplication', 'Purchase', 'InitiateCheckout',
  'AddPaymentInfo', 'AddToCart', 'StartTrial', 'Subscribe', 'FindLocation', 'Donate', 'CustomizeProduct',
]);

const texto1 = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Medição do site de um cliente: o Pixel da Meta (eventos que chegaram, pela API com o token da conta dele),
 * os IDs do Google Analytics e do Tag Manager da ficha e o que a equipe anotou (o que tem dentro do Tag
 * Manager e quais eventos contam como conversão). GA4 e Tag Manager pela API ficam para a fase 2.
 */
@Injectable()
export class EstudioMedicaoService {
  private readonly logger = new Logger(EstudioMedicaoService.name);
  private readonly cache = new Map<string, { em: number; valor: MedicaoPixel }>();

  constructor(
    private readonly estudio: EstudioService,
    private readonly banco: EstudioBanco,
    private readonly webhookConfig: WebhookConfigService,
  ) {}

  async medicao(customerId: string, dias: number) {
    const n = [7, 28, 90].includes(dias) ? dias : 28;
    const c = await this.estudio.clienteDo(customerId);
    const contas = c?.ficha?.contas ?? {};
    const [pixel, notas] = await Promise.all([this.pixel(customerId, n, texto1(contas.pixelMeta)), this.notas(customerId)]);
    return {
      dias: n,
      ids: {
        ga4: texto1(contas.ga4).slice(0, 40),
        gtm: texto1(contas.gtm).slice(0, 40),
        pixelMeta: texto1(contas.pixelMeta).replace(/\D/g, '').slice(0, 30),
      },
      pixel,
      notas,
      fase2: {
        ga4: 'Os números do Google Analytics entram quando a API do Analytics for ligada no projeto do Google Cloud.',
        gtm: 'A lista do que tem dentro do Tag Manager entra quando a API do Tag Manager for ligada. Até lá, anote abaixo.',
      },
    };
  }

  async salvarNotas(customerId: string, p: { gtm?: string; eventos?: string }) {
    if (!(await this.estudio.clienteDo(customerId))) {
      throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    }
    const atual = await this.notas(customerId);
    const novo: NotasMedicao = {
      gtm: p.gtm !== undefined ? String(p.gtm).slice(0, LIMITE_NOTA) : atual.gtm,
      eventos: p.eventos !== undefined ? String(p.eventos).slice(0, LIMITE_NOTA) : atual.eventos,
      editadoEm: new Date().toISOString(),
    };
    await this.banco.salvarColeta(customerId, 'medicao-notas', novo);
    return novo;
  }

  private async notas(customerId: string): Promise<NotasMedicao> {
    const d = (await this.banco.coleta<Partial<NotasMedicao>>(customerId, 'medicao-notas').catch(() => null))?.dados;
    return { gtm: texto1(d?.gtm), eventos: texto1(d?.eventos), editadoEm: texto1(d?.editadoEm) || null };
  }

  /** Pixels da conta de anúncios do cliente e os eventos de cada um no período (cache de 30 min). */
  private async pixel(customerId: string, dias: number, pixelDaFicha: string): Promise<MedicaoPixel> {
    const chave = `${customerId}|${dias}`;
    const guardado = this.cache.get(chave);
    if (guardado && Date.now() - guardado.em < 30 * 60_000) return guardado.valor;
    const valor = await this.lerPixel(customerId, dias, pixelDaFicha);
    if (valor.situacao === 'ok') this.cache.set(chave, { em: Date.now(), valor });
    return valor;
  }

  private async lerPixel(customerId: string, dias: number, pixelDaFicha: string): Promise<MedicaoPixel> {
    const { accessToken, adAccountId } = await this.webhookConfig
      .getMetaConfig(customerId)
      .catch(() => ({ accessToken: null, adAccountId: null }));
    if (!accessToken) {
      return { situacao: 'sem-token', motivo: 'A conta da Meta deste cliente ainda não foi conectada (Conexões).', pixels: [] };
    }
    const conta = String(adAccountId ?? '').replace(/\D/g, '');
    const doFicha = pixelDaFicha.replace(/\D/g, '');
    if (!conta && !doFicha) {
      return { situacao: 'sem-conta', motivo: 'Falta a conta de anúncios da Meta (Conexões) ou o ID do Pixel na ficha.', pixels: [] };
    }
    try {
      let lista: { id: string; name?: string; last_fired_time?: string }[] = [];
      if (conta) {
        const r = await this.get<{ data?: any[] }>(accessToken, `/act_${conta}/adspixels`, { fields: 'id,name,last_fired_time', limit: '10' });
        lista = Array.isArray(r.data) ? r.data : [];
      }
      if (doFicha && !lista.some((p) => String(p.id) === doFicha)) {
        const p = await this.get<any>(accessToken, `/${doFicha}`, { fields: 'id,name,last_fired_time' }).catch(() => null);
        if (p?.id) lista.unshift(p);
      }
      const ate = Math.floor(Date.now() / 1000);
      const de = ate - dias * 86400;
      const pixels = await Promise.all(
        lista.slice(0, 5).map(async (p) => ({
          id: String(p.id),
          nome: texto1(p.name) || `Pixel ${p.id}`,
          ultimoDisparo: texto1(p.last_fired_time) || null,
          eventos: await this.eventos(accessToken, String(p.id), de, ate).catch((e) => {
            this.logger.warn(`Eventos do Pixel falharam: ${(e as Error).message}`);
            return [] as EventoPixel[];
          }),
        })),
      );
      return { situacao: 'ok', pixels };
    } catch (e) {
      this.logger.warn(`Pixel da Meta falhou: ${(e as Error).message}`);
      return { situacao: 'erro', motivo: 'A Meta não deixou ler o Pixel com o acesso desta conta. Confira as permissões do token.', pixels: [] };
    }
  }

  /** Soma os eventos do Pixel no período (a Meta devolve um bloco por hora, em páginas). */
  private async eventos(token: string, pixel: string, de: number, ate: number): Promise<EventoPixel[]> {
    const soma = new Map<string, number>();
    let url: string | null = this.url(token, `/${pixel}/stats`, {
      aggregation: 'event',
      start_time: String(de),
      end_time: String(ate),
    });
    for (let i = 0; url && i < MAX_PAGINAS_STATS; i++) {
      const r: any = await this.buscar(url);
      for (const bloco of Array.isArray(r.data) ? r.data : []) {
        for (const item of Array.isArray(bloco?.data) ? bloco.data : []) {
          const nome = texto1(item?.value);
          const n = Number(item?.count) || 0;
          if (nome && n > 0) soma.set(nome, (soma.get(nome) ?? 0) + n);
        }
      }
      const prox = r?.paging?.next;
      url = typeof prox === 'string' && prox.startsWith(GRAPH) ? prox : null;
    }
    return [...soma.entries()]
      .map(([evento, total]) => ({ evento, total, conversao: CONVERSAO.has(evento) }))
      .sort((a, b) => Number(b.conversao) - Number(a.conversao) || b.total - a.total)
      .slice(0, 30);
  }

  private url(token: string, path: string, params: Record<string, string>): string {
    const u = new URL(`${GRAPH}${path}`);
    u.searchParams.set('access_token', token);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  }

  private async get<T>(token: string, path: string, params: Record<string, string> = {}): Promise<T> {
    return this.buscar(this.url(token, path, params)) as Promise<T>;
  }

  private async buscar(url: string): Promise<any> {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const data = (await res.json().catch(() => ({}))) as any;
    // A mensagem da Meta não leva o token; mesmo assim não repassamos a URL.
    if (data?.error) throw new Error(`Meta API: ${texto1(data.error.message).slice(0, 200)}`);
    return data;
  }
}
