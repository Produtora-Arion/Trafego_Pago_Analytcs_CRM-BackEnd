import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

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
