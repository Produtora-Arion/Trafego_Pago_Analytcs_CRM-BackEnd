import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CrmStagesService } from './crm-stages.service';

/** De onde um lead pode chegar — cada origem pode ser ligada a um CRM do cliente. */
export const ORIGENS = ['hotmart', 'site', 'meta_form'] as const;
export type OrigemLead = (typeof ORIGENS)[number];

export interface CrmBoard {
  id: number;
  customerId: string;
  name: string;
  /** O CRM que o cliente já tinha: suas etapas ficam com `boardId` nulo no banco. */
  isMain: boolean;
}

export interface CrmBoardLink {
  origem: OrigemLead;
  /** Vazio = a origem toda; em `meta_form`, o id de um formulário específico. */
  referencia: string;
  boardId: number;
}

export const TABELAS_CRM_BOARDS = [
  `create table if not exists crm_boards (
     id serial primary key,
     customer_id text not null,
     nome text not null,
     principal boolean not null default false,
     criado_em timestamptz not null default now())`,
  `create unique index if not exists crm_boards_principal on crm_boards (customer_id) where principal`,
  `alter table crm_boards enable row level security`,
  `create table if not exists crm_board_links (
     customer_id text not null,
     origem text not null,
     referencia text not null default '',
     board_id integer not null references crm_boards (id),
     primary key (customer_id, origem, referencia))`,
  `alter table crm_board_links enable row level security`,
];

/**
 * Mais de um CRM por cliente (ex: um para cada produto).
 *
 * Cliente com um CRM só não tem linha nenhuma aqui. Ao criar o segundo, o que já existia ganha nome e vira
 * o principal. Daí em diante um CRM é identificado pela "chave" guardada em `crm_stages.boardId`: nula para
 * o principal, o id para os outros. O CRM de um lead é sempre o da etapa em que ele está.
 */
@Injectable()
export class CrmBoardsService implements OnModuleInit {
  constructor(
    private readonly ds: DataSource,
    private readonly stages: CrmStagesService,
  ) {}

  /** Antes de atender: a entidade CrmStage já lê `boardId`, então sem a coluna nenhum CRM abriria. */
  async onModuleInit() {
    for (const sql of TABELAS_CRM_BOARDS) await this.ds.query(sql);
    const [coluna] = await this.ds.query(
      `select 1 from information_schema.columns
        where table_schema = current_schema() and table_name = 'crm_stages' and column_name = 'boardId'`);
    if (!coluna) {
      await this.ds.query(`alter table crm_stages add column if not exists "boardId" integer references crm_boards (id)`);
    }
  }

  /** CRMs do cliente, o principal primeiro. Vazio = só existe o CRM de sempre. */
  async listar(customerId: string): Promise<CrmBoard[]> {
    return this.ds.query(
      `select id, customer_id as "customerId", nome as name, principal as "isMain"
         from crm_boards where customer_id = $1 order by principal desc, id`, [customerId]);
  }

  /** Traduz o id que vem da tela para a chave usada nas etapas. CRM de outro cliente = não encontrado. */
  async chave(customerId: string, boardId?: number | string | null): Promise<number | null> {
    if (boardId === undefined || boardId === null || boardId === '') return null;
    const board = (await this.listar(customerId)).find((b) => b.id === Number(boardId));
    if (!board) throw new NotFoundException('CRM não encontrado');
    return board.isMain ? null : board.id;
  }

  /** Cria outro CRM já com as etapas padrão. `nomeAtual` batiza o que o cliente já usava, só na primeira vez. */
  async criar(customerId: string, nome: string, nomeAtual?: string): Promise<CrmBoard[]> {
    const nomeNovo = this.nomeValido(nome);
    const id = await this.ds.transaction(async (tx) => {
      await tx.query(
        `insert into crm_boards (customer_id, nome, principal) values ($1, $2, true)
         on conflict (customer_id) where principal do nothing`, [customerId, nomeAtual?.trim() || 'CRM principal']);
      const [linha] = await tx.query(
        `insert into crm_boards (customer_id, nome) values ($1, $2) returning id`, [customerId, nomeNovo]);
      return linha.id as number;
    });
    await this.stages.findAll(customerId, id);
    return this.listar(customerId);
  }

  async renomear(id: number, nome: string): Promise<CrmBoard> {
    await this.ds.query(`update crm_boards set nome = $2 where id = $1`, [id, this.nomeValido(nome)]);
    return this.buscar(id);
  }

  /** Só sai CRM vazio e sem origem ligada — nunca manda lead para outro CRM sem ninguém decidir. */
  async excluir(id: number): Promise<CrmBoard[]> {
    const board = await this.buscar(id);
    if (board.isMain) throw new ConflictException('O CRM principal não pode ser excluído');
    const [uso] = await this.ds.query(
      `select (select count(*)::int from leads l join crm_stages s on s.id = l."stageId" where s."boardId" = $1) as leads,
              (select count(*)::int from crm_board_links where board_id = $1) as origens`, [id]);
    if (uso.leads > 0) throw new ConflictException(`Não é possível excluir: este CRM tem ${uso.leads} lead(s).`);
    if (uso.origens > 0) {
      throw new ConflictException('Há leads chegando neste CRM. Troque o vínculo em Conexões antes de excluir.');
    }
    await this.ds.transaction(async (tx) => {
      await tx.query(`delete from crm_stages where "boardId" = $1`, [id]);
      await tx.query(`delete from crm_boards where id = $1`, [id]);
    });
    return this.listar(board.customerId);
  }

  async vinculos(customerId: string): Promise<CrmBoardLink[]> {
    return this.ds.query(
      `select origem, referencia, board_id as "boardId" from crm_board_links
        where customer_id = $1 order by origem, referencia`, [customerId]);
  }

  /** Liga uma origem a um CRM. Sem `boardId`, volta para o padrão (o da origem toda ou o CRM principal). */
  async vincular(customerId: string, origem: OrigemLead, referencia: string, boardId: number | null): Promise<CrmBoardLink[]> {
    if (referencia && origem !== 'meta_form') {
      throw new BadRequestException('Só formulários da Meta têm vínculo individual');
    }
    if (boardId === null) {
      await this.ds.query(
        `delete from crm_board_links where customer_id = $1 and origem = $2 and referencia = $3`,
        [customerId, origem, referencia]);
    } else {
      await this.chave(customerId, boardId); // garante que o CRM é deste cliente
      await this.ds.query(
        `insert into crm_board_links (customer_id, origem, referencia, board_id) values ($1, $2, $3, $4)
         on conflict (customer_id, origem, referencia) do update set board_id = excluded.board_id`,
        [customerId, origem, referencia, boardId]);
    }
    return this.vinculos(customerId);
  }

  /** Chave do CRM que recebe esta origem: o vínculo do formulário, senão o da origem, senão o principal. */
  async destino(customerId: string, origem: OrigemLead, referencia = ''): Promise<number | null> {
    const [linha] = await this.ds.query(
      `select b.id, b.principal from crm_board_links l
         join crm_boards b on b.id = l.board_id and b.customer_id = l.customer_id
        where l.customer_id = $1 and l.origem = $2 and l.referencia in ($3, '')
        order by (l.referencia <> '') desc limit 1`, [customerId, origem, referencia]);
    return linha && !linha.principal ? linha.id : null;
  }

  private async buscar(id: number): Promise<CrmBoard> {
    const [board] = await this.ds.query(
      `select id, customer_id as "customerId", nome as name, principal as "isMain" from crm_boards where id = $1`, [id]);
    if (!board) throw new NotFoundException('CRM não encontrado');
    return board;
  }

  private nomeValido(nome: string): string {
    const limpo = nome.trim();
    if (!limpo) throw new BadRequestException('Dê um nome ao CRM');
    return limpo;
  }
}
