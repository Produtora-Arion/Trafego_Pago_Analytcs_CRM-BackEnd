import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { FonteLocal } from './estudio-fonte';
import { EstudioIdeiasService } from './estudio-ideias.service';

/** O serviço gravando de verdade numa pasta temporária (a mesma fonte "local" do desenvolvimento). */
describe('ideias de criativos: gravação na pasta do cliente', () => {
  let raiz: string;
  let s: EstudioIdeiasService;
  const EM = '2026-12-30T10:00:00.000Z';
  const ler = (nome: string) => JSON.parse(fs.readFileSync(path.join(raiz, 'Cliente', 'ideias', nome), 'utf8'));

  beforeEach(() => {
    raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ideias-'));
    fs.mkdirSync(path.join(raiz, 'Cliente', 'ideias'), { recursive: true });
    fs.writeFileSync(path.join(raiz, 'Cliente', 'ideias', 'ideias.json'), JSON.stringify({
      atualizadoEm: EM, ideias: [{ id: 'I1', tipo: 'imagem', titulo: 'Para quem é' }, { id: 'I2', tipo: 'video', titulo: 'Lousa' }],
    }));
    const fonte = new FonteLocal(raiz);
    const estudio = {
      arquivos: fonte,
      clienteDo: async (id: string) => (id === '1' ? { pasta: 'Cliente', slug: 'cliente', ficha: {} } : null),
      lerTexto: (rel: string) => fonte.lerTexto(rel),
      lerJson: async (rel: string) => { const t = await fonte.lerTexto(rel); return t ? JSON.parse(t) : null; },
      produtosDoCliente: async () => [{ slug: 'p', nome: 'Produto P' }],
      urlArquivo: (_c: string, rel: string) => `/assinado/${rel}`,
    };
    s = new EstudioIdeiasService(estudio as any);
  });
  afterEach(() => fs.rmSync(raiz, { recursive: true, force: true }));

  it('sem vínculo não mostra nada; com vínculo traz a rodada, as buscas e os nomes dos modelos', async () => {
    expect(await s.ideias('2')).toEqual({ vinculado: false });
    const r: any = await s.ideias('1');
    expect(r.rodada.ideias).toHaveLength(2);
    expect(r.buscas[0].termo).toBe('Produto P');
    expect(r.modelos['para-quem']).toBe('É para quem');
    expect(r.anuncios).toEqual([]);
  });

  it('escolhas ao mesmo tempo não se perdem; rodada velha e ideia que não existe são recusadas', async () => {
    await Promise.all([s.escolher('1', { rodada: EM, id: 'I1', valor: 'quero' }), s.escolher('1', { rodada: EM, id: 'I2', valor: 'nao', nota: 'já fizemos' })]);
    expect(((await s.ideias('1')) as any).escolhas).toEqual({ I1: { valor: 'quero', nota: '' }, I2: { valor: 'nao', nota: 'já fizemos' } });
    await s.escolher('1', { rodada: EM, id: 'I1', valor: null });
    expect(ler('escolhas.json').itens.map((e: any) => e.titulo)).toEqual(['Lousa']);
    await expect(s.escolher('1', { rodada: 'outra', id: 'I1', valor: 'quero' })).rejects.toThrow(/mais nova/);
    await expect(s.escolher('1', { rodada: EM, id: 'I9', valor: 'quero' })).rejects.toThrow(/não encontrada/);
  });

  it('guarda o anúncio, recebe o print e tira sem apagar a imagem', async () => {
    const a = await s.guardarAnuncio('1', { anunciante: 'Escritório X', link: 'https://www.facebook.com/ads/library/?id=9', desde: '2026-10-01' });
    expect(a.bom).toBe(true);
    await expect(s.guardarAnuncio('1', { anunciante: 'Y', link: 'https://www.facebook.com/ads/library/?id=9' })).rejects.toThrow(/já está guardado/);
    await expect(s.receberPrint('1', a.id, 'pagina.html', Readable.from([Buffer.from('x')]))).rejects.toThrow(/imagem/);
    await expect(s.receberPrint('1', 'nao-tem', 'p.png', Readable.from([Buffer.from('x')]))).rejects.toThrow(/não encontrado/);
    const com = await s.receberPrint('1', a.id, '..\\..\\Captura de tela.PNG', Readable.from([Buffer.from('imagem')]));
    const nome = ler('anuncios.json').itens[0].print;
    expect(nome).toMatch(new RegExp(`^${a.id}-[a-z0-9]+\\.png$`));
    expect(com.print).toBe(`/assinado/Cliente/ideias/anuncios/${nome}`);
    expect(fs.readFileSync(path.join(raiz, 'Cliente', 'ideias', 'anuncios', nome), 'utf8')).toBe('imagem');
    await s.tirarAnuncio('1', a.id);
    expect(ler('anuncios.json').itens).toEqual([]);
    expect(fs.existsSync(path.join(raiz, 'Cliente', 'ideias', 'anuncios', '_lixeira', nome))).toBe(true);
  });

  it('arquivo com erro de formato não é sobrescrito', async () => {
    const arq = path.join(raiz, 'Cliente', 'ideias', 'anuncios.json');
    fs.writeFileSync(arq, '{ "itens": [ quebrado');
    await expect(s.guardarAnuncio('1', { anunciante: 'X' })).rejects.toThrow(/erro de formato/);
    expect(fs.readFileSync(arq, 'utf8')).toContain('quebrado');
  });
});
