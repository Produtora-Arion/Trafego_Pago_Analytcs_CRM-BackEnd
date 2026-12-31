import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { FonteDrive } from './estudio-fonte';
import { EstudioGravacoesService, PEDACO } from './estudio-gravacoes.service';
import { gravacaoDoArquivo, lerRoteiros, nomeDaGravacao } from './estudio-roteiros';
import { EstudioService } from './estudio.service';

const VARIOS = `# Roteiros · Semana 28/12 a 3/01 · 26S53 · Benefício (BN)

Três vídeos curtos. **Quem fala: a Dra. Ana, para a câmera.** A pessoa real converte mais que a cena de IA.

**Gravação (os 3 numa sessão só):** celular na vertical, luz da janela. **B-roll (uma vez):** mãos com a carta.

**Edição:** legenda em dourado #ddc478.

---

## 26S53-BN-C1F-9x16 · Negado na perícia
- **Objetivo:** levar ao formulário.
- **Persona:** quem trabalha, de 40 a 60 anos.
- **Duração:** 28 s · **Capa:** \`png/c1f-video__9x16.png\` (fundo preto)
- **Ganchos para gravar:** "A perícia negou. E agora?" / "Guarde esta carta."

| Tempo | Fala | Texto na tela | Cena |
|---|---|---|---|
| 0–3 s | Muita gente ouve da perícia que está apta. | A perícia disse “apto”. | Plano médio |
| 3–8 s | O caminho está na carta. | Leia a carta | B-roll: carta |

**Legenda do anúncio:** a do C1 versão A, no \`copy.md\`.

## 26S53-BN-C2F-9x16 · Três caminhos
- **Duração:** 27 s

| Tempo | Fala | Texto na tela | Cena |
|---|---|---|---|
| 0–3 s | Existem três caminhos. | 3 caminhos | Mesa |

## Cuidados (OAB e Meta)
- Sem promessa de resultado.
- **A Dra. valida antes de gravar:** os três caminhos.
`;

const UM = `# Roteiro · C1 · Insalubridade não basta

- **Quem fala:** Dr. Beto
- **Duração:** cerca de 30 segundos
- **Objetivo:** segredo da equipe

| Tempo | Fala | Texto na tela |
|---|---|---|
| 0–4 s | Receber insalubridade não garante. | Não garante |

## Como gravar
- Celular na vertical.
- Gravar 3 vezes.

## Na edição
- Trocar a capa.
`;

describe('roteiros.md → o que o cliente lê', () => {
  it('lê um bloco por vídeo, com o que vale para todos, e deixa as notas da equipe de fora', () => {
    const r = lerRoteiros(VARIOS);
    expect([...r.keys()]).toEqual(['C1F', 'C2F']);
    expect(r.get('C1F')).toEqual({
      conceito: 'C1F', titulo: 'Negado na perícia', quemFala: 'a Dra. Ana, para a câmera.', duracao: '28 s',
      ganchos: ['A perícia negou. E agora?', 'Guarde esta carta.'],
      partes: [
        { tempo: '0–3 s', fala: 'Muita gente ouve da perícia que está apta.', tela: 'A perícia disse “apto”.', cena: 'Plano médio' },
        { tempo: '3–8 s', fala: 'O caminho está na carta.', tela: 'Leia a carta', cena: 'B-roll: carta' },
      ],
      gravar: ['celular na vertical, luz da janela.'], apoio: ['mãos com a carta.'], conferir: ['os três caminhos.'],
    });
    const tudo = JSON.stringify([...r.values()]);
    for (const interno of ['formulário', '40 a 60', 'ddc478', 'copy.md', 'promessa', 'fundo preto', 'converte']) expect(tudo).not.toContain(interno);
  });

  it('um vídeo só, com as seções abaixo dele e sem a coluna Cena', () => {
    const r = lerRoteiros(UM.replace(/\n/g, '\r\n')).get('C1')!;
    expect(r).toMatchObject({ titulo: 'Insalubridade não basta', quemFala: 'Dr. Beto', gravar: ['Celular na vertical.', 'Gravar 3 vezes.'] });
    expect(r.partes).toEqual([{ tempo: '0–4 s', fala: 'Receber insalubridade não garante.', tela: 'Não garante', cena: '' }]);
    expect(JSON.stringify(r)).not.toMatch(/segredo|capa/);
  });

  it('sem arquivo ou sem tabela de falas, não há roteiro', () => {
    expect(lerRoteiros(null).size).toBe(0);
    expect(lerRoteiros('## C1 · Só o título\n- **Duração:** 20 s').size).toBe(0);
  });

  it('nome da gravação: limpo, com o conceito, sem repetir e só vídeo ou áudio', () => {
    expect(nomeDaGravacao('C1F', 'C:\\fotos\\IMG 1.MOV', [])).toBe('C1F__IMG 1.mov');
    expect(nomeDaGravacao('C1F', '../../..mal"o.mp4', [])).toBe('C1F__malo.mp4');
    expect(nomeDaGravacao('C1F', 'a.mp4', ['C1F__a.mp4', 'C1F__a-2.mp4'])).toBe('C1F__a-3.mp4');
    expect(nomeDaGravacao('C1F', 'virus.exe', [])).toBeNull();
    expect(gravacaoDoArquivo('C1F__a.mp4')).toEqual({ conceito: 'C1F', nome: 'a.mp4' });
    expect(gravacaoDoArquivo('C1F__a.mp4.parte')).toBeNull();
  });
});

describe('ganchos do roteiro', () => {
  const ganchos = (t: string) =>
    lerRoteiros(`## C1F · Vídeo\n- **Ganchos para gravar:** ${t}\n\n| Tempo | Fala |\n|---|---|\n| 0–3 s | Oi |\n`).get('C1F')!.ganchos;
  it.each([
    ['"Um" / "Dois" / "Três"', ['Um', 'Dois', 'Três']],
    ['"A perícia disse “apto”. E agora?" / "Guarde a carta."', ['A perícia disse “apto”. E agora?', 'Guarde a carta.']],
    ['“Apto”: o que quer dizer? / “Indeferido” não é “fim”', ['“Apto”: o que quer dizer?', '“Indeferido” não é “fim”']],
    ['"Primeiro", "segundo" e "terceiro"', ['Primeiro', 'segundo', 'terceiro']],
    ['Foi negado e agora? / Guarde a carta', ['Foi negado e agora?', 'Guarde a carta']],
  ])('%s', (texto, esperado) => expect(ganchos(texto)).toEqual(esperado));
});

describe('gravação bruta do cliente (pasta local de teste)', () => {
  const PASTA = 'Cliente/criativos/bn/2026-12-28 a 2027-01-03';
  const SEMANA = 'bn:2026-12-28';
  const ITEM = 'png/c1f-video';
  let raiz: string;
  let estudio: EstudioService;
  let s: EstudioGravacoesService;
  let coletas: Map<string, unknown>;
  let avs: Map<string, any>;
  const escrever = (rel: string, t: string) => {
    const abs = path.join(raiz, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, t);
  };
  const semana = async (cliente: boolean) => ((await estudio.criativos('111', cliente)) as any).semanas[0];
  const corpo = (b: Buffer | null) => Readable.from(b ? [b] : []);

  beforeEach(() => {
    raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'gravacoes-'));
    escrever('Cliente/cliente.json', JSON.stringify({ slug: 'cliente', nome: 'Cliente', contas: { crm: '111' } }));
    escrever('Outro/cliente.json', JSON.stringify({ slug: 'outro', nome: 'Outro', contas: { crm: '222' } }));
    for (const p of ['c1a-pergunta__4x5', 'c1f-video__9x16', 'c2f-video__9x16', 'c3f-video__9x16']) escrever(`${PASTA}/png/${p}.png`, p);
    escrever(`${PASTA}/roteiros.md`, VARIOS);
    coletas = new Map();
    avs = new Map();
    const banco = {
      vinculos: async () => new Map(),
      avaliacoes: async () => avs,
      salvarAvaliacao: async (d: any) => { const a = { ...d, atualizadoEm: new Date().toISOString() }; avs.set(`${d.semana}|${d.item}`, a); return a; },
      coleta: async (c: string, t: string) => (coletas.has(`${c}|${t}`) ? { dados: coletas.get(`${c}|${t}`), atualizadoEm: '' } : null),
      salvarColeta: async (c: string, t: string, d: unknown) => { coletas.set(`${c}|${t}`, d); },
    };
    const config: any = { get: (k: string) => ({ ESTUDIO_DIR: raiz, ESTUDIO_URL_SECRET: 'segredo' } as any)[k] };
    estudio = new EstudioService(config, {} as any, banco as any);
    s = new EstudioGravacoesService(config, estudio);
  });
  afterEach(() => fs.rmSync(raiz, { recursive: true, force: true }));

  it('o roteiro vai junto do vídeo; a peça de imagem não tem roteiro e o vídeo sem bloco aparece sem roteiro', async () => {
    await estudio.enviarCriativos('111', SEMANA, true);
    const v = (await semana(true)).videos;
    expect(Object.keys(v).sort()).toEqual(['png/c1f-video', 'png/c2f-video', 'png/c3f-video']);
    expect(v[ITEM].roteiro.partes).toHaveLength(2);
    expect(v['png/c3f-video'].roteiro).toBeNull();
    expect(JSON.stringify(await semana(true))).not.toMatch(/_videos|40 a 60/);
  });

  it('roteiro mudou depois da aprovação: o cliente responde de novo; nota interna não conta', async () => {
    await estudio.enviarCriativos('111', SEMANA, true);
    await estudio.avaliar('111', { tipo: 'criativo', semana: SEMANA, item: ITEM, status: 'aprovado' }, { admin: false, email: null });
    escrever(`${PASTA}/roteiros.md`, VARIOS.replace('levar ao formulário', 'outro objetivo'));
    expect((await semana(true)).avaliacoes[ITEM].desatualizada).toBe(false);
    escrever(`${PASTA}/roteiros.md`, VARIOS.replace('O caminho está na carta.', 'Leia a carta com calma.'));
    expect((await semana(true)).avaliacoes[ITEM].desatualizada).toBe(true);
  });

  it('recebe em pedaços, continua de onde parou e mostra para a equipe e o cliente', async () => {
    await expect(s.iniciar('111', { semana: SEMANA, item: ITEM, nome: 'v.mov', tamanho: 10 }, false)).rejects.toThrow(/ainda não foi enviado/);
    await estudio.enviarCriativos('111', SEMANA, true);
    await expect(s.iniciar('111', { semana: SEMANA, item: 'png/c3f-video', nome: 'v.mov', tamanho: 10 }, false)).rejects.toThrow(/roteiro/);
    await expect(s.iniciar('111', { semana: SEMANA, item: 'png/c1a-pergunta', nome: 'v.mov', tamanho: 10 }, false)).rejects.toThrow(/não encontrado/);
    await expect(s.iniciar('111', { semana: SEMANA, item: ITEM, nome: 'v.exe', tamanho: 10 }, false)).rejects.toThrow(/MP4/);

    const arquivo = Buffer.alloc(PEDACO + 1234, 7);
    const { envio, pedaco } = await s.iniciar('111', { semana: SEMANA, item: ITEM, nome: 'IMG_1.MOV', tamanho: arquivo.length }, false);
    expect(await s.pedaco('111', envio, 0, corpo(arquivo.subarray(0, pedaco)))).toEqual({ recebido: PEDACO, pronto: false });
    // Ainda incompleto: não aparece como gravação.
    expect((await semana(true)).videos[ITEM].gravacoes).toEqual([]);
    // A resposta se perdeu e o navegador repetiu o pedaço: não grava duas vezes.
    expect(await s.pedaco('111', envio, 0, corpo(arquivo.subarray(0, pedaco)))).toEqual({ recebido: PEDACO, pronto: false });
    expect(await s.pedaco('111', envio, -1, corpo(null))).toEqual({ recebido: PEDACO, pronto: false });
    expect(await s.pedaco('111', envio, PEDACO, corpo(arquivo.subarray(PEDACO)))).toEqual({ recebido: arquivo.length, pronto: true });

    expect(fs.readFileSync(path.join(raiz, ...PASTA.split('/'), 'gravacoes', 'C1F__IMG_1.mov')).equals(arquivo)).toBe(true);
    const sem = await semana(true);
    expect(sem.videos[ITEM].gravacoes).toMatchObject([{ arquivo: 'C1F__IMG_1.mov', nome: 'IMG_1.mov', audio: false, tamanho: arquivo.length }]);
    expect(sem.videos['png/c2f-video'].gravacoes).toEqual([]);

    await expect(s.tirar('111', { semana: SEMANA, item: 'png/c2f-video', arquivo: 'C1F__IMG_1.mov' }, false)).rejects.toThrow(/não encontrada/);
    await expect(s.tirar('111', { semana: SEMANA, item: ITEM, arquivo: 'C1F__/../../roteiros.md' }, false)).rejects.toThrow(/não encontrada/);
    await s.tirar('111', { semana: SEMANA, item: ITEM, arquivo: 'C1F__IMG_1.mov' }, false);
    expect((await semana(true)).videos[ITEM].gravacoes).toEqual([]);
  });

  it('código de envio de outro cliente, adulterado ou pedaço inválido são recusados', async () => {
    await estudio.enviarCriativos('111', SEMANA, true);
    const { envio } = await s.iniciar('111', { semana: SEMANA, item: ITEM, nome: 'a.mp4', tamanho: 100 }, false);
    await expect(s.pedaco('222', envio, 0, corpo(Buffer.alloc(100)))).rejects.toThrow(/outro cliente/);
    await expect(s.pedaco('111', `x${envio}`, 0, corpo(Buffer.alloc(100)))).rejects.toThrow(/inválido/);
    await expect(s.pedaco('111', envio, 0, corpo(Buffer.alloc(101)))).rejects.toThrow(/inválido/);
    await expect(s.pedaco('111', envio, 0, corpo(Buffer.alloc(50)))).rejects.toThrow(/inválido/);
    await expect(s.pedaco('111', envio, 0, corpo(Buffer.alloc(PEDACO + 1)))).rejects.toThrow(/grande/);
  });
});

describe('envio em pedaços para o Google Drive (Google simulado)', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });

  it('começa a sessão, entende o 308 com Range, o fim e a sessão vencida', async () => {
    const pedidos: { url: string; init: any }[] = [];
    const respostas = [
      new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/sessao-1' } }),
      new Response(null, { status: 308, headers: { range: 'bytes=0-524287' } }),
      new Response(null, { status: 308 }),
      new Response('{"id":"x"}', { status: 200 }),
      new Response(null, { status: 404 }),
      new Response(null, { status: 502 }),
    ];
    global.fetch = (async (url: string, init: any) => { pedidos.push({ url, init }); return respostas.shift(); }) as any;
    const fonte = new FonteDrive({ getAccessToken: async () => ({ token: 'tk' }) }, 'raiz', true);
    (fonte as any).filhos = async () => [{ id: 'g', nome: 'gravacoes', pasta: true, modificado: 1, tamanho: 0, md5: null }];

    const sessao = await fonte.iniciarEnvio('gravacoes/C1F__a.mp4', 1_000_000);
    expect(sessao).toBe('https://www.googleapis.com/upload/sessao-1');
    expect(JSON.parse(pedidos[0].init.body)).toEqual({ name: 'C1F__a.mp4', parents: ['g'] });
    const rel = 'gravacoes/C1F__a.mp4';
    expect(await fonte.continuarEnvio(sessao, rel, 0, 1_000_000, Buffer.alloc(524_288))).toEqual({ recebido: 524_288, pronto: false });
    expect(pedidos[1].init.headers['Content-Range']).toBe('bytes 0-524287/1000000');
    expect(pedidos[1].init.headers.Authorization).toBe('Bearer tk');
    expect(await fonte.continuarEnvio(sessao, rel, -1, 1_000_000, Buffer.alloc(0))).toEqual({ recebido: 0, pronto: false });
    expect(pedidos[2].init.headers['Content-Range']).toBe('bytes */1000000');
    expect(await fonte.continuarEnvio(sessao, rel, 524_288, 1_000_000, Buffer.alloc(475_712))).toEqual({ recebido: 1_000_000, pronto: true });
    await expect(fonte.continuarEnvio(sessao, rel, 0, 1_000_000, Buffer.alloc(10))).rejects.toMatchObject({ status: 410 });
    await expect(fonte.continuarEnvio(sessao, rel, 0, 1_000_000, Buffer.alloc(10))).rejects.toMatchObject({ status: 503 });
  });
});
