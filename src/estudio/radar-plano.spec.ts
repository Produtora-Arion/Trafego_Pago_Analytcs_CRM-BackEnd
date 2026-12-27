import { normalizarPauta, normalizarRadar } from './estudio-util';
import { paraCliente } from './estudio-radar.service';
import {
  diaDaSemana, mixDasPautas, normalizarMix, normalizarPlanoSocial, planoCalculado, prefixoDeSerie, remendosDeNome, remendosDoReplano,
  renomeadas, serieDaPauta, travada,
} from './radar-plano';

const pauta = (x: any) => normalizarPauta(x, x.id);

describe('plano de social media', () => {
  it('lê o dia da semana de vários jeitos', () => {
    expect(diaDaSemana('Quarta-feira')).toBe('quarta');
    expect(diaDaSemana('toda sex')).toBe('sexta');
    expect(diaDaSemana('sábado')).toBe('sábado');
    expect(diaDaSemana('1x por semana')).toBe('');
  });

  it('o mix sempre soma 100 (vazio = o padrão do método)', () => {
    expect(normalizarMix({})).toEqual({ conteudo: 60, pessoal: 25, convite: 15 });
    const m = normalizarMix({ conteudo: 2, pessoal: 1, convite: 1 });
    expect(m.conteudo + m.pessoal + m.convite).toBe(100);
    expect(m.conteudo).toBe(50);
  });

  it('normaliza as séries com ids estáveis e sem repetir', () => {
    const p = normalizarPlanoSocial({ ideia: 'x', series: [{ id: 's2', nome: 'A', dia: 'seg' }, { id: 's2', nome: 'B' }, { nome: '' }] })!;
    expect(p.series.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(p.series[0].dia).toBe('segunda');
  });

  it('o radar antigo vira plano: a série dele e os começos de título que se repetem', () => {
    expect(prefixoDeSerie('Mito × verdade: o recesso não pausa o prazo')).toBe('Mito × verdade');
    expect(prefixoDeSerie('Como pedir a revisão')).toBe('');
    const radar = normalizarRadar({
      versao: 2,
      serie: { nome: 'Negado, e agora?', ideia: 'a Dra. explica um motivo de negativa', dia: 'segunda' },
      roteiros: [
        { id: 'R1', dia: '2026-12-28', formato: 'reels', pilar: 'alcance', serie: true, titulo: 'Negado, e agora?: falta de carência' },
        { id: 'R2', dia: '2026-12-29', formato: 'carrossel', pilar: 'autoridade', titulo: 'Mito × verdade: o recesso não pausa o prazo' },
        { id: 'R3', dia: '2027-01-05', formato: 'carrossel', pilar: 'conexao', titulo: 'Mito × verdade: quem trabalha não recebe' },
        { id: 'R4', dia: '2026-12-30', formato: 'stories', pilar: 'conversao', titulo: 'Caixinha de perguntas' },
      ],
    })!;
    const p = planoCalculado(radar);
    expect(p.series.map((s) => s.nome)).toEqual(['Negado, e agora?', 'Mito × verdade']);
    expect(p.series[1]).toMatchObject({ id: 's2', dia: 'terça', formato: 'carrossel' });
    expect(p.mix).toEqual({ conteudo: 50, pessoal: 25, convite: 25 });
    expect(serieDaPauta(radar.roteiros[2], p)?.id).toBe('s2');
    expect(mixDasPautas([])).toBeNull();
  });

  it('renomear a série troca o nome nos posts de hoje em diante, sem pedir nova resposta do cliente', () => {
    const antes = normalizarPlanoSocial({ series: [{ id: 's1', nome: 'Negado, e agora?' }] })!;
    const depois = normalizarPlanoSocial({ series: [{ id: 's1', nome: 'Negou? Calma' }] })!;
    const trocas = renomeadas(antes, depois);
    expect(trocas).toEqual([{ id: 's1', de: 'Negado, e agora?', para: 'Negou? Calma' }]);
    const pautas = [
      pauta({ id: 'R1', dia: '2026-12-20', titulo: 'Negado, e agora?: carência' }),
      pauta({ id: 'R2', dia: '2026-12-28', titulo: 'Negado, e agora?: perícia', legenda: 'Hoje no negado, E AGORA?…', partes: [{ fala: 'Negado, e agora? Calma.' }] }),
      pauta({ id: 'R3', dia: '2026-12-29', titulo: 'Outro tema' }),
    ];
    const r = remendosDeNome(pautas, trocas, depois, '2026-12-26', '2026-12-26T10:00:00.000Z');
    expect(r.map((x) => x.id)).toEqual(['R2']);
    expect(r[0].campos.titulo).toBe('Negou? Calma: perícia');
    expect(r[0].campos.legenda).toBe('Hoje no Negou? Calma…');
    expect((r[0].campos.partes as any[])[0].fala).toBe('Negou? Calma Calma.');
    expect(r[0].campos.serieId).toBe('s1');
    expect(r[0].campos.editadoEm).toBeUndefined();
  });

  it('refazer só mexe nas pautas livres e limpa o roteiro velho', () => {
    const hoje = '2026-12-26';
    expect(travada({ dia: '2026-12-20', status: 'proposta' }, false, hoje)).toBe(true);
    expect(travada({ dia: '2026-12-28', status: 'aprovada' }, false, hoje)).toBe(true);
    expect(travada({ dia: '2026-12-28', status: 'proposta' }, true, hoje)).toBe(true);
    expect(travada({ dia: '2026-12-28', status: 'proposta' }, false, hoje)).toBe(false);
    const r = remendosDoReplano(
      { pautas: [{ id: 'r5', titulo: 'Novo', dia: '2027-01-01', serieId: 's1' }, { id: 'R6', titulo: 'Travada' }] },
      new Set(['R5']),
      '2026-12-26T10:00:00.000Z',
    );
    expect(r).toHaveLength(1);
    expect(r[0].campos).toMatchObject({ titulo: 'Novo', serieId: 's1', roteiroEm: '', partes: [], editadoEm: '2026-12-26T10:00:00.000Z' });
    expect(r[0].campos.dia).toBeUndefined();
  });

  it('a pauta guarda as ideias de visual; o cliente não recebe o porquê nem a origem da ideia', () => {
    const p = pauta({ id: 'R1', titulo: 't', visual: { arte: 'calendário de dezembro', fotos: 'a Dra. no escritório' }, porque: 'x', fonte: 'padrão do @perfil' });
    expect(p.visual).toEqual({ arte: 'calendário de dezembro', fotos: ['a Dra. no escritório'], fundos: [] });
    const c = paraCliente({ radar: { roteiros: [p] }, envio: { em: 'x' }, respostas: {} });
    expect(c.radar.roteiros[0]).toMatchObject({ porque: '', fonte: '', visual: { arte: 'calendário de dezembro' } });
  });
});
