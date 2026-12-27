import { IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/** Avaliação de uma peça (criativo), de uma postagem ou de uma pauta do radar. */
export class AvaliarDto {
  @IsIn(['criativo', 'postagem', 'pauta'])
  tipo: 'criativo' | 'postagem' | 'pauta';

  /** Criativos: "<produto ou _>:<início>"; postagens: "<início>" (AAAA-MM-DD); pautas: a chave do radar (o servidor confere). */
  @IsString()
  @MaxLength(80)
  semana: string;

  /** Criativos: "png/c1-dor" (a peça, todos os formatos); postagens: "P1"; pautas: "R1". */
  @IsString()
  @MaxLength(200)
  item: string;

  @IsIn(['aprovado', 'ajuste', 'recusado'])
  status: 'aprovado' | 'ajuste' | 'recusado';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comentario?: string;
}

/** Liga o cliente do painel a uma pasta do Estúdio (slug vazio desliga). */
export class VinculoDto {
  @IsString()
  @MaxLength(80)
  slug: string;
}

/** Edição direta de uma pauta do radar (texto, dia, gancho escolhido, status). */
export class EditarPautaDto {
  @IsObject()
  campos: Record<string, unknown>;

  /** A versão do radar que a tela mostrava (se o radar foi refeito, a edição é recusada). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  chave?: string;
}

/** Pede o roteiro de uma pauta; com instrução, é um ajuste (reescreve só aquela pauta). */
export class RoteiroPautaDto {
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  instrucao?: string;
}

/** Envia o plano da quinzena ao cliente (ou recolhe, com enviar = false). */
export class EnvioRadarDto {
  @IsBoolean()
  enviar: boolean;

  /** A versão do radar que a tela mostrava (se o radar foi refeito, o envio é recusado). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  chave?: string;
}

/** Envia uma semana de criativos ao cliente (ou recolhe, com enviar = false). */
export class EnvioCriativosDto {
  /** A chave da semana: "<produto ou _>:<início>" (AAAA-MM-DD). */
  @IsString()
  @MaxLength(80)
  semana: string;

  @IsBoolean()
  enviar: boolean;
}

/** Quem escreve o radar: o computador do estúdio (assinatura) ou a API. */
export class MotorRadarDto {
  @IsIn(['computador', 'api'])
  motor: 'computador' | 'api';
}

/** Ritmo do plano de conteúdo do cliente: completo (o de sempre) ou começo leve. */
export class RitmoRadarDto {
  @IsIn(['completo', 'leve'])
  ritmo: 'completo' | 'leve';
}

/** Plano de social media do cliente (ideia do perfil, séries, mix). O servidor normaliza o conteúdo. */
export class PlanoSocialDto {
  @IsObject()
  plano: Record<string, unknown>;

  /** true = refazer agora os próximos posts livres do plano da quinzena com o plano novo. */
  @IsOptional()
  @IsBoolean()
  refazer?: boolean;

  /** O que mudou, em poucas palavras (vai para o Claude no "refazer"). */
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  mudou?: string;

  /** A versão do radar que a tela mostrava. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  chave?: string;
}
