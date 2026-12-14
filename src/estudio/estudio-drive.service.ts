import { BadRequestException, Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { google } from 'googleapis';
import { EstudioBanco } from './estudio-banco';
import { FonteDrive } from './estudio-fonte';
import { EstudioService } from './estudio.service';

/** Onde fica o login do Drive no banco (estudio_coletas): não é de um cliente, é do estúdio. */
const DONO = '_estudio';
const TIPO = 'drive-oauth';
const ESCOPOS = ['https://www.googleapis.com/auth/drive', 'openid', 'email'];
const VALIDADE_ESTADO_MS = 15 * 60_000;

interface LoginSalvo {
  token: string; // refresh token cifrado (AES-256-GCM)
  email: string | null;
  conectadoEm: string;
}

/**
 * "Conectar Google Drive": o admin entra uma vez com a conta dona da pasta "Estúdio de Criativos"
 * e o site passa a GRAVAR nela (perfil, materiais, pedidos, aprovações). A conta de serviço não
 * serve para isso: o Google não deixa conta de serviço criar arquivo em Drive pessoal.
 *
 * - Cliente OAuth do tipo "Aplicativo da Web" no Google Cloud: ESTUDIO_GOOGLE_CLIENT_ID e
 *   ESTUDIO_GOOGLE_CLIENT_SECRET (na falta, GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET), com o endereço
 *   de retorno que a tela de Conexões mostra.
 * - O refresh token fica no banco, cifrado com META_TOKEN_ENCRYPTION_KEY; nunca volta para o site.
 */
@Injectable()
export class EstudioDriveService implements OnModuleInit {
  private readonly logger = new Logger('EstudioDrive');
  private readonly chaveEstado: Buffer;

  constructor(
    private readonly config: ConfigService,
    private readonly banco: EstudioBanco,
    private readonly estudio: EstudioService,
  ) {
    const segredo = this.get('ESTUDIO_URL_SECRET') || this.get('SUPABASE_SECRET_KEY') || randomBytes(32).toString('hex');
    this.chaveEstado = createHmac('sha256', segredo).update('estudio-drive-oauth-v1').digest();
  }

  private get(k: string): string {
    return (this.config.get<string>(k) ?? '').trim();
  }

  private clienteOAuth() {
    const id = this.get('ESTUDIO_GOOGLE_CLIENT_ID') || this.get('GOOGLE_CLIENT_ID');
    const segredo = this.get('ESTUDIO_GOOGLE_CLIENT_SECRET') || this.get('GOOGLE_CLIENT_SECRET');
    return id && segredo ? { id, segredo } : null;
  }

  private pastaId(): string {
    return this.get('ESTUDIO_DRIVE_PASTA_ID');
  }

  // ── cifra do token ─────────────────────────────────────────────────────────

  private chaveCifra(): Buffer | null {
    const k = Buffer.from(this.get('META_TOKEN_ENCRYPTION_KEY'), 'hex');
    return k.length === 32 ? k : null;
  }

  private cifrar(texto: string): string {
    const chave = this.chaveCifra();
    if (!chave) throw new ServiceUnavailableException('Falta a META_TOKEN_ENCRYPTION_KEY no servidor para guardar o login do Drive.');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', chave, iv);
    const dados = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
    return [iv.toString('hex'), c.getAuthTag().toString('hex'), dados.toString('hex')].join(':');
  }

  private decifrar(guardado: string): string | null {
    try {
      const chave = this.chaveCifra();
      if (!chave) return null;
      const [iv, tag, dados] = guardado.split(':');
      const d = createDecipheriv('aes-256-gcm', chave, Buffer.from(iv, 'hex'));
      d.setAuthTag(Buffer.from(tag, 'hex'));
      return Buffer.concat([d.update(Buffer.from(dados, 'hex')), d.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  // ── fonte com o login ──────────────────────────────────────────────────────

  async onModuleInit() {
    // Sem esperar: o servidor sobe mesmo se o banco demorar; até lá vale a conta de serviço.
    void this.carregar().catch((e) => this.logger.warn(`Login do Drive não carregado: ${(e as Error).message}`));
  }

  private auth(refreshToken: string, redirectUri?: string) {
    const cli = this.clienteOAuth();
    if (!cli) return null;
    const a = new google.auth.OAuth2(cli.id, cli.segredo, redirectUri);
    a.setCredentials({ refresh_token: refreshToken });
    return a;
  }

  /** Lê o login guardado e, se houver, passa o Estúdio a usar o Drive com ele (lê e grava). */
  async carregar(): Promise<boolean> {
    const salvo = (await this.banco.coleta<LoginSalvo>(DONO, TIPO).catch(() => null))?.dados;
    const token = salvo?.token ? this.decifrar(salvo.token) : null;
    const auth = token ? this.auth(token) : null;
    if (!auth || !this.pastaId()) {
      this.estudio.usarFonte(null);
      return false;
    }
    this.estudio.usarFonte(new FonteDrive(auth, this.pastaId(), true));
    return true;
  }

  // ── conectar ───────────────────────────────────────────────────────────────

  async situacao(retorno: string) {
    const salvo = (await this.banco.coleta<LoginSalvo>(DONO, TIPO).catch(() => null))?.dados ?? null;
    const faltam = [
      !this.clienteOAuth() && 'ESTUDIO_GOOGLE_CLIENT_ID e ESTUDIO_GOOGLE_CLIENT_SECRET',
      !this.pastaId() && 'ESTUDIO_DRIVE_PASTA_ID',
      !this.chaveCifra() && 'META_TOKEN_ENCRYPTION_KEY',
    ].filter(Boolean) as string[];
    return {
      conectado: !!salvo?.token,
      email: salvo?.email ?? null,
      conectadoEm: salvo?.conectadoEm ?? null,
      podeConectar: faltam.length === 0,
      faltam,
      enderecoRetorno: retorno,
      fonte: this.estudio.arquivos.tipo,
      grava: this.estudio.arquivos.podeGravar,
    };
  }

  private assinar(texto: string) {
    return createHmac('sha256', this.chaveEstado).update(texto).digest('base64url');
  }

  /** Endereço do Google para o admin entrar. O "state" assinado prova, na volta, que o pedido saiu daqui. */
  urlConectar(retorno: string): string {
    const cli = this.clienteOAuth();
    if (!cli || !this.pastaId()) throw new BadRequestException('Faltam as variáveis do Google no servidor (veja Conexões).');
    const exp = Date.now() + VALIDADE_ESTADO_MS;
    const nonce = randomBytes(9).toString('base64url');
    const estado = `${exp}.${nonce}.${this.assinar(`${exp}.${nonce}`)}`;
    const auth = new google.auth.OAuth2(cli.id, cli.segredo, retorno);
    return auth.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: ESCOPOS, state: estado, include_granted_scopes: true });
  }

  private estadoValido(estado: string): boolean {
    const [exp, nonce, ass] = String(estado ?? '').split('.');
    if (!exp || !nonce || !ass || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
    const a = Buffer.from(ass);
    const b = Buffer.from(this.assinar(`${exp}.${nonce}`));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Volta do Google: troca o código pelo login, confere que a conta grava na pasta do Estúdio e guarda. */
  async retorno(codigo: string, estado: string, retorno: string): Promise<{ ok: boolean; mensagem: string }> {
    if (!this.estadoValido(estado)) return { ok: false, mensagem: 'O pedido venceu ou não saiu do site. Clique em Conectar de novo.' };
    const cli = this.clienteOAuth();
    if (!cli || !codigo) return { ok: false, mensagem: 'O Google não mandou a autorização.' };
    try {
      const auth = new google.auth.OAuth2(cli.id, cli.segredo, retorno);
      const { tokens } = await auth.getToken(codigo);
      if (!tokens.refresh_token) {
        return { ok: false, mensagem: 'O Google não mandou o acesso permanente. Tire o acesso do app em myaccount.google.com/permissions e conecte de novo.' };
      }
      auth.setCredentials(tokens);
      const drive = google.drive({ version: 'v3', auth });
      const pasta = await drive.files.get({ fileId: this.pastaId(), fields: 'id, name, capabilities(canAddChildren, canEdit)', supportsAllDrives: true })
        .then((r) => r.data)
        .catch(() => null);
      if (!pasta) return { ok: false, mensagem: 'Essa conta não enxerga a pasta "Estúdio de Criativos". Entre com a conta dona da pasta.' };
      if (!pasta.capabilities?.canAddChildren) {
        return { ok: false, mensagem: `Essa conta só pode ver a pasta "${pasta.name}". Entre com a conta dona da pasta (ou que seja Editor dela).` };
      }
      let email: string | null = null;
      try {
        email = (await google.oauth2({ version: 'v2', auth }).userinfo.get()).data.email ?? null;
      } catch {
        /* o e-mail é só para mostrar em Conexões */
      }
      await this.banco.salvarColeta(DONO, TIPO, {
        token: this.cifrar(tokens.refresh_token),
        email,
        conectadoEm: new Date().toISOString(),
      } satisfies LoginSalvo);
      await this.carregar();
      return { ok: true, mensagem: 'Google Drive conectado: o Estúdio do site já pode gravar.' };
    } catch (e) {
      this.logger.warn(`Conexão do Drive falhou: ${(e as Error).message}`);
      return { ok: false, mensagem: 'O Google recusou a conexão. Confira o endereço de retorno no Google Cloud e tente de novo.' };
    }
  }

  async desconectar() {
    const salvo = (await this.banco.coleta<LoginSalvo>(DONO, TIPO).catch(() => null))?.dados;
    const token = salvo?.token ? this.decifrar(salvo.token) : null;
    if (token) {
      // Tira o acesso também do lado do Google (se falhar, o login some daqui do mesmo jeito).
      await this.auth(token)?.revokeToken(token).catch(() => undefined);
    }
    await this.banco.apagarColeta(DONO, TIPO);
    this.estudio.usarFonte(null);
    return { ok: true };
  }
}
