/**
 * Ritmo do plano de conteúdo de cada cliente (postagens/social.json › ritmo):
 * - completo (padrão): o plano de sempre, com feed quase todo dia e stories todo dia;
 * - leve: começo leve, para perfil parado ou que está começando (3 posts por semana e stories em 3 dias).
 * Escolher o ritmo grava também a frequência dele (social.json › frequencia), que a equipe pode ajustar
 * depois no Estúdio (Postagens › Contas e ritmo). A mesma tabela está em Criativos/painel/servidor.mjs.
 */

export type Ritmo = 'completo' | 'leve';

export const TIPOS_FREQUENCIA = ['reels', 'carrossel', 'post', 'stories', 'tiktok'] as const;

export const RITMOS: Record<Ritmo, { nome: string; resumo: string; frequencia: Record<string, number> }> = {
  completo: {
    nome: 'Completo',
    resumo: 'O plano de sempre: Reels, carrossel e post quase todo dia e stories todo dia.',
    frequencia: { reels: 3, carrossel: 2, post: 1, stories: 7, tiktok: 0 },
  },
  leve: {
    nome: 'Começo leve',
    resumo: 'Para perfil parado ou que está começando: 3 posts por semana e stories em 3 dias, com pouca gravação.',
    frequencia: { reels: 1, carrossel: 1, post: 1, stories: 3, tiktok: 0 },
  },
};

export function ritmoDe(social: any): Ritmo {
  return social?.ritmo === 'leve' ? 'leve' : 'completo';
}

/** A frequência do ritmo, mantendo o TikTok que já estava combinado no completo (no leve, o Reels vai para o TikTok). */
export function frequenciaDoRitmo(ritmo: Ritmo, atual?: Record<string, unknown> | null): Record<string, number> {
  const f = { ...RITMOS[ritmo].frequencia };
  const tiktok = Number(atual?.tiktok);
  if (ritmo === 'completo' && tiktok > 0) f.tiktok = Math.min(tiktok, 21);
  return f;
}

/** A frequência que vale: a combinada (social.json) ou, sem ela, a do ritmo. */
export function frequenciaDe(social: any): { frequencia: Record<string, number>; combinada: boolean } {
  const salva = social?.frequencia && typeof social.frequencia === 'object' ? social.frequencia : null;
  if (!salva) return { frequencia: frequenciaDoRitmo(ritmoDe(social)), combinada: false };
  const frequencia: Record<string, number> = {};
  for (const k of TIPOS_FREQUENCIA) frequencia[k] = Math.min(Math.max(parseInt(String(salva[k] ?? 0), 10) || 0, 0), 21);
  return { frequencia, combinada: true };
}

/** O que vai para o Claude sobre o ritmo (fora do texto fixo, que é igual para todos os clientes). */
export function textoRitmo(ritmo: Ritmo) {
  return ritmo === 'leve'
    ? 'Ritmo do plano: começo leve (siga a cadência "Começo leve" do método: menos posts, pouca gravação, e diga em "decisoes" quando já der para subir um degrau).'
    : 'Ritmo do plano: completo (a cadência "Completo" do método).';
}
