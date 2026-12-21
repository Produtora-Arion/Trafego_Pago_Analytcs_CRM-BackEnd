import { paraCliente } from './estudio-radar.service';
import { etapaDaVersao, proximaParaRoteiro, versaoPauta } from './estudio-util';

describe('resposta do cliente às pautas do radar', () => {
  it('versão da pauta: muda com o texto e com o roteiro, não com o status', () => {
    expect(versaoPauta({})).toBe('pauta:');
    expect(versaoPauta({ editadoEm: '2026-12-21T10:00:00.000Z' })).toBe('pauta:2026-12-21T10:00:00.000Z');
    expect(versaoPauta({ editadoEm: '2026-12-21T10:00:00.000Z', roteiroEm: '2026-12-21T11:00:00.000Z' })).toBe('roteiro:2026-12-21T11:00:00.000Z');
    expect(versaoPauta({ editadoEm: '2026-12-21T12:00:00.000Z', roteiroEm: '2026-12-21T11:00:00.000Z' })).toBe('roteiro:2026-12-21T12:00:00.000Z');
    expect(etapaDaVersao('roteiro:2026-12-21T11:00:00.000Z')).toBe('roteiro');
    expect(etapaDaVersao('pauta:')).toBe('pauta');
    expect(etapaDaVersao('')).toBe('pauta');
  });

  it('roteiro automático: a próxima aprovada pelo cliente sem roteiro, pela ordem do calendário', () => {
    const ok = (em = '2026-12-21T10:00:00.000Z') => ({ status: 'aprovado', atualizadoEm: em, desatualizada: false });
    const pautas = [
      { id: 'R1', dia: '2026-12-23', status: 'aprovada' },
      { id: 'R2', dia: '2026-12-22', status: 'aprovada' },
      { id: 'R3', dia: '2026-12-22', status: 'aprovada', roteiroEm: '2026-12-21T09:00:00.000Z' },
      { id: 'R4', dia: '2026-12-24', status: 'proposta' },
      { id: 'R10', dia: '', status: 'aprovada' },
    ];
    const respostas = {
      R1: ok(), R2: ok(), R3: ok(), R10: ok(),
      R4: { status: 'ajuste', atualizadoEm: '2026-12-21T10:00:00.000Z', desatualizada: false },
    };
    expect(proximaParaRoteiro(pautas, respostas, [])).toBe('R2');
    // R2 já foi pedida depois da aprovação: vai para R1 e, depois, R10 (sem dia fica por último).
    expect(proximaParaRoteiro(pautas, respostas, [{ id: 'R2', criadoEm: '2026-12-21T10:05:00.000Z' }])).toBe('R1');
    expect(proximaParaRoteiro(pautas, respostas, [
      { id: 'R2', criadoEm: '2026-12-21T10:05:00.000Z' },
      { id: 'R1', criadoEm: '2026-12-21T10:06:00.000Z' },
    ])).toBe('R10');
    // Pedido de antes da aprovação não conta.
    expect(proximaParaRoteiro(pautas, respostas, [{ id: 'R2', criadoEm: '2026-12-21T09:00:00.000Z' }])).toBe('R2');
    // Descartada, produzida ou resposta de uma versão anterior: não pede.
    expect(proximaParaRoteiro([{ id: 'R1', dia: '2026-12-22', status: 'descartada' }], { R1: ok() }, [])).toBeNull();
    expect(proximaParaRoteiro([{ id: 'R1', dia: '2026-12-22', status: 'produzida' }], { R1: ok() }, [])).toBeNull();
    expect(proximaParaRoteiro([{ id: 'R1', dia: '2026-12-22' }], { R1: { ...ok(), desatualizada: true } }, [])).toBeNull();
  });

  it('o cliente só vê o plano enviado, sem as descartadas e sem o que é da equipe', () => {
    const completo = {
      vinculado: true,
      chave: '2026-12-21T09:30:00.000Z',
      motor: { usa: 'computador' },
      pedidos: [{ id: 'x' }],
      custos: { totalApiUsd: 1 },
      automatico: true,
      radar: { roteiros: [{ id: 'R1', status: 'proposta' }, { id: 'R2', status: 'descartada' }] },
      respostas: { R1: { status: 'aprovado' }, R2: { status: 'recusado' } },
      envio: null as null | { em: string },
    };
    const antes = paraCliente(completo);
    expect(antes.radar).toBeNull();
    expect(antes.aguardandoEquipe).toBe(true);
    expect(antes.respostas).toEqual({});
    expect(antes.motor).toBeUndefined();
    expect(antes.custos).toBeUndefined();
    expect(antes.pedidos).toBeUndefined();

    const depois = paraCliente({ ...completo, envio: { em: '2026-12-21T10:00:00.000Z' } });
    expect(depois.radar.roteiros.map((p: any) => p.id)).toEqual(['R1']);
    expect(Object.keys(depois.respostas)).toEqual(['R1']);
    expect(depois.custos).toBeUndefined();
    expect(depois.paraCliente).toBe(true);
    // Não mexe no objeto da equipe.
    expect(completo.motor).toBeDefined();
  });
});
