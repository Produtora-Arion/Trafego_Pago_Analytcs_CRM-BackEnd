import { aplicarRemendos, chaveRadar, normalizarRadar } from './estudio-util';
import { remendoDoRoteiro } from './estudio-radar.service';
import { ganchoDaLegenda, montarDiagnostico, percentil } from './radar-diagnostico';
import { custoUsd, modelosDoAmbiente } from './radar-ia';

const post = (id: string, o: Record<string, unknown>) => ({
  id, tipo: 'reels', data: '2026-12-01', dia: 'terça', hora: '19:00', link: `https://www.instagram.com/p/${id}/`,
  legenda: `Gancho do post ${id}\nresto da legenda #tag`, alcance: 1000, curtidas: 50, comentarios: 5, salvos: 10,
  compartilhamentos: 10, seguiram: 2, visitas: 20, ...o,
});

describe('Radar v2: diagnóstico no código', () => {
  it('percentil conta empates pela metade', () => {
    expect(percentil(5, [1, 2, 3, 4])).toBe(100);
    expect(percentil(1, [1, 2, 3, 4])).toBe(13);
    expect(percentil(2, [2, 2])).toBe(50);
  });

  it('ganchoDaLegenda pega a primeira frase, sem hashtag nem @', () => {
    expect(ganchoDaLegenda('@fulana #dica\nO erro que todo mundo comete. E mais')).toBe('O erro que todo mundo comete.');
    expect(ganchoDaLegenda('')).toBe('');
  });

  it('nota os posts contra a própria conta e explica os melhores e os piores', () => {
    const posts = [
      post('A', { compartilhamentos: 80, seguiram: 20, visitas: 90 }),
      post('B', { compartilhamentos: 40, seguiram: 9 }),
      post('C', {}),
      post('D', { compartilhamentos: 2, seguiram: 0, visitas: 3, salvos: 1 }),
      post('E', { compartilhamentos: 5, tipo: 'carrossel' }),
      post('F', { compartilhamentos: 1, salvos: 0, comentarios: 0, tipo: 'carrossel' }),
    ];
    const d = montarDiagnostico({
      hoje: '2026-12-21', quinzena: { inicio: '2026-12-21', fim: '2027-01-03' },
      dados: { posts, conta: { usuario: 'cliente', seguidores: 1000 }, conta28d: { alcance: 9000 } },
      comentarios: { posts: [{ id: 'A', comentarios: [
        { texto: 'Como faço para organizar o guarda-roupa pequeno?', curtidas: 3 },
        { texto: 'amei 😍', curtidas: 9 },
        { texto: '@amiga olha isso que legal demais', curtidas: 1 },
      ] }] },
      concorrentes: { perfis: [
        { arroba: '@nicho1', seguidores: 5000, crescimento: { pct: 4 }, porSemana: 3, engajamento: 2, formatos: { reels: { n: 4, interacoesMedia: 300 } }, top: [{ gancho: 'x', tipo: 'reels', vezesMedia: 3, link: 'https://www.instagram.com/p/1/' }] },
        { arroba: '@ruim', erro: 'privado' },
      ] },
      buscas: [
        { termo: 'organizar guarda roupa', volume: 22200, meses: [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 150, 160] },
        { termo: 'divisória de gaveta', volume: 1900, meses: [100, 100, 100, 100, 100, 100] },
      ],
      aprendizados: 'Campanha de leads: o vídeo com a Fabi falando teve o menor custo por lead.',
      destaquesCampanhas: [{ tipo: 'meta', titulo: 'Melhor anúncio', texto: 'Vídeo falando' }],
      pautasAnteriores: ['Tema antigo'],
    });
    expect(d.posts.analisados).toBe(6);
    expect(d.posts.top[0].id).toBe('A');
    expect(d.posts.top[0].motivo).toMatch(/melhor que/);
    expect(d.posts.piores.map((p) => p.id)).toContain('F');
    expect(d.posts.porFormato.map((f) => f.grupo)).toEqual(expect.arrayContaining(['reels', 'carrossel']));
    // Comentário sem conteúdo sai; @ sai do texto; pergunta vem primeiro.
    expect(d.perguntas.lista[0].texto).toMatch(/^Como faço/);
    expect(d.perguntas.lista.some((c) => /@/.test(c.texto))).toBe(false);
    expect(d.perguntas.lista.some((c) => c.texto.startsWith('amei'))).toBe(false);
    expect(d.nicho).toHaveLength(1);
    expect(d.nicho[0].melhorFormato).toBe('reels');
    expect(d.buscas.termos[0].termo).toBe('organizar guarda roupa');
    expect(d.buscas.subindo.map((b) => b.termo)).toEqual(['organizar guarda roupa']);
    expect(d.buscas.termos.find((b) => b.termo === 'divisória de gaveta')?.tendencia).toBe('estável');
    expect(d.campanhas.destaques).toHaveLength(1);
  });

  it('sem posts nem coletas, devolve um diagnóstico vazio (sem quebrar)', () => {
    const d = montarDiagnostico({
      hoje: '2026-12-21', quinzena: { inicio: '2026-12-21', fim: '2027-01-03' }, dados: null, comentarios: null,
      concorrentes: null, buscas: null, aprendizados: '', destaquesCampanhas: [], pautasAnteriores: [],
    });
    expect(d.posts.top).toEqual([]);
    expect(d.posts.piores).toEqual([]);
    expect(d.conta).toBeNull();
  });
});

describe('Radar v2: formato, edições e roteiros', () => {
  const v2 = {
    versao: 2, atualizadoEm: '2026-12-21T09:30:00.000Z', quinzena: { inicio: '2026-12-21', fim: '2027-01-03' },
    resumo: 'x', emAlta: [{ tema: 'Guarda-roupa', porque: 'busca', sinal: 'busca', numero: '22.200/mês' }],
    blog: [{ titulo: 'Como organizar', buscas: '1900' }],
    roteiros: [
      { id: 'r1', dia: '2026-12-22', hora: '7h30', formato: 'reels', pilar: 'Conexão', estilo: 'fala-editada', ganchos: ['A', 'B'], titulo: 'T1' },
      { id: 'R2', dia: 'amanhã', formato: 'stories', partes: [{ rotulo: 'Tela 1', tela: 'oi', figurinha: 'enquete' }] },
      { id: 'R2', formato: 'inventado', pilar: 'qualquer' },
    ],
  };

  it('normalizarRadar entende o v2 e confere cada campo', () => {
    const r = normalizarRadar(v2)!;
    expect(r.versao).toBe(2);
    expect(r.atualizado).toBe('2026-12-21');
    expect(chaveRadar(r)).toBe('2026-12-21T09:30:00.000Z');
    const [a, b, c] = r.roteiros;
    expect(a).toMatchObject({ id: 'R1', hora: '07:30', pilar: 'conexao', estilo: 'fala-editada', gancho: 'A', ganchos: ['A', 'B'], status: 'proposta' });
    expect(b.dia).toBe('');
    expect(b.partes[0]).toMatchObject({ rotulo: 'Tela 1', tela: 'oi', figurinha: 'enquete' });
    expect(c.id).toBe('R3');
    expect(c.formato).toBe('post');
    expect(c.pilar).toBe('');
    expect(r.blog[0].buscas).toBe(1900);
    expect(r.emAlta[0].tema).toBe('Guarda-roupa');
  });

  it('normalizarRadar continua lendo o radar v1 (roteiros sem dia)', () => {
    const r = normalizarRadar({ atualizado: '2026-12-05', roteiros: [{ id: 'R1', formato: 'carrossel', gancho: 'G', partes: ['card 1'] }] })!;
    expect(r.versao).toBe(1);
    expect(chaveRadar(r)).toBe('2026-12-05');
    expect(r.roteiros[0]).toMatchObject({ dia: '', gancho: 'G', ganchos: ['G'], partes: [{ tela: 'card 1' }] });
  });

  it('aplicarRemendos: o roteiro do Claude e a edição mais nova valem por cima', () => {
    const r = normalizarRadar(v2)!;
    const roteiro = remendoDoRoteiro('R1', '2026-12-21T10:00:00.000Z', {
      gancho: 'A melhorado', partes: [{ rotulo: '0–3 s', fala: 'Oi' }], legenda: 'L', kit: { local: 'sala', tomadas: ['b-roll'] },
    }, { titulo: 'T1 novo', ganchos: [] });
    const edicao = { id: 'R1', em: '2026-12-21T11:00:00.000Z', campos: { legenda: 'L editada', status: 'descartada' } };
    const final = aplicarRemendos(r, [edicao, roteiro]);
    const p = final.roteiros[0];
    expect(p.titulo).toBe('T1 novo');
    expect(p.gancho).toBe('A melhorado');
    expect(p.ganchos[0]).toBe('A melhorado');
    expect(p.partes[0].fala).toBe('Oi');
    expect(p.kit?.tomadas).toEqual(['b-roll']);
    expect(p.legenda).toBe('L editada');
    expect(p.status).toBe('descartada');
    expect(p.roteiroEm).toBe('2026-12-21T10:00:00.000Z');
    expect(final.roteiros[1]).toEqual(r.roteiros[1]);
  });
});

describe('Radar v2: modelos e custo', () => {
  it('modelos por tarefa vêm do ambiente, com padrão', () => {
    expect(modelosDoAmbiente(() => undefined)).toEqual({ plano: 'claude-opus-5-5', roteiro: 'claude-sonnet-5-5', barato: 'claude-haiku-5-5' });
    const env: Record<string, string> = { ESTUDIO_CLAUDE_MODELO: 'claude-opus-5', ESTUDIO_MODELO_ROTEIRO: 'claude-opus-5-5' };
    expect(modelosDoAmbiente((k) => env[k])).toMatchObject({ plano: 'claude-opus-5', roteiro: 'claude-opus-5-5' });
  });

  it('custoUsd soma entrada, saída, cache e buscas pela tabela', () => {
    // Opus 5.5: 10k entrada ($0,04) + 5k saída ($0,10) + 100k cache lido ($0,02) + 2 buscas ($0,02)
    expect(custoUsd('claude-opus-5-5', { entrada: 10_000, saida: 5_000, buscas: 2, cacheLeitura: 100_000 })).toBeCloseTo(0.18, 4);
    expect(custoUsd('claude-haiku-5-5', { entrada: 1_000_000, saida: 0, buscas: 0 })).toBeCloseTo(0.1, 4);
  });
});
