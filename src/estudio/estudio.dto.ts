import { IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/** Avaliação de uma peça (criativo) ou de uma postagem pelo cliente. */
export class AvaliarDto {
  @IsIn(['criativo', 'postagem'])
  tipo: 'criativo' | 'postagem';

  /** Criativos: "<produto ou _>:<início>"; postagens: "<início>" (AAAA-MM-DD). */
  @IsString()
  @MaxLength(80)
  semana: string;

  /** Criativos: "png/c1-dor" (a peça, todos os formatos); postagens: "P1". */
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

/** Quem escreve o radar: o computador do estúdio (assinatura) ou a API. */
export class MotorRadarDto {
  @IsIn(['computador', 'api'])
  motor: 'computador' | 'api';
}
