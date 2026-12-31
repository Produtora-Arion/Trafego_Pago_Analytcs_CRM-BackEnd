import { Module } from '@nestjs/common';
import { GoogleAdsModule } from '../google-ads/google-ads.module';
import { TrackedUrlsModule } from '../tracked-urls/tracked-urls.module';
import { WebhookConfigModule } from '../webhook-config/webhook-config.module';
import { EstudioAppController, EstudioDriveController, EstudioTrabalhadorController } from './estudio-app.controller';
import { EstudioAppService } from './estudio-app.service';
import { EstudioBanco } from './estudio-banco';
import { EstudioColetaService } from './estudio-coleta.service';
import { EstudioDriveService } from './estudio-drive.service';
import { EstudioGravacoesService } from './estudio-gravacoes.service';
import { EstudioIdeiasService } from './estudio-ideias.service';
import { EstudioMedicaoService } from './estudio-medicao.service';
import { EstudioRadarService } from './estudio-radar.service';
import { EstudioTrabalhosService } from './estudio-trabalhos.service';
import { AnalisesController, EstudioArquivoController, EstudioController, EstudioPastasController, EstudioRadarMotorController } from './estudio.controller';
import { EstudioService } from './estudio.service';

@Module({
  imports: [TrackedUrlsModule, WebhookConfigModule, GoogleAdsModule],
  controllers: [
    EstudioController, EstudioPastasController, AnalisesController, EstudioArquivoController, EstudioRadarMotorController,
    EstudioAppController, EstudioDriveController, EstudioTrabalhadorController,
  ],
  providers: [
    EstudioService, EstudioBanco, EstudioColetaService, EstudioDriveService, EstudioTrabalhosService, EstudioAppService, EstudioRadarService,
    EstudioMedicaoService, EstudioIdeiasService, EstudioGravacoesService,
  ],
})
export class EstudioModule {}
