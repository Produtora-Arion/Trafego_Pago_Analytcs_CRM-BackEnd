import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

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

/** A gravação bruta de um vídeo de anúncio: a peça (semana e item, como na avaliação) e o arquivo que vai ser enviado. */
export class GravacaoDto {
  @IsString()
  @MaxLength(80)
  semana: string;

  @IsString()
  @MaxLength(200)
  item: string;

  @IsString()
  @MaxLength(300)
  nome: string;

  @IsInt()
  @Min(1)
  tamanho: number;
}

export class TirarGravacaoDto {
  @IsString()
  @MaxLength(80)
  semana: string;

  @IsString()
  @MaxLength(200)
  item: string;

  @IsString()
  @MaxLength(200)
  arquivo: string;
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
  @IsIn(['manual', 'computador', 'api'])
  motor: 'manual' | 'computador' | 'api';
}

/** Recomeçar o calendário do plano da vez (ou desfazer). */
export class RecomecarRadarDto {
  @IsOptional()
  @IsBoolean()
  desfazer?: boolean;
}

/** O que a equipe disse da pesquisa do radar: um perfil de referência ou um achado. */
export class RetornoRadarDto {
  @IsIn(['perfil', 'achado'])
  tipo: 'perfil' | 'achado';

  /** Perfil: o @ do Instagram. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  arroba?: string;

  /** Achado: o texto como está no radar. */
  @IsOptional()
  @IsString()
  @MaxLength(400)
  texto?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  onde?: string;

  /** Perfil: quero | nao · achado: certo | errado · null apaga. */
  @IsOptional()
  @IsIn(['quero', 'nao', 'certo', 'errado', null])
  valor?: 'quero' | 'nao' | 'certo' | 'errado' | null;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  nota?: string;
}

/** O que a equipe sabe da medição do site (o que tem no Tag Manager, os eventos de conversão). */
export class MedicaoNotasDto {
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  gtm?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  eventos?: string;
}

/** Quero / não quero de uma ideia de criativo (null desfaz). */
export class EscolhaIdeiaDto {
  /** A data da rodada que a tela mostrava. */
  @IsString()
  @MaxLength(40)
  rodada: string;

  @Matches(/^I\d{1,2}$/)
  id: string;

  @IsOptional()
  @IsIn(['quero', 'nao', null])
  valor?: 'quero' | 'nao' | null;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  nota?: string;
}

/** Um anúncio da Biblioteca da Meta (ou de outro lugar) que a equipe guarda como referência. */
export class AnuncioIdeiaDto {
  @IsString()
  @MaxLength(120)
  anunciante: string;

  @IsOptional()
  @IsString()
  @MaxLength(1500)
  link?: string;

  /** "Veiculação iniciada em" (AAAA-MM-DD). */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  desde?: string;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  nota?: string;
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
