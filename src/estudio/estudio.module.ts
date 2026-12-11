import { Module } from '@nestjs/common';
import { TrackedUrlsModule } from '../tracked-urls/tracked-urls.module';
import { WebhookConfigModule } from '../webhook-config/webhook-config.module';
import { EstudioBanco } from './estudio-banco';
import { EstudioColetaService } from './estudio-coleta.service';
import { AnalisesController, EstudioArquivoController, EstudioController, EstudioPastasController } from './estudio.controller';
import { EstudioService } from './estudio.service';

@Module({
  imports: [TrackedUrlsModule, WebhookConfigModule],
  controllers: [EstudioController, EstudioPastasController, AnalisesController, EstudioArquivoController],
  providers: [EstudioService, EstudioBanco, EstudioColetaService],
})
export class EstudioModule {}
