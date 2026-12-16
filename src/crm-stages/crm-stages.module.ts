import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CrmStage } from './crm-stage.entity';
import { CrmStagesService } from './crm-stages.service';
import { CrmStagesController } from './crm-stages.controller';
import { CrmBoardsService } from './crm-boards.service';
import { CrmBoardsController } from './crm-boards.controller';
import { Lead } from '../leads/lead.entity';

@Module({
  imports: [TypeOrmModule.forFeature([CrmStage, Lead])],
  controllers: [CrmStagesController, CrmBoardsController],
  providers: [CrmStagesService, CrmBoardsService],
  exports: [CrmStagesService, CrmBoardsService],
})
export class CrmStagesModule {}
