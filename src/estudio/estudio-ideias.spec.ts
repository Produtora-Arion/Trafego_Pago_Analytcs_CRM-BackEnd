import {
  anuncioNovo, aplicarEscolha, buscasDaBiblioteca, criadasDaRodada, diasNoAr, linkBiblioteca, normalizarAnuncios, normalizarEscolhas, normalizarRodada,
} from './estudio-ideias';

const HOJE = '2026-12-30';
const ideia = (id: string, extra: any = {}) => ({ id, tipo: 'video', modelo: 'lousa', titulo: `Ideia ${id}`, ganchos: [{ tipo: 'erro', texto: 'Um gancho' }], ...extra });

describe('rodada de ideias', () => {
  it('sem ideia válida não há rodada', () => {
    expect(normalizarRodada(null)).toBeNull();
    expect(normalizarRodada({ ideias: [{ id: 'X1', tipo: 'video', titulo: 'a' }, { id: 'I1', tipo: 'podcast', titulo: 'a' }, { id: 'I2', tipo: 'video' }] })).toBeNull();
  });

  it('tira ideia repetida, limpa link perigoso e conta os dias no ar', () => {
    const r = normalizarRodada({
      atualizadoEm: '2026-12-30T10:00:00.000Z', meta: 'venda', padroes: ['a', '', 3],
      ideias: [ideia('i1'), ideia('I1', { titulo: 'outra' }), ideia('I2', { foto: { origem: 'banco', quem: 'pedreiro' }, roteiro: [{}, { fala: 'oi' }] })],
      anuncios: [
        { anunciante: 'A', link: 'javascript:alert(1)', desde: '2026-11-30' },
        { anunciante: 'B', link: 'https://www.facebook.com/ads/library/?id=1', desde: '2026-12-20' },
        { anunciante: 'C', desde: 'ontem' },
      ],
      ativos: [{ nome: 'x', serve: ['i2', 'zz'] }],
    }, HOJE);
    expect(r?.ideias.map((i) => i.id)).toEqual(['I1', 'I2']);
    expect(r?.ideias[1].foto.origem).toBe('');
    expect(r?.ideias[1].roteiro).toHaveLength(1);
    expect(r?.meta).toBe('venda');
    expect(r?.padroes).toEqual(['a', '3']);
    expect(r?.anuncios.map((a) => [a.link, a.dias, a.bom])).toEqual([['', 30, true], ['https://www.facebook.com/ads/library/?id=1', 10, false], ['', null, false]]);
    expect(r?.ativos[0].serve).toEqual(['I2']);
  });

  it('conta os dias só com data que existe e já passou', () => {
    expect(diasNoAr(HOJE, HOJE)).toBe(0);
    expect(diasNoAr('2027-01-02', HOJE)).toBeNull();
    expect(diasNoAr('2026-13-40', HOJE)).toBeNull();
  });
});

describe('buscas da biblioteca', () => {
  it('monta o link com ativos no Brasil há mais de 30 dias', () => {
    const u = new URL(linkBiblioteca('auxílio negado & INSS', 'termo', HOJE));
    expect(u.origin + u.pathname).toBe('https://www.facebook.com/ads/library/');
    expect(u.searchParams.get('q')).toBe('auxílio negado & INSS');
    expect(u.searchParams.get('active_status')).toBe('active');
    expect(u.searchParams.get('country')).toBe('BR');
    expect(u.searchParams.get('start_date[max]')).toBe('2026-11-30');
  });

  it('usa as da rodada; sem elas, os produtos e os concorrentes, sem repetir', () => {
    const daRodada = buscasDaBiblioteca({ buscas: [{ nome: 'n', termo: 't', area: 'outra' }, { nome: 'sem termo' }] }, { concorrentes: [{ nome: 'Z' }] }, [], HOJE);
    expect(daRodada.map((b) => [b.termo, b.area, b.tipo])).toEqual([['t', 'outra', 'termo']]);
    const apoio = buscasDaBiblioteca(null, { concorrentes: [{ nome: 'Escritório Z' }, { nome: 'escritório z' }] }, [{ nome: 'Benefício negado' }], HOJE);
    expect(apoio.map((b) => [b.termo, b.tipo])).toEqual([['Benefício negado', 'termo'], ['Escritório Z', 'anunciante']]);
  });
});

describe('anúncios guardados', () => {
  it('recusa sem anunciante, link estranho e data no futuro', () => {
    const agora = new Date('2026-12-30T15:00:00Z');
    expect(anuncioNovo({ anunciante: ' ' }, 'a1', agora)).toMatch(/de quem/);
    expect(anuncioNovo({ anunciante: 'X', link: 'ftp://x' }, 'a1', agora)).toMatch(/https/);
    expect(anuncioNovo({ anunciante: 'X', desde: '2027-02-01' }, 'a1', agora)).toMatch(/futuro/);
    expect(anuncioNovo({ anunciante: 'X  Y', link: 'https://a.com', desde: '2026-10-01', nota: 'bom' }, 'a1', agora))
      .toEqual({ id: 'a1', anunciante: 'X Y', link: 'https://a.com', desde: '2026-10-01', nota: 'bom', print: '', em: agora.toISOString() });
  });

  it('não aceita print com caminho nem id repetido', () => {
    const r = normalizarAnuncios({ itens: [{ id: 'a1', print: '../../segredo.png' }, { id: 'a1' }, { id: 'a2', print: 'a2-1.png' }, { id: 'a3', print: 'x.html' }, { id: '../a' }] });
    expect(r.map((a) => [a.id, a.print])).toEqual([['a1', ''], ['a2', 'a2-1.png'], ['a3', '']]);
  });
});

describe('quero e não quero', () => {
  it('troca, apaga e não mistura rodadas', () => {
    const i = { id: 'I1', titulo: 'Lousa do prazo' };
    let l = aplicarEscolha([], 'r1', i, 'quero');
    l = aplicarEscolha(l, 'r2', i, 'nao', 'já fizemos');
    l = aplicarEscolha(l, 'r1', i, 'nao');
    expect(l.map((e) => [e.rodada, e.valor, e.nota])).toEqual([['r2', 'nao', 'já fizemos'], ['r1', 'nao', '']]);
    expect(aplicarEscolha(l, 'r1', i, null)).toHaveLength(1);
    expect(normalizarEscolhas({ itens: [...l, { valor: 'talvez', titulo: 'x' }, { valor: 'quero' }] })).toHaveLength(2);
  });

  it('mostra em que semana a ideia virou pedido, só da rodada da vez', () => {
    const d = { itens: [{ rodada: 'r1', id: 'I1', semana: '2027-01-04', produto: 'p' }, { rodada: 'r0', id: 'I2', semana: '2027-01-04' }] };
    expect(criadasDaRodada(d, 'r1')).toEqual([{ id: 'I1', semana: '2027-01-04', produto: 'p' }]);
    expect(criadasDaRodada(d, '')).toEqual([]);
  });
});
