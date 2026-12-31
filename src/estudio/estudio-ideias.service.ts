import { ConflictException, HttpException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Readable, Transform } from 'stream';
import { MODELOS_ESTUDIO } from './estudio-catalogo-dados';
import {
  AnuncioGuardado, anuncioNovo, aplicarEscolha, buscasDaBiblioteca, criadasDaRodada, diasNoAr, DIAS_BOM, MAX_ANUNCIOS, normalizarAnuncios,
  normalizarEscolhas, normalizarRodada, PRINT,
} from './estudio-ideias';
import { ClienteEstudio, EstudioService } from './estudio.service';

const LIMITE_PRINT = 15 * 1024 * 1024;
const SEM_DRIVE = 'O site ainda não pode gravar no Google Drive. Em Conexões, clique em "Conectar Google Drive".';

/**
 * Ideias de criativos de anúncio de um cliente (só a equipe): lê a rodada que o Claude escreveu em
 * <Cliente>/ideias/ no Drive e grava, na mesma pasta, o quero / não quero e os anúncios da biblioteca que a
 * equipe guardou (o próximo radar lê os dois). Regras puras em estudio-ideias.ts.
 */
@Injectable()
export class EstudioIdeiasService {
  /** Uma gravação por vez em cada cliente: os arquivos são lidos, mudados e gravados inteiros. */
  private readonly filas = new Map<string, Promise<unknown>>();

  constructor(private readonly estudio: EstudioService) {}

  async ideias(customerId: string) {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) return { vinculado: false as const };
    const dir = `${c.pasta}/ideias`;
    const [bruta, guardados, escolhas, criadas, pesquisa, produtos] = await Promise.all([
      this.estudio.lerJson(`${dir}/ideias.json`), this.estudio.lerJson(`${dir}/anuncios.json`), this.estudio.lerJson(`${dir}/escolhas.json`),
      this.estudio.lerJson(`${dir}/criadas.json`), this.estudio.lerJson(`${c.pasta}/pesquisa.json`), this.estudio.produtosDoCliente(c),
    ]);
    const rodada = normalizarRodada(bruta);
    const daVez = normalizarEscolhas(escolhas).filter((e) => rodada && e.rodada === rodada.em);
    return {
      vinculado: true as const,
      podeGravar: this.estudio.arquivos.podeGravar,
      slug: c.slug,
      rodada,
      escolhas: Object.fromEntries(daVez.map((e) => [e.id, { valor: e.valor, nota: e.nota }])),
      criadas: criadasDaRodada(criadas, rodada?.em ?? ''),
      anuncios: normalizarAnuncios(guardados).reverse().map((a) => this.paraTela(customerId, c, a)),
      buscas: buscasDaBiblioteca(bruta, pesquisa, produtos),
      produtos: Object.fromEntries(produtos.map((p) => [p.slug, p.nome])),
      modelos: Object.fromEntries(MODELOS_ESTUDIO.map((m) => [m.id, m.nome])),
      diasBom: DIAS_BOM,
    };
  }

  /** A equipe quer (ou não quer) uma ideia da rodada; valor null desfaz. */
  async escolher(customerId: string, p: { rodada: string; id: string; valor?: 'quero' | 'nao' | null; nota?: string }) {
    const c = await this.exigir(customerId);
    return this.umPorVez(c.slug, async () => {
      const rodada = normalizarRodada(await this.estudio.lerJson(`${c.pasta}/ideias/ideias.json`));
      if (!rodada || rodada.em !== p.rodada) throw new ConflictException('Já existe uma rodada de ideias mais nova. Atualize a página.');
      const ideia = rodada.ideias.find((i) => i.id === p.id);
      if (!ideia) throw new NotFoundException('Ideia não encontrada nesta rodada.');
      const lista = aplicarEscolha(normalizarEscolhas(await this.lerParaMudar(c, 'escolhas.json')), rodada.em, ideia, p.valor ?? null, p.nota);
      await this.gravar(c, 'escolhas.json', { itens: lista });
      return { id: ideia.id, valor: p.valor ?? null, nota: p.valor ? (p.nota ?? '').trim() : '' };
    });
  }

  async guardarAnuncio(customerId: string, p: { anunciante?: string; link?: string; desde?: string; nota?: string }) {
    const c = await this.exigir(customerId);
    const novo = anuncioNovo(p, `a${Date.now().toString(36)}${randomBytes(2).toString('hex')}`);
    if (typeof novo === 'string') throw new UnprocessableEntityException(novo);
    return this.umPorVez(c.slug, async () => {
      const lista = normalizarAnuncios(await this.lerParaMudar(c, 'anuncios.json'));
      if (lista.length >= MAX_ANUNCIOS) throw new UnprocessableEntityException(`Já são ${MAX_ANUNCIOS} anúncios guardados. Tire os antigos antes.`);
      if (novo.link && lista.some((a) => a.link === novo.link)) throw new ConflictException('Este anúncio já está guardado.');
      await this.gravar(c, 'anuncios.json', { itens: [...lista, novo] });
      return this.paraTela(customerId, c, novo);
    });
  }

  /** O print do anúncio (envio cru): fica em ideias/anuncios/ e o Claude olha a imagem na próxima rodada. */
  async receberPrint(customerId: string, id: string, nomeOriginal: string, corpo: Readable) {
    const c = await this.exigir(customerId);
    if (!PRINT.test(nomeOriginal.replace(/^.*[\\/]/, '').replace(/[:*?"<>|]/g, '').slice(-100))) {
      throw new UnprocessableEntityException('Envie uma imagem (PNG, JPG, WEBP ou GIF).');
    }
    const ext = (nomeOriginal.match(/\.([a-z]+)$/i) as RegExpMatchArray)[1].toLowerCase();
    const existe = normalizarAnuncios(await this.estudio.lerJson(`${c.pasta}/ideias/anuncios.json`)).some((a) => a.id === id);
    if (!existe) throw new NotFoundException('Anúncio não encontrado.');
    const nome = `${id}-${Date.now().toString(36)}.${ext}`;
    await this.receber(`${c.pasta}/ideias/anuncios/${nome}`, corpo);
    return this.umPorVez(c.slug, async () => {
      const lista = normalizarAnuncios(await this.lerParaMudar(c, 'anuncios.json'));
      const a = lista.find((x) => x.id === id);
      if (!a) throw new NotFoundException('Anúncio não encontrado.');
      const antes = a.print;
      a.print = nome;
      await this.gravar(c, 'anuncios.json', { itens: lista });
      if (antes) await this.paraLixeira(c, antes);
      return this.paraTela(customerId, c, a);
    });
  }

  async tirarAnuncio(customerId: string, id: string) {
    const c = await this.exigir(customerId);
    return this.umPorVez(c.slug, async () => {
      const lista = normalizarAnuncios(await this.lerParaMudar(c, 'anuncios.json'));
      const a = lista.find((x) => x.id === id);
      if (!a) throw new NotFoundException('Anúncio não encontrado.');
      await this.gravar(c, 'anuncios.json', { itens: lista.filter((x) => x.id !== id) });
      if (a.print) await this.paraLixeira(c, a.print);
      return { ok: true };
    });
  }

  // ── apoio ──────────────────────────────────────────────────────────────────

  private paraTela(customerId: string, c: ClienteEstudio, a: AnuncioGuardado) {
    const dias = diasNoAr(a.desde);
    return {
      ...a, dias, bom: dias != null && dias >= DIAS_BOM,
      print: a.print ? this.estudio.urlArquivo(customerId, `${c.pasta}/ideias/anuncios/${a.print}`, Date.parse(a.em) || 0) : null,
    };
  }

  private async exigir(customerId: string): Promise<ClienteEstudio> {
    const c = await this.estudio.clienteDo(customerId);
    if (!c) throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    if (!this.estudio.arquivos.podeGravar) throw new ConflictException(SEM_DRIVE);
    return c;
  }

  /** O arquivo que vai ser regravado: sem arquivo = vazio; com erro de formato = para, para não apagar o que está lá. */
  private async lerParaMudar(c: ClienteEstudio, nome: string): Promise<any> {
    const texto = await this.estudio.lerTexto(`${c.pasta}/ideias/${nome}`);
    if (!texto?.trim()) return {};
    try {
      return JSON.parse(texto.replace(/^\uFEFF/, ''));
    } catch {
      throw new ConflictException(`O arquivo ideias/${nome} deste cliente está com erro de formato. Corrija no Drive antes de gravar.`);
    }
  }

  private gravar(c: ClienteEstudio, nome: string, dados: unknown) {
    return this.estudio.arquivos.gravar(`${c.pasta}/ideias/${nome}`, JSON.stringify(dados, null, 2) + '\n');
  }

  /** O print sai da lista mas não é apagado. Falha ao mover não desfaz o que já foi gravado. */
  private async paraLixeira(c: ClienteEstudio, nome: string) {
    const dir = `${c.pasta}/ideias/anuncios`;
    await this.estudio.arquivos.mover(`${dir}/${nome}`, `${dir}/_lixeira/${nome}`).catch(() => undefined);
  }

  private async receber(rel: string, corpo: Readable) {
    let bytes = 0;
    const limite = new Transform({
      transform(parte, _enc, cb) {
        bytes += parte.length;
        if (bytes > LIMITE_PRINT) cb(new HttpException('Imagem grande demais (máximo 15 MB).', 413));
        else cb(null, parte);
      },
    });
    let falha: unknown = null;
    corpo.on('error', (e) => limite.destroy(e));
    limite.on('error', (e) => { falha = e; });
    try {
      await this.estudio.arquivos.gravarEnvio(rel, corpo.pipe(limite));
    } catch (e) {
      throw falha ?? e;
    }
    if (falha) throw falha;
  }

  private umPorVez<T>(slug: string, fazer: () => Promise<T>): Promise<T> {
    const vez = (this.filas.get(slug) ?? Promise.resolve()).catch(() => undefined).then(fazer);
    const fim = vez.catch(() => undefined);
    this.filas.set(slug, fim);
    void fim.then(() => { if (this.filas.get(slug) === fim) this.filas.delete(slug); });
    return vez;
  }
}
