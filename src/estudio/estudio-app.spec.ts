import { lerFaixa } from './estudio-fonte';
import { lerSecoes } from './estudio-app.service';
import { EstudioTrabalhosService } from './estudio-trabalhos.service';

const config = (env: Record<string, string>) => ({ get: (k: string) => env[k] }) as any;
const TOKEN = 'a'.repeat(48);

describe('Estúdio completo no site: peças sem banco', () => {
  it('faixa de bytes do player de vídeo', () => {
    expect(lerFaixa('bytes=0-99', 1000)).toEqual({ ini: 0, fim: 99 });
    expect(lerFaixa('bytes=900-', 1000)).toEqual({ ini: 900, fim: 999 });
    expect(lerFaixa('bytes=-100', 1000)).toEqual({ ini: 900, fim: 999 });
    expect(lerFaixa('bytes=0-5000', 1000)).toEqual({ ini: 0, fim: 999 });
    expect(lerFaixa('bytes=2000-', 1000)).toBe('invalida');
    expect(lerFaixa(undefined, 1000)).toBeNull();
    expect(lerFaixa('linhas=0-1', 1000)).toBeNull();
  });

  it('token do computador do estúdio: sem token ou curto não liga; só o certo passa', () => {
    expect(new EstudioTrabalhosService(config({}), {} as any).tokenValido(`Bearer ${TOKEN}`)).toBe(false);
    expect(new EstudioTrabalhosService(config({ ESTUDIO_TRABALHADOR_TOKEN: 'curto' }), {} as any).tokenValido('Bearer curto')).toBe(false);
    const t = new EstudioTrabalhosService(config({ ESTUDIO_TRABALHADOR_TOKEN: TOKEN }), {} as any);
    expect(t.tokenValido(`Bearer ${TOKEN}`)).toBe(true);
    expect(t.tokenValido(TOKEN)).toBe(true);
    expect(t.tokenValido(`Bearer ${'b'.repeat(48)}`)).toBe(false);
    expect(t.tokenValido(undefined)).toBe(false);
    expect(t.tokenValido('Bearer ')).toBe(false);
  });

  it('pedido na fila aparece para a tela como rodando, com o aviso de que espera o computador', () => {
    const t = new EstudioTrabalhosService(config({ ESTUDIO_TRABALHADOR_TOKEN: TOKEN }), {} as any);
    const base = {
      id: 'x1', customerId: '111', slug: 'cliente', acao: 'ajustes', params: { inicio: '2026-12-14', produto: 'ir', esperar: [] },
      etapas: [], resumo: '', erro: '', saida: '', custoUsd: null, pedidoParar: false, trabalhador: null,
      criadoEm: '2026-12-14T10:00:00.000Z', iniciadoEm: null, fimEm: null, atualizadoEm: '2026-12-14T10:00:00.000Z',
    };
    const fila = t.publico({ ...base, status: 'fila' } as any);
    expect(fila).toMatchObject({ status: 'rodando', naFila: true, inicio: '2026-12-14', produto: 'ir', acao: 'ajustes' });
    expect(fila.etapas[0].texto).toMatch(/Na fila/);
    expect(t.publico({ ...base, status: 'parado' } as any).status).toBe('erro');
    expect(t.publico({ ...base, status: 'ok' } as any)).toMatchObject({ status: 'ok', naFila: false });
  });

  it('seções do perfil: lê pelos títulos e aceita os nomes antigos', () => {
    const md = '# Perfil\n\n## Quem é\nEscritório de advocacia.\n\n## O que faz\nAposentadoria.\n';
    const secoes = lerSecoes(md, 'empresa') as any;
    const texto = JSON.stringify(secoes);
    expect(texto).toContain('Escritório de advocacia.');
    expect(texto).toContain('Produtos e serviços');
    expect(texto).toContain('Aposentadoria.');
  });
});
