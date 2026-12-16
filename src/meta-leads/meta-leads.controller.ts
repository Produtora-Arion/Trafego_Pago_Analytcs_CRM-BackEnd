import { Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { AdminOnlyGuard, SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { MetaLeadsService } from './meta-leads.service';

/** Importação dos leads do formulário instantâneo — 100% administrativa, como o resto de Conexões. */
@Controller('meta-leads')
@UseGuards(SupabaseAuthGuard, AdminOnlyGuard)
export class MetaLeadsController {
  constructor(private readonly service: MetaLeadsService) {}

  @Get(':customerId')
  situacao(@Param('customerId') customerId: string) {
    return this.service.situacao(customerId);
  }

  @Post(':customerId/sincronizar')
  async sincronizar(@Param('customerId') customerId: string) {
    const { novos, atualizados, falhas } = await this.service.sincronizar(customerId);
    return { novos, atualizados, falhas, ...(await this.service.situacao(customerId)) };
  }
}
