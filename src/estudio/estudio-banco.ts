import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Tabelas do Estúdio no banco do painel (Supabase). O Drive continua só leitura:
 * o que nasce no site fica aqui.
 * - estudio_avaliacoes: a resposta do cliente a cada peça e postagem (aprovado, ajuste ou recusado + comentário).
 * - estudio_coletas: o que o servidor coleta sozinho toda semana (Instagram, comentários, perfis do nicho, radar)
 *   e o registro de cada rodada.
 * - estudio_midias: as miniaturas dos posts do Instagram coletados pelo servidor.
 * - estudio_vinculos: qual pasta do Estúdio é de qual cliente do painel (escolhida no site).
 *
 * As tabelas são criadas na primeira vez que alguém usa uma delas, com RLS ligado e sem
 * policy: só o backend (que conecta como dono) lê e grava; a chave pública do Supabase não chega nelas.
 */
const TABELAS = [
  `create table if not exists estudio_avaliacoes (
     customer_id text not null,
     tipo text not null,
     semana text not null,
     item text not null,
     status text not null,
     comentario text not null default '',
     autor text not null default 'cliente',
     autor_email text,
     versao text not null default '',
     atualizado_em timestamptz not null default now(),
     primary key (customer_id, tipo, semana, item))`,
  `alter table estudio_avaliacoes enable row level security`,
  `create table if not exists estudio_coletas (
     customer_id text not null,
     tipo text not null,
     dados jsonb not null,
     atualizado_em timestamptz not null default now(),
     primary key (customer_id, tipo))`,
  `alter table estudio_coletas enable row level security`,
  `create table if not exists estudio_midias (
     customer_id text not null,
     midia_id text not null,
     conteudo bytea not null,
     tipo text not null default 'image/jpeg',
     atualizado_em timestamptz not null default now(),
     primary key (customer_id, midia_id))`,
  `alter table estudio_midias enable row level security`,
  `create table if not exists estudio_vinculos (
     customer_id text primary key,
     slug text not null,
     atualizado_em timestamptz not null default now())`,
  `alter table estudio_vinculos enable row level security`,
  // Trabalhos que o site pede e o computador do estúdio faz (Claude Code, render, coletores): a fila.
  `create table if not exists estudio_trabalhos (
     id text primary key,
     customer_id text not null,
     slug text not null,
     acao text not null,
     params jsonb not null default '{}'::jsonb,
     status text not null default 'fila',
     etapas jsonb not null default '[]'::jsonb,
     resumo text not null default '',
     erro text not null default '',
     saida text not null default '',
     custo_usd numeric,
     pedido_parar boolean not null default false,
     trabalhador text,
     criado_em timestamptz not null default now(),
     iniciado_em timestamptz,
     fim_em timestamptz,
     atualizado_em timestamptz not null default now())`,
  `create index if not exists estudio_trabalhos_fila on estudio_trabalhos (status, criado_em)`,
  `create index if not exists estudio_trabalhos_cliente on estudio_trabalhos (customer_id, criado_em desc)`,
  `alter table estudio_trabalhos enable row level security`,
];

export type StatusTrabalho = 'fila' | 'rodando' | 'ok' | 'erro' | 'parado';

export interface TrabalhoSalvo {
  id: string;
  customerId: string;
  slug: string;
  acao: string;
  params: any;
  status: StatusTrabalho;
  etapas: { quando: number; texto: string }[];
  resumo: string;
  erro: string;
  saida: string;
  custoUsd: number | null;
  pedidoParar: boolean;
  trabalhador: string | null;
  criadoEm: string;
  iniciadoEm: string | null;
  fimEm: string | null;
  atualizadoEm: string;
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const linhaTrabalho = (r: any): TrabalhoSalvo => ({
  id: r.id,
  customerId: r.customer_id,
  slug: r.slug,
  acao: r.acao,
  params: r.params ?? {},
  status: r.status,
  etapas: Array.isArray(r.etapas) ? r.etapas : [],
  resumo: r.resumo ?? '',
  erro: r.erro ?? '',
  saida: r.saida ?? '',
  custoUsd: r.custo_usd == null ? null : Number(r.custo_usd),
  pedidoParar: !!r.pedido_parar,
  trabalhador: r.trabalhador ?? null,
  criadoEm: iso(r.criado_em) as string,
  iniciadoEm: iso(r.iniciado_em),
  fimEm: iso(r.fim_em),
  atualizadoEm: iso(r.atualizado_em) as string,
});

/** pauta: uma pauta do radar (semana = a versão do radar, item = "R1"). */
export type TipoAvaliado = 'criativo' | 'postagem' | 'pauta';
export type StatusAvaliacao = 'aprovado' | 'ajuste' | 'recusado';

export interface AvaliacaoSalva {
  semana: string;
  item: string;
  status: StatusAvaliacao;
  comentario: string;
  /** Quem marcou: o próprio cliente no site, ou a equipe registrando o que ele respondeu (ex.: no WhatsApp). */
  autor: 'cliente' | 'equipe';
  /** Impressão digital da peça quando foi avaliada: se a peça mudar depois, a avaliação fica "de uma versão anterior". */
  versao: string;
  atualizadoEm: string;
}

const linhaAvaliacao = (r: any): AvaliacaoSalva => ({
  semana: r.semana,
  item: r.item,
  status: r.status,
  comentario: r.comentario ?? '',
  autor: r.autor === 'equipe' ? 'equipe' : 'cliente',
  versao: r.versao ?? '',
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

@Injectable()
export class EstudioBanco {
  private readonly logger = new Logger('EstudioBanco');
  private preparo: Promise<void> | null = null;

  constructor(private readonly ds: DataSource) {}

  /** Cria as tabelas na primeira vez (idempotente). */
  private pronto(): Promise<void> {
    if (!this.preparo) {
      this.preparo = (async () => {
        for (const sql of TABELAS) await this.ds.query(sql);
      })();
      this.preparo.catch((e) => {
        this.logger.error(`Não deu para preparar as tabelas do Estúdio: ${(e as Error).message}`);
        this.preparo = null;
      });
    }
    return this.preparo;
  }

  private async q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.pronto();
    return this.ds.query(sql, params);
  }

  // ── avaliações do cliente ────────────────────────────────────────────────

  /** Avaliações de um tipo (criativo ou postagem), por "semana|item". */
  async avaliacoes(customerId: string, tipo: TipoAvaliado): Promise<Map<string, AvaliacaoSalva>> {
    const linhas = await this.q(
      `select semana, item, status, comentario, autor, versao, atualizado_em
         from estudio_avaliacoes where customer_id = $1 and tipo = $2`,
      [customerId, tipo],
    );
    return new Map(linhas.map((r) => [`${r.semana}|${r.item}`, linhaAvaliacao(r)]));
  }

  async salvarAvaliacao(a: {
    customerId: string; tipo: TipoAvaliado; semana: string; item: string; status: StatusAvaliacao;
    comentario: string; autor: 'cliente' | 'equipe'; autorEmail: string | null; versao: string;
  }): Promise<AvaliacaoSalva> {
    const [r] = await this.q(
      `insert into estudio_avaliacoes (customer_id, tipo, semana, item, status, comentario, autor, autor_email, versao, atualizado_em)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       on conflict (customer_id, tipo, semana, item) do update set
         status = excluded.status, comentario = excluded.comentario, autor = excluded.autor,
         autor_email = excluded.autor_email, versao = excluded.versao, atualizado_em = now()
       returning semana, item, status, comentario, autor, versao, atualizado_em`,
      [a.customerId, a.tipo, a.semana, a.item, a.status, a.comentario, a.autor, a.autorEmail, a.versao],
    );
    return linhaAvaliacao(r);
  }

  // ── coletas automáticas ──────────────────────────────────────────────────

  async coleta<T = any>(customerId: string, tipo: string): Promise<{ dados: T; atualizadoEm: string } | null> {
    const [r] = await this.q(
      `select dados, atualizado_em from estudio_coletas where customer_id = $1 and tipo = $2`,
      [customerId, tipo],
    );
    return r ? { dados: r.dados as T, atualizadoEm: new Date(r.atualizado_em).toISOString() } : null;
  }

  async salvarColeta(customerId: string, tipo: string, dados: unknown): Promise<void> {
    await this.q(
      `insert into estudio_coletas (customer_id, tipo, dados, atualizado_em) values ($1, $2, $3::jsonb, now())
       on conflict (customer_id, tipo) do update set dados = excluded.dados, atualizado_em = now()`,
      [customerId, tipo, JSON.stringify(dados)],
    );
  }

  /** O registro da última rodada de cada cliente (tipo "execucao"). */
  async execucoes(): Promise<Map<string, any>> {
    const linhas = await this.q(`select customer_id, dados from estudio_coletas where tipo = 'execucao'`);
    return new Map(linhas.map((r) => [r.customer_id as string, r.dados]));
  }

  /**
   * Vez de rodar a coleta (uma por vez, mesmo com duas instâncias no ar durante um deploy).
   * Devolve true se ficou com a vez até `ms` milissegundos a partir de agora.
   */
  async pegarVez(dono: string, ms: number): Promise<boolean> {
    const ate = new Date(Date.now() + ms).toISOString();
    const linhas = await this.q(
      `insert into estudio_coletas (customer_id, tipo, dados, atualizado_em)
       values ('_agendador', 'vez', $1::jsonb, now())
       on conflict (customer_id, tipo) do update set dados = excluded.dados, atualizado_em = now()
         where (estudio_coletas.dados->>'ate')::timestamptz < now() or estudio_coletas.dados->>'dono' = $2
       returning customer_id`,
      [JSON.stringify({ dono, ate }), dono],
    );
    return linhas.length > 0;
  }

  async soltarVez(dono: string): Promise<void> {
    await this.q(
      `update estudio_coletas set dados = jsonb_build_object('dono', '', 'ate', now()), atualizado_em = now()
        where customer_id = '_agendador' and tipo = 'vez' and dados->>'dono' = $1`,
      [dono],
    );
  }

  // ── miniaturas dos posts ─────────────────────────────────────────────────

  async salvarMidia(customerId: string, midiaId: string, conteudo: Buffer, tipo: string): Promise<void> {
    await this.q(
      `insert into estudio_midias (customer_id, midia_id, conteudo, tipo, atualizado_em) values ($1, $2, $3, $4, now())
       on conflict (customer_id, midia_id) do update set conteudo = excluded.conteudo, tipo = excluded.tipo, atualizado_em = now()`,
      [customerId, midiaId, conteudo, tipo],
    );
  }

  async midiasSalvas(customerId: string): Promise<Set<string>> {
    const linhas = await this.q(`select midia_id from estudio_midias where customer_id = $1`, [customerId]);
    return new Set(linhas.map((r) => String(r.midia_id)));
  }

  async midia(customerId: string, midiaId: string): Promise<{ dados: Buffer; tipo: string } | null> {
    const [r] = await this.q(
      `select conteudo, tipo from estudio_midias where customer_id = $1 and midia_id = $2`,
      [customerId, midiaId],
    );
    return r ? { dados: Buffer.from(r.conteudo), tipo: r.tipo || 'image/jpeg' } : null;
  }

  /** Apaga as miniaturas que não aparecem mais na coleta. */
  async limparMidias(customerId: string, manter: string[]): Promise<void> {
    await this.q(
      `delete from estudio_midias where customer_id = $1 and not (midia_id = any($2::text[]))`,
      [customerId, manter],
    );
  }

  async apagarColeta(customerId: string, tipo: string): Promise<void> {
    await this.q(`delete from estudio_coletas where customer_id = $1 and tipo = $2`, [customerId, tipo]);
  }

  // ── trabalhos para o computador do estúdio ───────────────────────────────

  async novoTrabalho(t: { id: string; customerId: string; slug: string; acao: string; params: unknown }): Promise<TrabalhoSalvo> {
    const [r] = await this.q(
      `insert into estudio_trabalhos (id, customer_id, slug, acao, params) values ($1, $2, $3, $4, $5::jsonb) returning *`,
      [t.id, t.customerId, t.slug, t.acao, JSON.stringify(t.params ?? {})],
    );
    return linhaTrabalho(r);
  }

  async trabalho(id: string): Promise<TrabalhoSalvo | null> {
    const [r] = await this.q(`select * from estudio_trabalhos where id = $1`, [id]);
    return r ? linhaTrabalho(r) : null;
  }

  /** Os mais recentes do cliente (os da fila e os que estão rodando sempre entram). */
  async trabalhosDo(customerId: string, limite = 12): Promise<TrabalhoSalvo[]> {
    const linhas = await this.q(
      `select * from estudio_trabalhos where customer_id = $1
        order by (status in ('fila', 'rodando')) desc, criado_em desc limit $2`,
      [customerId, limite],
    );
    return linhas.map(linhaTrabalho);
  }

  /** Algum trabalho deste cliente ainda na fila ou rodando? */
  async ocupado(customerId: string): Promise<TrabalhoSalvo | null> {
    const [r] = await this.q(
      `select * from estudio_trabalhos where customer_id = $1 and status in ('fila', 'rodando') order by criado_em limit 1`,
      [customerId],
    );
    return r ? linhaTrabalho(r) : null;
  }

  /**
   * O computador do estúdio pega o próximo da fila (o mais antigo), de um cliente que não tenha outro rodando.
   * "for update skip locked": dois computadores nunca pegam o mesmo trabalho.
   */
  async pegarTrabalho(trabalhador: string): Promise<TrabalhoSalvo | null> {
    const [r] = await this.q(
      `update estudio_trabalhos set status = 'rodando', trabalhador = $1, iniciado_em = now(), atualizado_em = now()
        where id = (
          select t.id from estudio_trabalhos t
           where t.status = 'fila'
             and not exists (select 1 from estudio_trabalhos x where x.customer_id = t.customer_id and x.status = 'rodando')
           order by t.criado_em limit 1
           for update skip locked)
        returning *`,
      [trabalhador],
    );
    return r ? linhaTrabalho(r) : null;
  }

  async atualizarTrabalho(id: string, p: {
    status?: StatusTrabalho; etapas?: unknown[]; resumo?: string; erro?: string; saida?: string; custoUsd?: number | null;
  }): Promise<TrabalhoSalvo | null> {
    const fim = p.status && !['fila', 'rodando'].includes(p.status);
    const [r] = await this.q(
      `update estudio_trabalhos set
         status = coalesce($2, status),
         etapas = coalesce($3::jsonb, etapas),
         resumo = coalesce($4, resumo),
         erro = coalesce($5, erro),
         saida = coalesce($6, saida),
         custo_usd = coalesce($7, custo_usd),
         fim_em = case when $8 then now() else fim_em end,
         atualizado_em = now()
       where id = $1 returning *`,
      [id, p.status ?? null, p.etapas ? JSON.stringify(p.etapas) : null, p.resumo ?? null, p.erro ?? null, p.saida ?? null,
        p.custoUsd ?? null, !!fim],
    );
    return r ? linhaTrabalho(r) : null;
  }

  /** Parar: tira da fila na hora; se já está rodando, o computador vê o pedido no próximo aviso e para. */
  async pararTrabalho(id: string, customerId: string): Promise<TrabalhoSalvo | null> {
    const [r] = await this.q(
      `update estudio_trabalhos set
         status = case when status = 'fila' then 'parado' else status end,
         erro = case when status = 'fila' then 'Parado por você.' else erro end,
         fim_em = case when status = 'fila' then now() else fim_em end,
         pedido_parar = true, atualizado_em = now()
       where id = $1 and customer_id = $2 and status in ('fila', 'rodando') returning *`,
      [id, customerId],
    );
    return r ? linhaTrabalho(r) : null;
  }

  /** Trabalho rodando sem aviso há muito tempo (computador desligado no meio): volta como erro. */
  async encerrarEsquecidos(minutos: number): Promise<void> {
    await this.q(
      `update estudio_trabalhos set status = 'erro', fim_em = now(), atualizado_em = now(),
         erro = 'O computador do estúdio parou de responder no meio do trabalho (desligado ou sem internet).'
       where status = 'rodando' and atualizado_em < now() - ($1 || ' minutes')::interval`,
      [String(minutos)],
    );
  }

  // ── cliente do painel ↔ pasta do Estúdio ────────────────────────────────

  /** customerId → slug da pasta do Estúdio (o slug do cliente.json, que não muda se a pasta for renomeada). */
  async vinculos(): Promise<Map<string, string>> {
    const linhas = await this.q(`select customer_id, slug from estudio_vinculos`);
    return new Map(linhas.map((r) => [String(r.customer_id), String(r.slug)]));
  }

  /** Liga (ou, com slug vazio, desliga) o cliente a uma pasta. Cada pasta é de um cliente só. */
  async vincular(customerId: string, slug: string | null): Promise<void> {
    if (!slug) {
      await this.q(`delete from estudio_vinculos where customer_id = $1`, [customerId]);
      return;
    }
    await this.q(`delete from estudio_vinculos where slug = $1 and customer_id <> $2`, [slug, customerId]);
    await this.q(
      `insert into estudio_vinculos (customer_id, slug, atualizado_em) values ($1, $2, now())
       on conflict (customer_id) do update set slug = excluded.slug, atualizado_em = now()`,
      [customerId, slug],
    );
  }
}
