import { normalizarTemas } from './radar-plano';
import { aplicarRetorno, arrobaLimpa, normalizarAnalises, normalizarRelatorio, retornoDe, textoRetorno } from './radar-relatorio';

describe('relatório da pesquisa do radar', () => {
  it('limpa o @ de vários jeitos', () => {
    expect(arrobaLimpa('@Fulano.Adv')).toBe('fulano.adv');
    expect(arrobaLimpa('https://www.instagram.com/fulano_adv/?hl=pt')).toBe('fulano_adv');
    expect(arrobaLimpa('https://www.tiktok.com/@fulano')).toBe('fulano');
    expect(arrobaLimpa('não é perfil')).toBe('');
    expect(arrobaLimpa(null)).toBe('');
  });

  it('normaliza o relatório e some quando vem vazio', () => {
    expect(normalizarRelatorio(null)).toBeNull();
    expect(normalizarRelatorio({ ideia: '', base: [], passos: [] })).toBeNull();
    const r = normalizarRelatorio({
      ideia: 'Quinzena de dúvidas do INSS',
      base: ['perfil do produto', ''],
      passos: [
        { onde: 'Google', busca: 'benefício negado', porque: 'ver o que buscam', achou: '1.200 buscas', link: 'javascript:alert(1)' },
        { onde: '', achou: '' },
      ],
    });
    expect(r?.ideia).toBe('Quinzena de dúvidas do INSS');
    expect(r?.base).toEqual(['perfil do produto']);
    expect(r?.passos).toHaveLength(1);
    expect(r?.passos[0].link).toBe('');
  });

  it('normaliza as análises do site e do Google Meu Negócio', () => {
    expect(normalizarAnalises({})).toBeNull();
    const a = normalizarAnalises({
      googleMeuNegocio: { resumo: 'Perfil sem fotos', itens: [{ tipo: 'FALTA', texto: 'Fotos do escritório' }, { tipo: 'xyz', texto: 'Post semanal' }, { texto: '' }] },
    });
    expect(a?.site).toBeNull();
    expect(a?.gmn?.itens.map((i) => i.tipo)).toEqual(['falta', 'ideia']);
  });
});

describe('retorno da equipe sobre a pesquisa', () => {
  it('quero: entra nos concorrentes e na lista de queridos; não quero: sai e vai para os recusados', () => {
    let s: any = { concorrentes: ['@outro'] };
    s = aplicarRetorno(s, { tipo: 'perfil', arroba: '@Novo.Perfil', valor: 'quero' }, '2026-12-28');
    expect(s.concorrentes).toEqual(['@outro', '@novo.perfil']);
    expect(retornoDe(s).perfisQueridos).toEqual(['novo.perfil']);

    s = aplicarRetorno(s, { tipo: 'perfil', arroba: 'instagram.com/novo.perfil', valor: 'nao' }, '2026-12-28');
    expect(s.concorrentes).toEqual(['@outro']);
    expect(retornoDe(s).perfisQueridos).toEqual([]);
    expect(retornoDe(s).perfisRecusados).toEqual(['novo.perfil']);

    s = aplicarRetorno(s, { tipo: 'perfil', arroba: 'novo.perfil', valor: null }, '2026-12-28');
    expect(retornoDe(s).perfisRecusados).toEqual([]);
  });

  it('recusa @ inválido', () => {
    expect(() => aplicarRetorno({}, { tipo: 'perfil', arroba: 'nome com espaço', valor: 'quero' }, 'x')).toThrow();
  });

  it('achado certo / errado: guarda um por texto e limpa com null', () => {
    let s: any = {};
    s = aplicarRetorno(s, { tipo: 'achado', texto: 'Reels de 30s rendem mais', onde: 'Perfis', valor: 'errado', nota: 'é o contrário' }, '2026-12-28');
    s = aplicarRetorno(s, { tipo: 'achado', texto: 'Reels de 30s rendem mais', valor: 'certo' }, '2026-12-28');
    expect(retornoDe(s).achados).toHaveLength(1);
    expect(retornoDe(s).achados[0].valor).toBe('certo');
    s = aplicarRetorno(s, { tipo: 'achado', texto: 'Reels de 30s rendem mais', valor: null }, '2026-12-28');
    expect(retornoDe(s).achados).toHaveLength(0);
  });

  it('vira texto para o próximo radar (vazio quando não há nada)', () => {
    expect(textoRetorno(retornoDe({}))).toBe('');
    let s: any = aplicarRetorno({}, { tipo: 'perfil', arroba: '@ruim', valor: 'nao' }, 'x');
    s = aplicarRetorno(s, { tipo: 'achado', texto: 'Tema X em alta', valor: 'errado', nota: 'já passou' }, 'x');
    const t = textoRetorno(retornoDe(s));
    expect(t).toContain('NÃO quer');
    expect(t).toContain('@ruim');
    expect(t).toContain('Tema X em alta (equipe: já passou)');
  });
});

describe('temas do plano', () => {
  it('dá ids, tira repetidos e deixa ativo por padrão', () => {
    const t = normalizarTemas([
      'Benefício negado',
      { id: 't1', nome: 'Aposentadoria especial', produto: 'aposentadoria-especial', ativo: false },
      { nome: 'beneficio NEGADO' },
      { nome: 'Empresa', produto: 'empresa' },
      { nome: '' },
    ]);
    expect(t.map((x) => x.id)).toEqual(['t1', 't2', 't3']);
    expect(t.map((x) => x.nome)).toEqual(['Benefício negado', 'Aposentadoria especial', 'Empresa']);
    expect(t[0].ativo).toBe(true);
    expect(t[1].ativo).toBe(false);
    expect(t[1].produto).toBe('aposentadoria-especial');
    expect(t[2].produto).toBe('');
  });
});
