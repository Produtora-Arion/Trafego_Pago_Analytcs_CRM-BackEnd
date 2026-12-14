import { Module } from '@nestjs/common';
import { TrackedUrlsModule } from '../tracked-urls/tracked-urls.module';
import { WebhookConfigModule } from '../webhook-config/webhook-config.module';
import { EstudioAppController, EstudioDriveController, EstudioTrabalhadorController } from './estudio-app.controller';
import { EstudioAppService } from './estudio-app.service';
import { EstudioBanco } from './estudio-banco';
import { EstudioColetaService } from './estudio-coleta.service';
import { EstudioDriveService } from './estudio-drive.service';
import { EstudioTrabalhosService } from './estudio-trabalhos.service';
import { AnalisesController, EstudioArquivoController, EstudioController, EstudioPastasController } from './estudio.controller';
import { EstudioService } from './estudio.service';

@Module({
  imports: [TrackedUrlsModule, WebhookConfigModule],
  controllers: [
    EstudioController, EstudioPastasController, AnalisesController, EstudioArquivoController,
    EstudioAppController, EstudioDriveController, EstudioTrabalhadorController,
  ],
  providers: [EstudioService, EstudioBanco, EstudioColetaService, EstudioDriveService, EstudioTrabalhosService, EstudioAppService],
})
export class EstudioModule {}
