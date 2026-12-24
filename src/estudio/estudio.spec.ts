import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AvaliacaoSalva } from './estudio-banco';
import { EstudioColetaService } from './estudio-coleta.service';
import { coletaAutomaticaLigada, impressao, inicioJanelaColeta, itemDaPeca, quinzenaDoPlano } from './estudio-util';
import { EstudioService } from './estudio.service';
import { limparArroba } from './instagram-coleta';
import { extrairJson } from './radar-ia';

describe('Estúdio: funções puras', () => {
  it('itemDaPeca junta os formatos da mesma peça e separa as variações', () => {
    expect(itemDaPeca('png', 'c1-dor__4x5.png')).toBe('png/c1-dor');
    expect(itemDaPeca('png', 'c1-dor__9x16.png')).toBe('png/c1-dor');
    expect(itemDaPeca('png-variacoes', 'c1-dor__v2__4x5.png')).toBe('png-variacoes/c1-dor__v2');
    expect(itemDaPeca('png', 'capa.png')).toBe('png/capa');
  });

  it('impressao é estável e muda quando o conteúdo muda', () => {
    const a = impressao([['c1__4x5.png', 1000]]);
    expect(a).toHaveLength(16);
    expect(impressao([['c1__4x5.png', 1000]])).toBe(a);
    expect(impressao([['c1__4x5.png', 2000]])).not.toBe(a);
  });

  it('inicioJanelaColeta é a segunda às 6h de Brasília (9h UTC) que abre a quinzena', () => {
    const j = (iso: string) => inicioJanelaColeta(new Date(iso)).toISOString();
    expect(j('2026-12-09T15:00:00Z')).toBe('2026-12-07T09:00:00.000Z'); // quarta
    expect(j('2026-12-07T09:00:00Z')).toBe('2026-12-07T09:00:00.000Z'); // segunda, 6h
    expect(j('2026-12-07T08:59:00Z')).toBe('2026-11-23T09:00:00.000Z'); // segunda, 5h59: ainda a quinzena anterior
    expect(j('2026-12-14T02:00:00Z')).toBe('2026-12-07T09:00:00.000Z'); // domingo 23h em Brasília
    expect(j('2026-12-20T12:00:00Z')).toBe('2026-12-07T09:00:00.000Z'); // segunda semana da quinzena
    expect(j('2026-12-21T09:00:00Z')).toBe('2026-12-21T09:00:00.000Z'); // a próxima
    expect(j('2027-01-05T12:00:00Z')).toBe('2027-01-04T09:00:00.000Z');
  });

  it('quinzenaDoPlano vai de hoje até a véspera da virada (ou da seguinte, se faltar menos de 7 dias)', () => {
    expect(quinzenaDoPlano('2026-12-21')).toEqual({ inicio: '2026-12-21', fim: '2027-01-03' });
    expect(quinzenaDoPlano('2026-12-14')).toEqual({ inicio: '2026-12-14', fim: '2026-12-20' });
    expect(quinzenaDoPlano('2026-12-16')).toEqual({ inicio: '2026-12-16', fim: '2027-01-03' });
    expect(quinzenaDoPlano('2026-12-20')).toEqual({ inicio: '2026-12-20', fim: '2027-01-03' });
  });

  it('vence: uma vez por quinzena, e nova tentativa 20 h depois de um erro', () => {
    const agora = new Date('2026-12-09T15:00:00Z');
    expect(EstudioColetaService.vence(undefined, agora)).toBe(true);
    expect(EstudioColetaService.vence({ okEm: '2026-12-07T10:00:00Z', tentativaEm: '2026-12-07T10:00:00Z' }, agora)).toBe(false);
    expect(EstudioColetaService.vence({ okEm: '2026-12-01T10:00:00Z', tentativaEm: '2026-12-01T10:00:00Z' }, agora)).toBe(true);
    expect(EstudioColetaService.vence({ okEm: '2026-12-01T10:00:00Z', tentativaEm: '2026-12-09T10:00:00Z' }, agora)).toBe(false);
    expect(EstudioColetaService.vence({ okEm: '2026-12-01T10:00:00Z', tentativaEm: '2026-12-08T18:00:00Z' }, agora)).toBe(true);
    // Na segunda semana da quinzena não roda de novo.
    expect(EstudioColetaService.vence({ okEm: '2026-12-07T10:00:00Z', tentativaEm: '2026-12-07T10:00:00Z' }, new Date('2026-12-16T12:00:00Z'))).toBe(false);
    expect(EstudioColetaService.vence({ okEm: '2026-12-07T10:00:00Z', tentativaEm: '2026-12-07T10:00:00Z' }, new Date('2026-12-21T10:00:00Z'))).toBe(true);
    // Plano feito no domingo antes da virada vai até a seguinte: a segunda não refaz, a outra virada sim.
    const domingo = { okEm: '2026-12-20T13:00:00Z', tentativaEm: '2026-12-20T13:00:00Z', planoAte: '2027-01-03' };
    expect(EstudioColetaService.vence(domingo, new Date('2026-12-21T10:00:00Z'))).toBe(false);
    expect(EstudioColetaService.vence(domingo, new Date('2027-01-04T10:00:00Z'))).toBe(true);
  });

  it('coletaAutomaticaLigada: só no servidor http, ligada no Render ou pela variável', () => {
    const antes = process.env.SERVER_MODE;
    try {
      const env = (o: Record<string, string>) => (k: string) => o[k];
      delete process.env.SERVER_MODE;
      expect(coletaAutomaticaLigada(env({ RENDER: 'true' }))).toBe(false);
      process.env.SERVER_MODE = 'http';
      expect(coletaAutomaticaLigada(env({ RENDER: 'true' }))).toBe(true);
      expect(coletaAutomaticaLigada(env({}))).toBe(false);
      expect(coletaAutomaticaLigada(env({ RENDER: 'true', ESTUDIO_COLETA_AUTOMATICA: 'false' }))).toBe(false);
      expect(coletaAutomaticaLigada(env({ ESTUDIO_COLETA_AUTOMATICA: 'sim' }))).toBe(true);
    } finally {
      if (antes === undefined) delete process.env.SERVER_MODE;
      else process.env.SERVER_MODE = antes;
    }
  });

  it('extrairJson aceita cerca de código e texto em volta', () => {
    expect(extrairJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extrairJson('Aqui está: {"a": {"b": 2}} pronto')).toEqual({ a: { b: 2 } });
    expect(extrairJson('nada')).toBeNull();
    expect(extrairJson('{"quebrado": ')).toBeNull();
  });

  it('limparArroba aceita link e @', () => {
    expect(limparArroba('https://www.instagram.com/Fulano.Adv/?hl=pt')).toBe('fulano.adv');
    expect(limparArroba('@@Fulano')).toBe('fulano');
  });
});

/** Banco em memória com o mesmo contrato do EstudioBanco (só o que o EstudioService usa). */
class BancoFalso {
  avs = new Map<string, AvaliacaoSalva & { customerId: string; tipo: string }>();
  vinc = new Map<string, string>();
  coletas = new Map<string, any>();
  midias = new Map<string, Buffer>();

  async vinculos() {
    return new Map(this.vinc);
  }
  async vincular(customerId: string, slug: string | null) {
    for (const [c, s] of this.vinc) if (s === slug) this.vinc.delete(c);
    if (slug) this.vinc.set(customerId, slug);
    else this.vinc.delete(customerId);
  }
  async avaliacoes(customerId: string, tipo: string) {
    const m = new Map<string, AvaliacaoSalva>();
    for (const a of this.avs.values()) if (a.customerId === customerId && a.tipo === tipo) m.set(`${a.semana}|${a.item}`, a);
    return m;
  }
  async salvarAvaliacao(d: any): Promise<AvaliacaoSalva> {
    const a = {
      customerId: d.customerId,
      tipo: d.tipo,
      semana: d.semana,
      item: d.item,
      status: d.status,
      comentario: d.comentario,
      autor: d.autor,
      versao: d.versao,
      atualizadoEm: new Date().toISOString(),
    };
    this.avs.set(`${d.customerId}|${d.tipo}|${d.semana}|${d.item}`, a);
    return a;
  }
  async coleta(customerId: string, tipo: string) {
    const dados = this.coletas.get(`${customerId}|${tipo}`);
    return dados ? { dados, atualizadoEm: new Date().toISOString() } : null;
  }
  async salvarColeta(customerId: string, tipo: string, dados: unknown) {
    this.coletas.set(`${customerId}|${tipo}`, JSON.parse(JSON.stringify(dados)));
  }
  async apagarColeta(customerId: string, tipo: string) {
    this.coletas.delete(`${customerId}|${tipo}`);
  }
  async midia(customerId: string, midiaId: string) {
    const dados = this.midias.get(`${customerId}|${midiaId}`);
    return dados ? { dados, tipo: 'image/jpeg' } : null;
  }
}

describe('Estúdio: avaliação do cliente (pasta local de teste)', () => {
  const SEMANA = '2026-12-07 a 2026-12-13';
  let raiz: string;
  let banco: BancoFalso;
  let estudio: EstudioService;
  const cliente = { admin: false, email: 'cliente@teste.local' };
  const equipe = { admin: true, email: null };

  const escrever = (rel: string, conteudo: string | Buffer) => {
    const abs = path.join(raiz, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, conteudo);
    return abs;
  };
  const plano = (legendaP1: string) =>
    JSON.stringify({
      objetivo: 'Teste',
      posts: [
        { id: 'P1', tipo: 'reels', titulo: 'Primeiro', legenda: legendaP1 },
        { id: 'P2', tipo: 'post', titulo: 'Segundo', legenda: 'Outra' },
      ],
    });

  beforeEach(() => {
    raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'estudio-teste-'));
    escrever('Cliente Teste/cliente.json', JSON.stringify({ slug: 'cliente-teste', nome: 'Cliente Teste', contas: { crm: '111' } }));
    escrever('Sem Conta/cliente.json', JSON.stringify({ slug: 'sem-conta', nome: 'Sem Conta' }));
    const cr = `Cliente Teste/criativos/${SEMANA}`;
    escrever(`${cr}/png/c1-dor__4x5.png`, 'a');
    escrever(`${cr}/png/c1-dor__9x16.png`, 'b');
    escrever(`${cr}/png/c2-prova__4x5.png`, 'c');
    escrever(`${cr}/aprovados.json`, JSON.stringify(['png/c1-dor__4x5.png', 'png/c1-dor__9x16.png']));
    const po = `Cliente Teste/postagens/${SEMANA}`;
    escrever(`${po}/plano.json`, plano('Legenda um'));
    escrever(`${po}/aprovados.json`, JSON.stringify(['P1']));
    banco = new BancoFalso();
    const env: Record<string, string> = { ESTUDIO_DIR: raiz, ESTUDIO_URL_SECRET: 'segredo-de-teste' };
    estudio = new EstudioService({ get: (k: string) => env[k] } as any, {} as any, banco as any);
  });

  afterEach(() => fs.rmSync(raiz, { recursive: true, force: true }));

  it('o cliente vê só a peça liberada, com os formatos agrupados no mesmo item', async () => {
    const r: any = await estudio.criativos('111', true);
    expect(r.vinculado).toBe(true);
    const s = r.semanas[0];
    expect(s.chave).toBe('_:2026-12-07');
    expect(s.pecas.map((p: any) => p.item)).toEqual(['png/c1-dor', 'png/c1-dor']);
    expect(s.avaliacoes).toEqual({});
    expect(s._versoes).toBeUndefined();
  });

  it('não deixa o cliente avaliar peça não liberada e exige texto no ajuste', async () => {
    const base = { tipo: 'criativo' as const, semana: '_:2026-12-07' };
    await expect(estudio.avaliar('111', { ...base, item: 'png/c2-prova', status: 'aprovado' }, cliente)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(estudio.avaliar('111', { ...base, item: 'png/c1-dor', status: 'ajuste', comentario: '  ' }, cliente)).rejects.toBeInstanceOf(BadRequestException);
    await expect(estudio.avaliar('111', { ...base, item: 'png/c9-nada', status: 'aprovado' }, cliente)).rejects.toBeInstanceOf(NotFoundException);
    await expect(estudio.avaliar('111', { ...base, semana: '_:2026-01-05', item: 'png/c1-dor', status: 'aprovado' }, cliente)).rejects.toBeInstanceOf(NotFoundException);
    // A equipe pode registrar a resposta mesmo antes de liberar.
    const eq = await estudio.avaliar('111', { ...base, item: 'png/c2-prova', status: 'recusado', comentario: 'Disse no WhatsApp' }, equipe);
    expect(eq.autor).toBe('equipe');
  });

  it('guarda a avaliação e marca como desatualizada quando a peça muda', async () => {
    const salva = await estudio.avaliar(
      '111',
      { tipo: 'criativo', semana: '_:2026-12-07', item: 'png/c1-dor', status: 'ajuste', comentario: 'Trocar a foto' },
      cliente,
    );
    expect(salva).toMatchObject({ status: 'ajuste', comentario: 'Trocar a foto', autor: 'cliente', desatualizada: false });

    let s: any = (await estudio.criativos('111', false) as any).semanas[0];
    expect(s.avaliacoes['png/c1-dor']).toMatchObject({ status: 'ajuste', desatualizada: false });

    const arq = path.join(raiz, 'Cliente Teste', 'criativos', SEMANA, 'png', 'c1-dor__9x16.png');
    const depois = new Date(Date.now() + 60_000);
    fs.utimesSync(arq, depois, depois);
    s = (await estudio.criativos('111', true) as any).semanas[0];
    expect(s.avaliacoes['png/c1-dor']).toMatchObject({ status: 'ajuste', desatualizada: true });

    const resumo: any = await estudio.resumo('111');
    // c1-dor (nova versão) e P1 (sem resposta) esperam o cliente.
    expect(resumo.avaliacoes).toMatchObject({ aguardando: 2, aprovados: 0, ajustes: 0, recusados: 0 });
  });

  it('semana enviada: o cliente vê todas as peças e responde; recolhida, volta a ver só as aprovadas', async () => {
    const semana = '_:2026-12-07';
    // Outra semana, ainda não enviada e sem peça aprovada: o cliente não vê.
    escrever('Cliente Teste/criativos/2026-12-14 a 2026-12-20/png/c1-novo__4x5.png', 'd');
    const itens = (r: any) => [...new Set(r.semanas[0].pecas.map((p: any) => p.item))];
    await expect(estudio.avaliar('111', { tipo: 'criativo', semana, item: 'png/c2-prova', status: 'aprovado' }, cliente))
      .rejects.toBeInstanceOf(ForbiddenException);

    const env: any = await estudio.enviarCriativos('111', semana, true);
    expect(env.semanas.find((s: any) => s.chave === semana).enviadaEm).toBeTruthy();
    let r: any = await estudio.criativos('111', true);
    expect(r.semanas.map((s: any) => s.chave)).toEqual([semana]);
    expect(itens(r)).toEqual(['png/c1-dor', 'png/c2-prova']);
    expect(r.semanas[0].pecas.every((p: any) => p.liberada)).toBe(true);

    const a = await estudio.avaliar('111', { tipo: 'criativo', semana, item: 'png/c2-prova', status: 'ajuste', comentario: 'Telefone maior' }, cliente);
    expect(a).toMatchObject({ status: 'ajuste', autor: 'cliente', desatualizada: false });

    const pc: any = await estudio.criativosParaComputador('cliente-teste');
    expect(pc.semanas.map((s: any) => s.inicio)).toEqual(['2026-12-07']);
    expect(pc.semanas[0].enviadaEm).toBeTruthy();
    const c2 = pc.semanas[0].pecas.find((p: any) => p.item === 'png/c2-prova');
    expect(c2).toMatchObject({ conceito: 'C2', liberada: true, resposta: { status: 'ajuste', comentario: 'Telefone maior', quem: 'cliente', desatualizada: false } });
    expect(c2.anuncios).toEqual([expect.stringMatching(/-C2-4x5$/)]);
    expect(JSON.stringify(pc)).not.toContain('cliente@teste.local');

    await estudio.enviarCriativos('111', semana, false);
    r = await estudio.criativos('111', true);
    expect(itens(r)).toEqual(['png/c1-dor']);
    await expect(estudio.enviarCriativos('111', '_:2026-01-05', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(estudio.criativosParaComputador('nao-existe')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('postagens: avalia a liberada e marca nova versão quando o texto muda', async () => {
    await expect(estudio.avaliar('111', { tipo: 'postagem', semana: '2026-12-07', item: 'P2', status: 'aprovado' }, cliente)).rejects.toBeInstanceOf(ForbiddenException);
    const a = await estudio.avaliar('111', { tipo: 'postagem', semana: '2026-12-07', item: 'P1', status: 'aprovado', comentario: 'Ótimo' }, cliente);
    expect(a).toMatchObject({ status: 'aprovado', autor: 'cliente', desatualizada: false });

    let r: any = await estudio.postagens('111', true);
    expect(r.semanas[0].posts.map((p: any) => p.id)).toEqual(['P1']);
    expect(r.semanas[0].posts[0].avaliacao).toMatchObject({ status: 'aprovado', desatualizada: false });
    expect(r.semanas[0].posts[0]._versao).toBeUndefined();
    let resumo: any = await estudio.resumo('111');
    expect(resumo.avaliacoes).toMatchObject({ aguardando: 1, aprovados: 1 });
    expect(resumo.avaliacoes.ultimaResposta).toBeTruthy();

    escrever(`Cliente Teste/postagens/${SEMANA}/plano.json`, plano('Legenda nova'));
    r = await estudio.postagens('111', true);
    expect(r.semanas[0].posts[0].avaliacao).toMatchObject({ desatualizada: true });
    resumo = await estudio.resumo('111');
    expect(resumo.avaliacoes).toMatchObject({ aguardando: 2, aprovados: 0 });
  });

  it('a pasta escolhida no site vale para o cliente, e cada pasta é de um cliente só', async () => {
    expect((await estudio.resumo('222') as any).codigo).toBe('sem-vinculo');
    await estudio.vincular('222', 'sem-conta');
    expect((await estudio.resumo('222') as any).cliente.slug).toBe('sem-conta');

    // Ligar a pasta do cliente 111 a outro cliente tira a pasta do 111 (o contas.crm deixa de valer).
    await estudio.vincular('333', 'cliente-teste');
    expect((await estudio.resumo('333') as any).cliente.slug).toBe('cliente-teste');
    expect((await estudio.resumo('111') as any).codigo).toBe('sem-vinculo');

    const { pastas } = await estudio.pastas();
    expect(pastas.find((p) => p.slug === 'cliente-teste')?.ligadaA).toBe('333');
    expect(pastas.find((p) => p.slug === 'sem-conta')?.ligadaA).toBe('222');
    await expect(estudio.vincular('444', 'nao-existe')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('Instagram coletado pelo servidor: miniatura sai do banco por endereço assinado', async () => {
    banco.coletas.set('111|instagram', {
      coletado: '2026-12-08T10:00:00.000Z',
      conta: { usuario: 'clienteteste', seguidores: 100 },
      posts: [{ id: '123', tipo: 'Reels', miniatura: '__midia__/123', link: 'https://www.instagram.com/p/abc/' }],
    });
    banco.midias.set('111|123', Buffer.from('jpeg'));
    const r: any = await estudio.instagram('111');
    expect(r.atualizacao.origem).toBe('servidor');
    const url = new URL(r.dados.posts[0].miniatura, 'http://api.local');
    const q = Object.fromEntries(url.searchParams.entries());
    const arq = await estudio.arquivoAssinado(q);
    expect((arq as any)?.dados.toString()).toBe('jpeg');
    // Outro cliente não consegue usar o endereço (a assinatura inclui o cliente).
    expect(await estudio.arquivoAssinado({ ...q, c: '222' })).toBeNull();
  });
});
