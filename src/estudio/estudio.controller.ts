import { Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminOnlyGuard, AuthUser, SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { EstudioColetaService } from './estudio-coleta.service';
import { exigirEnvioCru, nomeEnviado } from './estudio-app.controller';
import { EstudioGravacoesService } from './estudio-gravacoes.service';
import { EstudioIdeiasService } from './estudio-ideias.service';
import { EstudioMedicaoService } from './estudio-medicao.service';
import { EstudioRadarService } from './estudio-radar.service';
import {
  AnuncioIdeiaDto, AvaliarDto, EditarPautaDto, EnvioCriativosDto, EnvioRadarDto, EscolhaIdeiaDto, GravacaoDto, MedicaoNotasDto, MotorRadarDto, PlanoSocialDto, RecomecarRadarDto,
  RetornoRadarDto, RitmoRadarDto, RoteiroPautaDto, TirarGravacaoDto, VinculoDto,
} from './estudio.dto';
import { PedidoRetorno } from './radar-relatorio';
import { EstudioService } from './estudio.service';

function isAdmin(req: any): boolean {
  return (req.user as AuthUser | undefined)?.role === 'admin';
}

/** customerId efetivo: o cliente logado só enxerga o próprio (o guard já barra um id diferente). */
function tenant(req: any, pedido: string): string {
  const u = req.user as AuthUser | undefined;
  return u && u.role !== 'admin' ? String(u.customerId ?? '') : pedido;
}

/**
 * Estúdio de Criativos dentro do site, por cliente. Admin vê tudo (inclusive o que ainda não foi aprovado).
 *
 * O cliente logado acessa só:
 * - os dados da empresa (GET :customerId, sem as contagens de respostas), os números do Instagram (GET
 *   instagram), a medição do site (GET medicao) e as páginas (GET analises/:id/paginas);
 * - o plano da quinzena que a equipe enviou a ele (GET radar: só o plano e o calendário, sem a pesquisa)
 *   e a resposta a cada pauta (POST avaliacoes com tipo "pauta");
 * - os criativos (anúncios) das semanas que a equipe enviou a ele (GET criativos) e a resposta a cada peça
 *   (POST avaliacoes com tipo "criativo"); nos vídeos, também o roteiro e o envio da gravação bruta (criativos/gravacoes).
 * O resto continua só da equipe. Para liberar outra tela ao cliente, tire o AdminOnlyGuard da rota e
 * acrescente a tela em src/components/painel/acesso.ts (frontend).
 */
@Controller('estudio')
@UseGuards(SupabaseAuthGuard)
export class EstudioController {
  constructor(
    private readonly estudio: EstudioService,
    private readonly coleta: EstudioColetaService,
    private readonly radarSvc: EstudioRadarService,
    private readonly medicaoSvc: EstudioMedicaoService,
    private readonly ideiasSvc: EstudioIdeiasService,
    private readonly gravacoesSvc: EstudioGravacoesService,
  ) {}

  /** Dados da empresa. O cliente recebe a ficha e os produtos, sem as contagens de respostas da equipe. */
  @Get(':customerId')
  async resumo(@Param('customerId') customerId: string, @Req() req: any) {
    const id = tenant(req, customerId);
    if (!isAdmin(req)) {
      const r: any = await this.estudio.resumo(id);
      if (!r?.vinculado) return { vinculado: false, codigo: r?.codigo, motivo: r?.motivo };
      const { avaliacoes: _a, fonte: _f, ...resto } = r;
      return resto;
    }
    const [r, radar] = await Promise.all([this.estudio.resumo(id), this.radarSvc.contagemRespostas(id).catch(() => null)]);
    return r && (r as any).vinculado ? { ...r, respostasRadar: radar } : r;
  }

  /** Os criativos: o admin vê todas as semanas; o cliente, só as que foram enviadas a ele. */
  @Get(':customerId/criativos')
  criativos(@Param('customerId') customerId: string, @Req() req: any) {
    return this.estudio.criativos(tenant(req, customerId), !isAdmin(req));
  }

  /** Envia uma semana de criativos ao cliente (ou recolhe, com enviar = false). */
  @Post(':customerId/criativos/envio')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  enviarCriativos(@Param('customerId') customerId: string, @Body() dto: EnvioCriativosDto) {
    return this.estudio.enviarCriativos(customerId, dto.semana, dto.enviar);
  }

  /** O cliente (ou a equipe, com o arquivo que recebeu por fora) começa a mandar a gravação bruta de um vídeo. */
  @Post(':customerId/criativos/gravacoes')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  iniciarGravacao(@Param('customerId') customerId: string, @Body() dto: GravacaoDto, @Req() req: any) {
    return this.gravacoesSvc.iniciar(tenant(req, customerId), dto, isAdmin(req));
  }

  /** Um pedaço da gravação (corpo cru). Com inicio=-1 e sem corpo, diz até onde o envio chegou. */
  @Put(':customerId/criativos/gravacoes/pedaco')
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  pedacoGravacao(@Param('customerId') customerId: string, @Query('inicio') inicio: string, @Req() req: any) {
    exigirEnvioCru(req);
    return this.gravacoesSvc.pedaco(tenant(req, customerId), String(req.headers['x-envio'] ?? ''), Number(inicio), req);
  }

  @Delete(':customerId/criativos/gravacoes')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  tirarGravacao(@Param('customerId') customerId: string, @Body() dto: TirarGravacaoDto, @Req() req: any) {
    return this.gravacoesSvc.tirar(tenant(req, customerId), dto, isAdmin(req));
  }

  @Get(':customerId/postagens')
  @UseGuards(AdminOnlyGuard)
  postagens(@Param('customerId') customerId: string, @Req() req: any) {
    return this.estudio.postagens(tenant(req, customerId), !isAdmin(req));
  }

  @Get(':customerId/instagram')
  instagram(@Param('customerId') customerId: string, @Req() req: any) {
    return this.estudio.instagram(tenant(req, customerId));
  }

  /** O radar: o admin vê tudo; o cliente, só o plano enviado a ele (sem as descartadas, sem custo, motor e pedidos). */
  @Get(':customerId/radar')
  radar(@Param('customerId') customerId: string, @Req() req: any) {
    return this.radarSvc.radarCompleto(tenant(req, customerId), { cliente: !isAdmin(req) });
  }

  /** Edita uma pauta do radar direto (texto, dia, gancho escolhido, aprovar ou descartar). */
  @Patch(':customerId/radar/pautas/:id')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  editarPauta(@Param('customerId') customerId: string, @Param('id') id: string, @Body() dto: EditarPautaDto) {
    return this.radarSvc.editarPauta(customerId, id, dto.campos, dto.chave);
  }

  /** Escreve o roteiro de uma pauta ou, com instrução, ajusta só ela (computador do estúdio ou API). */
  @Post(':customerId/radar/pautas/:id/roteiro')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  roteiroPauta(@Param('customerId') customerId: string, @Param('id') id: string, @Body() dto: RoteiroPautaDto) {
    return this.radarSvc.roteiro(customerId, id, dto.instrucao ?? '');
  }

  /** Envia o plano da quinzena ao cliente (ou recolhe, com enviar = false). */
  @Post(':customerId/radar/envio')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  enviarRadar(@Param('customerId') customerId: string, @Body() dto: EnvioRadarDto) {
    return this.radarSvc.enviarAoCliente(customerId, dto.chave ?? '', dto.enviar);
  }

  /**
   * Plano de social media deste cliente (ideia do perfil, séries, mix): vale para os próximos planos. Série
   * renomeada muda o nome nos posts de hoje em diante; refazer = refaz os próximos posts livres com o plano novo.
   */
  @Put(':customerId/radar/plano')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  salvarPlano(@Param('customerId') customerId: string, @Body() dto: PlanoSocialDto) {
    return this.radarSvc.salvarPlano(customerId, dto.plano, { refazer: dto.refazer, mudou: dto.mudou, chave: dto.chave });
  }

  /**
   * Recomeça o calendário deste cliente: os posts do plano da vez saem até chegar o próximo radar. Não apaga
   * nada; desfazer = true traz de volta.
   */
  @Post(':customerId/radar/recomecar')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  recomecar(@Param('customerId') customerId: string, @Body() dto: RecomecarRadarDto) {
    return this.radarSvc.recomecar(customerId, !!dto.desfazer);
  }

  /** O que a equipe disse da pesquisa: quero / não quero um perfil, achado certo / errado. */
  @Put(':customerId/radar/retorno')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  retorno(@Param('customerId') customerId: string, @Body() dto: RetornoRadarDto) {
    const pedido: PedidoRetorno =
      dto.tipo === 'perfil'
        ? { tipo: 'perfil', arroba: dto.arroba ?? '', valor: dto.valor === 'quero' || dto.valor === 'nao' ? dto.valor : null }
        : {
            tipo: 'achado',
            texto: dto.texto ?? '',
            onde: dto.onde,
            valor: dto.valor === 'certo' || dto.valor === 'errado' ? dto.valor : null,
            nota: dto.nota,
          };
    return this.radarSvc.salvarRetorno(customerId, pedido);
  }

  /** Medição do site: eventos do Pixel da Meta, IDs do Google Analytics e do Tag Manager e as notas da equipe. */
  @Get(':customerId/medicao')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  medicao(@Param('customerId') customerId: string, @Query('dias') dias: string, @Req() req: any) {
    return this.medicaoSvc.medicao(tenant(req, customerId), Number(dias) || 28);
  }

  /** A equipe anota o que tem no Tag Manager e quais eventos contam como conversão. */
  @Put(':customerId/medicao')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  salvarMedicao(@Param('customerId') customerId: string, @Body() dto: MedicaoNotasDto) {
    return this.medicaoSvc.salvarNotas(customerId, dto);
  }

  /** Ideias de criativos de anúncio da rodada da vez, anúncios guardados e buscas prontas da biblioteca (só a equipe). */
  @Get(':customerId/ideias')
  @UseGuards(AdminOnlyGuard)
  ideias(@Param('customerId') customerId: string) {
    return this.ideiasSvc.ideias(customerId);
  }

  @Put(':customerId/ideias/escolha')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  escolherIdeia(@Param('customerId') customerId: string, @Body() dto: EscolhaIdeiaDto) {
    return this.ideiasSvc.escolher(customerId, dto);
  }

  @Post(':customerId/ideias/anuncios')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  guardarAnuncio(@Param('customerId') customerId: string, @Body() dto: AnuncioIdeiaDto) {
    return this.ideiasSvc.guardarAnuncio(customerId, dto);
  }

  /** O print do anúncio: envio cru (application/octet-stream), com o nome do arquivo em x-nome. */
  @Post(':customerId/ideias/anuncios/:id/print')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  printDoAnuncio(@Param('customerId') customerId: string, @Param('id') id: string, @Req() req: any) {
    exigirEnvioCru(req);
    return this.ideiasSvc.receberPrint(customerId, id, nomeEnviado(req, 'print.png'), req);
  }

  @Delete(':customerId/ideias/anuncios/:id')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  tirarAnuncio(@Param('customerId') customerId: string, @Param('id') id: string) {
    return this.ideiasSvc.tirarAnuncio(customerId, id);
  }

  /** Ritmo do plano deste cliente: completo (o de sempre) ou começo leve. Vale a partir do próximo plano. */
  @Post(':customerId/radar/ritmo')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  definirRitmo(@Param('customerId') customerId: string, @Body() dto: RitmoRadarDto) {
    return this.radarSvc.definirRitmo(customerId, dto.ritmo);
  }

  /**
   * O cliente aprova, pede ajuste ou recusa uma pauta do radar ou uma peça de anúncio (de semana enviada a
   * ele), com um comentário. Postagens: só a equipe por enquanto. O admin pode registrar a resposta que o
   * cliente deu por fora (fica marcada como da equipe).
   */
  @Post(':customerId/avaliacoes')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  avaliar(@Param('customerId') customerId: string, @Body() dto: AvaliarDto, @Req() req: any) {
    const u = req.user as AuthUser | undefined;
    const quem = { admin: isAdmin(req), email: u?.email ?? null };
    const id = tenant(req, customerId);
    if (dto.tipo === 'pauta') return this.radarSvc.responder(id, dto.item, dto, quem);
    if (!quem.admin && dto.tipo !== 'criativo') throw new ForbiddenException('Esta parte do Estúdio ainda não está liberada para o cliente.');
    return this.estudio.avaliar(id, dto, quem);
  }

  /** Coleta quinzenal do servidor (Instagram, nicho, Google, diagnóstico e plano): situação e última rodada. */
  @Get(':customerId/coleta')
  @UseGuards(AdminOnlyGuard)
  situacaoColeta(@Param('customerId') customerId: string) {
    return this.coleta.situacao(customerId);
  }

  /** Roda a coleta agora, sem esperar a próxima quinzena (em segundo plano; o site acompanha pela rota acima). */
  @Post(':customerId/coleta')
  @UseGuards(AdminOnlyGuard)
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  async atualizarColeta(@Param('customerId') customerId: string) {
    if (!(await this.estudio.clienteDo(customerId))) {
      throw new NotFoundException('Este cliente ainda não está ligado a uma pasta do Estúdio de Criativos.');
    }
    void this.coleta.atualizar(customerId, 'manual').catch(() => undefined);
    return this.coleta.situacao(customerId);
  }

  /** Liga este cliente a uma pasta do Estúdio (slug vazio desliga). */
  @Post(':customerId/vinculo')
  @UseGuards(AdminOnlyGuard)
  vincular(@Param('customerId') customerId: string, @Body() dto: VinculoDto) {
    return this.estudio.vincular(customerId, dto.slug);
  }
}

/** Quem faz o radar de todos os clientes: manual pelo chat (padrão), o computador do estúdio ou a API. Só admin. */
@Controller('estudio-radar-motor')
@UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
export class EstudioRadarMotorController {
  constructor(private readonly radarSvc: EstudioRadarService) {}

  @Get()
  situacao() {
    return this.radarSvc.situacaoMotor();
  }

  @Put()
  definir(@Body() dto: MotorRadarDto) {
    return this.radarSvc.definirMotor(dto.motor);
  }
}

/** As pastas de cliente do Estúdio (para ligar um cliente do painel a uma delas). Só admin. */
@Controller('estudio-pastas')
@UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
export class EstudioPastasController {
  constructor(private readonly estudio: EstudioService) {}

  @Get()
  pastas() {
    return this.estudio.pastas();
  }
}

/** Análises que não dependem do Estúdio (dados do próprio CRM). O cliente vê as do próprio site. */
@Controller('analises')
@UseGuards(SupabaseAuthGuard)
export class AnalisesController {
  constructor(private readonly estudio: EstudioService) {}

  /** Site e páginas: acessos, cliques e formulários das URLs monitoradas (só contagens). */
  @Get(':customerId/paginas')
  paginas(@Param('customerId') customerId: string, @Query('dias') dias: string, @Req() req: any) {
    return this.estudio.paginas(tenant(req, customerId), Number(dias) || 28);
  }
}

/**
 * Imagens do Estúdio por endereço assinado (o <img> não manda o token de login).
 * Sem guard de login de propósito: quem vale é a assinatura, que só sai das rotas
 * acima (com login e isolamento por cliente) e vence em 6 horas.
 */
@Controller('estudio-arquivo')
export class EstudioArquivoController {
  constructor(private readonly estudio: EstudioService) {}

  @Get()
  // Uma tela de criativos carrega dezenas de miniaturas de uma vez.
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  async arquivo(@Query() q: any, @Req() req: any, @Res() res: any) {
    const faixa = typeof req.headers?.range === 'string' ? req.headers.range : undefined;
    const arq = await this.estudio.arquivoAssinado(q, faixa);
    if (!arq) {
      res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Arquivo não encontrado ou link vencido.');
      return;
    }
    res.set({
      'Content-Type': arq.tipo,
      'Cache-Control': 'private, max-age=3600',
      // O helmet põe same-origin por padrão; a imagem é mostrada no site (outro domínio).
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    // SVG aberto direto no navegador não roda script.
    if (arq.tipo === 'image/svg+xml') res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    if ('dados' in arq) {
      res.send(arq.dados);
      return;
    }
    // Vídeo, PDF e arquivo grande: em partes (o player pede faixas de bytes).
    const { corpo, tamanho, faixa: f } = arq.aberto;
    res.set('Accept-Ranges', 'bytes');
    if (f) {
      res.status(206).set({ 'Content-Range': `bytes ${f.ini}-${f.fim}/${tamanho}`, 'Content-Length': String(f.fim - f.ini + 1) });
    } else {
      res.status(200).set('Content-Length', String(tamanho));
    }
    corpo.on('error', () => res.destroy());
    req.on('close', () => corpo.destroy());
    corpo.pipe(res);
  }
}
