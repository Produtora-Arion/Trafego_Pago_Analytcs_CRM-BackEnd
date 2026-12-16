import {
  BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminOnlyGuard, AuthUser, SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { CrmBoardsService, ORIGENS, OrigemLead } from './crm-boards.service';

export class CreateCrmBoardDto {
  @IsString() customerId: string;
  @IsString() @MaxLength(60) name: string;
  /** Nome para o CRM que já existia — só usado ao criar o segundo. */
  @IsOptional() @IsString() @MaxLength(60) currentName?: string;
}

export class RenameCrmBoardDto {
  @IsString() @MaxLength(60) name: string;
}

export class LinkCrmBoardDto {
  @IsString() customerId: string;
  @IsIn(ORIGENS) origem: OrigemLead;
  @IsOptional() @IsString() @MaxLength(64) referencia?: string;
  @IsOptional() @IsInt() boardId?: number | null;
}

/** O cliente só lista os próprios CRMs; criar, renomear, excluir e vincular é do administrador. */
@Controller('crm-boards')
@UseGuards(SupabaseAuthGuard)
export class CrmBoardsController {
  constructor(private readonly service: CrmBoardsService) {}

  @Get()
  listar(@Query('customerId') customerId: string | undefined, @Req() req: any) {
    const u = req.user as AuthUser | undefined;
    const id = u && u.role !== 'admin' ? u.customerId : customerId;
    if (!id) throw new BadRequestException('customerId é obrigatório');
    return this.service.listar(id);
  }

  @Post()
  @UseGuards(AdminOnlyGuard)
  criar(@Body() body: CreateCrmBoardDto) {
    return this.service.criar(body.customerId, body.name, body.currentName);
  }

  @Get('links/:customerId')
  @UseGuards(AdminOnlyGuard)
  vinculos(@Param('customerId') customerId: string) {
    return this.service.vinculos(customerId);
  }

  @Put('links')
  @UseGuards(AdminOnlyGuard)
  vincular(@Body() body: LinkCrmBoardDto) {
    return this.service.vincular(body.customerId, body.origem, body.referencia ?? '', body.boardId ?? null);
  }

  @Patch(':id')
  @UseGuards(AdminOnlyGuard)
  renomear(@Param('id', ParseIntPipe) id: number, @Body() body: RenameCrmBoardDto) {
    return this.service.renomear(id, body.name);
  }

  @Delete(':id')
  @UseGuards(AdminOnlyGuard)
  excluir(@Param('id', ParseIntPipe) id: number) {
    return this.service.excluir(id);
  }
}
