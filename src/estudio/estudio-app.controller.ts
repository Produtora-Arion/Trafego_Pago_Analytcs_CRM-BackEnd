import { Body, Controller, Get, HttpException, Param, Post, Put, Query, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { AdminOnlyGuard, SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { EstudioAppService } from './estudio-app.service';
import { EstudioDriveService } from './estudio-drive.service';
import { EstudioRadarService } from './estudio-radar.service';
import { EstudioTrabalhosService } from './estudio-trabalhos.service';
import { EstudioService } from './estudio.service';

/** Nome do arquivo enviado (cabeçalho x-nome, codificado como no painel local). */
export function nomeEnviado(req: any, padrao: string): string {
  try {
    return decodeURIComponent(String(req.headers['x-nome'] || padrao));
  } catch {
    return padrao;
  }
}

/** O envio de arquivo vem cru (application/octet-stream): o corpo é o próprio pedido. */
export function exigirEnvioCru(req: any) {
  const tipo = String(req.headers['content-type'] ?? '');
  if (/json|urlencoded|multipart/i.test(tipo)) {
    throw new HttpException({ erro: 'Envie o arquivo como application/octet-stream.', message: 'Envie o arquivo como application/octet-stream.' }, 415);
  }
}

/**
 * O Estúdio de Criativos completo dentro do site, por cliente (só admin): as mesmas rotas do
 * painel local (Criativos/painel/servidor.mjs), debaixo de /estudio-app/:customerId/api.
 * O slug de cada rota é conferido contra o vínculo do customerId (EstudioAppService.contexto).
 */
@Controller('estudio-app/:customerId/api')
@UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
@Throttle({ default: { limit: 300, ttl: 60000 } })
export class EstudioAppController {
  constructor(
    private readonly app: EstudioAppService,
    private readonly estudio: EstudioService,
    private readonly trabalhos: EstudioTrabalhosService,
  ) {}

  private ctx(customerId: string, slug: string) {
    return this.app.contexto(customerId, slug);
  }

  // ── cliente ────────────────────────────────────────────────────────────────

  @Get('clientes')
  clientes(@Param('customerId') customerId: string) {
    return this.app.clientes(customerId);
  }

  /** Cria a pasta do cliente no Estúdio e já liga ao cliente aberto (só se ele ainda não tiver pasta). */
  @Post('clientes')
  async novoCliente(@Param('customerId') customerId: string, @Body() d: any) {
    if (await this.estudio.clienteDo(customerId)) {
      throw new HttpException({ erro: 'Este cliente já tem uma pasta no Estúdio.', message: 'Este cliente já tem uma pasta no Estúdio.' }, 409);
    }
    const r = await this.app.novoCliente(d ?? {});
    await this.estudio.vincular(customerId, r.slug);
    return r;
  }

  /** Liga o cliente aberto a uma pasta que já existe no Estúdio (tela "sem pasta"). */
  @Get('pastas')
  pastas() {
    return this.estudio.pastas();
  }

  @Post('vinculo')
  vincular(@Param('customerId') customerId: string, @Body() d: any) {
    return this.estudio.vincular(customerId, String(d?.slug ?? ''));
  }

  @Get('clientes/:slug')
  detalhe(@Param('customerId') customerId: string, @Param('slug') slug: string) {
    return this.app.detalhe(customerId, slug);
  }

  @Put('clientes/:slug')
  async atualizarCliente(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.atualizarCliente(await this.ctx(customerId, slug), d ?? {});
  }

  @Put('clientes/:slug/texto/:qual')
  async salvarTexto(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('qual') qual: string, @Body() d: any) {
    return this.app.salvarTexto(await this.ctx(customerId, slug), qual, d ?? {});
  }

  @Put('clientes/:slug/perfil/secao')
  async salvarSecao(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.salvarSecao(await this.ctx(customerId, slug), d ?? {});
  }

  // ── produtos ───────────────────────────────────────────────────────────────

  @Post('clientes/:slug/produtos')
  async novoProduto(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.novoProduto(await this.ctx(customerId, slug), d ?? {});
  }

  @Put('clientes/:slug/produtos/:produto')
  async atualizarProduto(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('produto') produto: string, @Body() d: any) {
    return this.app.atualizarProduto(await this.ctx(customerId, slug), produto, d ?? {});
  }

  @Put('clientes/:slug/produtos/:produto/secao')
  async salvarSecaoProduto(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('produto') produto: string, @Body() d: any) {
    return this.app.salvarSecao(await this.ctx(customerId, slug), d ?? {}, produto);
  }

  @Put('clientes/:slug/produtos/:produto/texto/aprendizados')
  async salvarTextoProduto(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('produto') produto: string, @Body() d: any) {
    return this.app.salvarTextoProduto(await this.ctx(customerId, slug), produto, d ?? {});
  }

  @Post('clientes/:slug/produtos/:produto/lixeira')
  async produtoParaLixeira(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('produto') produto: string) {
    return this.app.produtoParaLixeira(await this.ctx(customerId, slug), produto);
  }

  // ── arquivos (referências, materiais, pessoas, prints) ─────────────────────

  @Post('clientes/:slug/arquivos/:tipo')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async receberArquivo(
    @Param('customerId') customerId: string, @Param('slug') slug: string, @Param('tipo') tipo: string,
    @Query('produto') produto: string, @Req() req: any,
  ) {
    exigirEnvioCru(req);
    return this.app.receberArquivo(await this.ctx(customerId, slug), tipo, produto ?? '', nomeEnviado(req, 'arquivo'), req);
  }

  @Put('clientes/:slug/notas/:tipo')
  async salvarNota(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('tipo') tipo: string, @Body() d: any) {
    return this.app.salvarNota(await this.ctx(customerId, slug), tipo, d ?? {});
  }

  @Post('clientes/:slug/lixeira/:tipo')
  async paraLixeira(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('tipo') tipo: string, @Body() d: any) {
    return this.app.paraLixeira(await this.ctx(customerId, slug), tipo, d ?? {});
  }

  @Post('clientes/:slug/mover/:tipo')
  async moverArquivo(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('tipo') tipo: string, @Body() d: any) {
    return this.app.moverArquivo(await this.ctx(customerId, slug), tipo, d ?? {});
  }

  // ── criativos (semanas) ────────────────────────────────────────────────────

  @Post('clientes/:slug/semanas')
  async pedidoSemana(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.pedidoSemana(await this.ctx(customerId, slug), d ?? {});
  }

  @Post('clientes/:slug/semanas/:inicio/ajustes')
  async registrarAjuste(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.registrarAjuste(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  @Post('clientes/:slug/semanas/:inicio/aprovacao')
  async aprovar(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.aprovar(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  @Post('clientes/:slug/semanas/:inicio/render')
  async renderizar(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.renderizar(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  @Post('clientes/:slug/semanas/:inicio/claude')
  async claudeNaSemana(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.claudeNaSemana(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  // ── postagens (orgânico) e radar ───────────────────────────────────────────

  @Put('clientes/:slug/postagens/social')
  async salvarSocial(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.salvarSocial(await this.ctx(customerId, slug), d ?? {});
  }

  @Put('clientes/:slug/postagens/secao')
  async salvarSecaoSocial(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.salvarSecaoSocial(await this.ctx(customerId, slug), d ?? {});
  }

  @Post('clientes/:slug/postagens/coletar')
  async coletarSocial(@Param('customerId') customerId: string, @Param('slug') slug: string) {
    return this.app.coletarSocial(await this.ctx(customerId, slug));
  }

  @Put('clientes/:slug/postagens/radar')
  async salvarRadar(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.salvarRadar(await this.ctx(customerId, slug), d ?? {});
  }

  @Post('clientes/:slug/postagens/radar/claude')
  async claudeNoRadar(@Param('customerId') customerId: string, @Param('slug') slug: string) {
    return this.app.claudeNoRadar(await this.ctx(customerId, slug));
  }

  @Post('clientes/:slug/postagens/semanas')
  async pedidoPostagens(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.pedidoPostagens(await this.ctx(customerId, slug), d ?? {});
  }

  @Post('clientes/:slug/postagens/semanas/:inicio/ajustes')
  async ajustePostagem(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.ajustePostagem(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  @Post('clientes/:slug/postagens/semanas/:inicio/aprovacao')
  async aprovarPostagem(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string, @Body() d: any) {
    return this.app.aprovarPostagem(await this.ctx(customerId, slug), inicio, d ?? {});
  }

  @Post('clientes/:slug/postagens/semanas/:inicio/render')
  async renderizarPostagens(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string) {
    return this.app.renderizarPostagens(await this.ctx(customerId, slug), inicio);
  }

  @Post('clientes/:slug/postagens/semanas/:inicio/claude')
  async claudeNasPostagens(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('inicio') inicio: string) {
    return this.app.claudeNasPostagens(await this.ctx(customerId, slug), inicio);
  }

  // ── modelos de anúncio ─────────────────────────────────────────────────────

  @Post('clientes/:slug/modelos/previas')
  async gerarModelos(@Param('customerId') customerId: string, @Param('slug') slug: string) {
    return this.app.gerarModelos(await this.ctx(customerId, slug));
  }

  @Post('clientes/:slug/modelos')
  async novoModelo(@Param('customerId') customerId: string, @Param('slug') slug: string, @Body() d: any) {
    return this.app.novoModelo(await this.ctx(customerId, slug), d ?? {});
  }

  @Put('clientes/:slug/modelos/:id')
  async editarModelo(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('id') id: string, @Body() d: any) {
    return this.app.editarModelo(await this.ctx(customerId, slug), id, d ?? {});
  }

  @Post('clientes/:slug/modelos/:id/imagens')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  async imagemDoModelo(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('id') id: string, @Req() req: any) {
    exigirEnvioCru(req);
    return this.app.imagemDoModelo(await this.ctx(customerId, slug), id, nomeEnviado(req, 'exemplo.png'), req);
  }

  @Post('clientes/:slug/modelos/:id/imagens/lixeira')
  async imagemDoModeloParaLixeira(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('id') id: string, @Body() d: any) {
    return this.app.imagemDoModeloParaLixeira(await this.ctx(customerId, slug), id, d ?? {});
  }

  @Post('clientes/:slug/modelos/:id/lixeira')
  async modeloParaLixeira(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('id') id: string) {
    return this.app.modeloParaLixeira(await this.ctx(customerId, slug), id);
  }

  @Post('clientes/:slug/modelos/:id/ocultar')
  async ocultarModelo(@Param('customerId') customerId: string, @Param('slug') slug: string, @Param('id') id: string, @Body() d: any) {
    return this.app.ocultarModelo(await this.ctx(customerId, slug), id, d ?? {});
  }

  // ── aprendizados ───────────────────────────────────────────────────────────

  @Post('clientes/:slug/aprendizados/coletar')
  async coletar(@Param('customerId') customerId: string, @Param('slug') slug: string) {
    return this.app.coletar(await this.ctx(customerId, slug));
  }

  // ── trabalhos (feitos pelo computador do estúdio) ──────────────────────────

  @Get('trabalhos')
  async listaTrabalhos(@Param('customerId') customerId: string) {
    return { trabalhos: await this.trabalhos.lista(customerId), computador: await this.trabalhos.computador() };
  }

  @Get('trabalhos/:id')
  umTrabalho(@Param('customerId') customerId: string, @Param('id') id: string) {
    return this.trabalhos.um(id, customerId);
  }

  @Post('trabalhos/:id/parar')
  pararTrabalho(@Param('customerId') customerId: string, @Param('id') id: string) {
    return this.trabalhos.parar(id, customerId);
  }

  /** "Abrir pasta": no site, devolve o link da pasta no Google Drive (abre em outra aba). */
  @Post('abrir')
  async abrir(@Param('customerId') customerId: string, @Body() d: any) {
    const ctx = await this.app.contexto(customerId, d?.cliente ? String(d.cliente) : undefined);
    return this.app.abrirPasta(ctx, d ?? {});
  }
}

/** Endereço de volta do Google (o mesmo que vai cadastrado no cliente OAuth do Google Cloud). */
function enderecoRetorno(req: any): string {
  return `${req.protocol}://${req.get('host')}/estudio-drive/retorno`;
}

/**
 * Conectar o Google Drive com a conta dona da pasta do Estúdio, para o site gravar
 * (a conta de serviço só lê: ela não tem espaço para criar arquivos num Drive pessoal).
 */
@Controller('estudio-drive')
export class EstudioDriveController {
  constructor(
    private readonly drive: EstudioDriveService,
    private readonly trabalhos: EstudioTrabalhosService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
  async situacao(@Req() req: any) {
    return { ...(await this.drive.situacao(enderecoRetorno(req))), computador: await this.trabalhos.computador() };
  }

  @Post('conectar')
  @UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
  conectar(@Req() req: any) {
    return { url: this.drive.urlConectar(enderecoRetorno(req)) };
  }

  @Post('desconectar')
  @UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
  desconectar() {
    return this.drive.desconectar();
  }

  /** Volta do Google (sem login de propósito: quem vale é o "state" assinado). Leva de volta a Conexões. */
  @Get('retorno')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async retorno(@Query('code') code: string, @Query('state') state: string, @Query('error') falha: string, @Req() req: any, @Res() res: any) {
    const r = falha
      ? { ok: false, mensagem: 'A conexão com o Google foi cancelada.' }
      : await this.drive.retorno(String(code ?? ''), String(state ?? ''), enderecoRetorno(req));
    const site = String(this.config.get<string>('FRONTEND_URL') || 'http://localhost:3000').split(',')[0].trim().replace(/\/+$/, '');
    const q = new URLSearchParams({ drive: r.ok ? 'ok' : 'erro', msg: r.mensagem });
    res.redirect(302, `${site}/conexoes?${q.toString()}`);
  }
}

/**
 * O computador do estúdio (painel local, Criativos/painel/trabalhador.mjs) pega aqui os
 * trabalhos que precisam dele (Claude Code, render, coletores) e conta o andamento.
 * Sem login do site: vale o token ESTUDIO_TRABALHADOR_TOKEN (o mesmo do config.json local).
 */
@Controller('estudio-trabalhador')
// O computador pergunta a cada poucos segundos.
@Throttle({ default: { limit: 240, ttl: 60000 } })
export class EstudioTrabalhadorController {
  constructor(
    private readonly trabalhos: EstudioTrabalhosService,
    private readonly radarSvc: EstudioRadarService,
    private readonly estudio: EstudioService,
  ) {}

  /** O plano como está no site (status, edições e resposta do cliente): Criativos/scripts/radar-site.mjs. */
  @Post('radar')
  radar(@Body() d: any, @Req() req: any) {
    this.exigirToken(req);
    return this.radarSvc.radarParaComputador(String(d?.slug ?? ''));
  }

  /** As respostas do cliente a cada peça das semanas enviadas: Criativos/scripts/respostas-cliente.mjs. */
  @Post('criativos')
  criativos(@Body() d: any, @Req() req: any) {
    this.exigirToken(req);
    return this.estudio.criativosParaComputador(String(d?.slug ?? ''));
  }

  private exigirToken(req: any) {
    if (!this.trabalhos.tokenValido(req.headers?.authorization)) throw new UnauthorizedException('Token do computador do estúdio inválido.');
  }

  @Post('pegar')
  async pegar(@Body() d: any, @Req() req: any) {
    this.exigirToken(req);
    return { trabalho: await this.trabalhos.pegar({ nome: d?.nome, claude: d?.claude }) };
  }

  @Post(':id/andamento')
  andamento(@Param('id') id: string, @Body() d: any, @Req() req: any) {
    this.exigirToken(req);
    return this.trabalhos.andamento(id, d ?? {});
  }
}
