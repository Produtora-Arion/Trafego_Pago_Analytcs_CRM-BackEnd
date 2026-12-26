import { paraCliente } from './estudio-radar.service';
import { PLAYBOOK } from './radar-playbook';
import { RITMOS, frequenciaDe, frequenciaDoRitmo, ritmoDe, textoRitmo } from './radar-ritmo';

describe('Ritmo do plano (completo ou começo leve)', () => {
  it('sem escolha, o ritmo é o completo', () => {
    expect(ritmoDe({})).toBe('completo');
    expect(ritmoDe(null)).toBe('completo');
    expect(ritmoDe({ ritmo: 'qualquer' })).toBe('completo');
    expect(ritmoDe({ ritmo: 'leve' })).toBe('leve');
  });

  it('o começo leve tem 3 posts no feed e stories em 3 dias por semana', () => {
    const f = RITMOS.leve.frequencia;
    expect(f.reels + f.carrossel + f.post + f.tiktok).toBe(3);
    expect(f.stories).toBe(3);
    expect(RITMOS.completo.frequencia.stories).toBe(7);
  });

  it('trocar para o completo mantém o TikTok combinado; o leve zera', () => {
    expect(frequenciaDoRitmo('completo', { tiktok: 2 }).tiktok).toBe(2);
    expect(frequenciaDoRitmo('leve', { tiktok: 2 }).tiktok).toBe(0);
  });

  it('a frequência combinada vale no lugar da do ritmo', () => {
    expect(frequenciaDe({ ritmo: 'leve' })).toEqual({ frequencia: RITMOS.leve.frequencia, combinada: false });
    const r = frequenciaDe({ ritmo: 'leve', frequencia: { reels: '2', stories: 40 } });
    expect(r.combinada).toBe(true);
    expect(r.frequencia).toMatchObject({ reels: 2, carrossel: 0, stories: 21 });
  });

  it('o método tem as duas cadências e o texto do pedido diz qual seguir', () => {
    expect(PLAYBOOK).toContain('### Completo');
    expect(PLAYBOOK).toContain('### Começo leve');
    expect(textoRitmo('leve')).toContain('Começo leve');
    expect(textoRitmo('completo')).toContain('Completo');
  });

  it('o cliente logado não recebe o ritmo', () => {
    expect(paraCliente({ ritmo: { ritmo: 'leve' }, radar: null }).ritmo).toBeUndefined();
  });
});
