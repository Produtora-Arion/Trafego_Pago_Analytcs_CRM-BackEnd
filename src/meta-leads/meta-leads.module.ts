import { Module } from '@nestjs/common';
import { CrmStagesModule } from '../crm-stages/crm-stages.module';
import { LeadsModule } from '../leads/leads.module';
import { WebhookConfigModule } from '../webhook-config/webhook-config.module';
import { MetaLeadsController } from './meta-leads.controller';
import { MetaLeadsService } from './meta-leads.service';

@Module({
  imports: [LeadsModule, CrmStagesModule, WebhookConfigModule],
  controllers: [MetaLeadsController],
  providers: [MetaLeadsService],
})
export class MetaLeadsModule {}
