/** Pergunta do formulário instantâneo, como a Meta devolve em leadgen_forms?fields=questions. */
export interface PerguntaMeta {
  key: string;
  label?: string;
  type?: string;
}

/** Lead bruto de /{form_id}/leads. */
export interface LeadMeta {
  id: string;
  created_time: string;
  ad_name?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  platform?: string;
  is_organic?: boolean;
  field_data?: { name: string; values?: string[] }[];
}

export interface LeadMapeado {
  name?: string;
  email?: string;
  phone?: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  extras: Record<string, string>;
}

const TIPO_TELEFONE = new Set(['PHONE', 'WHATSAPP_NUMBER', 'WORK_PHONE_NUMBER']);
const TIPO_EMAIL = new Set(['EMAIL', 'WORK_EMAIL']);

/** Sem o tipo da pergunta (formulário apagado), reconhece pelos nomes padrão da Meta. */
const TIPO_PELA_CHAVE: Record<string, string> = {
  full_name: 'FULL_NAME', first_name: 'FIRST_NAME', last_name: 'LAST_NAME',
  email: 'EMAIL', work_email: 'WORK_EMAIL',
  phone_number: 'PHONE', whatsapp_number: 'WHATSAPP_NUMBER', work_phone_number: 'WORK_PHONE_NUMBER',
};

/**
 * Telefone no formato que o CRM usa: só DDD + número para o Brasil ("+5551999999999" → "51999999999").
 * Número de fora mantém o "+" e o código do país.
 */
export function telefoneCrm(bruto?: string): string | undefined {
  const digitos = (bruto ?? '').replace(/\D/g, '');
  if (!digitos) return undefined;
  if (digitos.startsWith('55') && (digitos.length === 12 || digitos.length === 13)) return digitos.slice(2);
  return (bruto ?? '').trim().startsWith('+') ? `+${digitos}` : digitos;
}

/** As formas como o mesmo número pode já estar gravado no CRM (site, WhatsApp, digitado à mão). */
export function variantesTelefone(telefone: string): string[] {
  const formas = new Set([telefone]);
  if (/^\d{10,11}$/.test(telefone)) {
    formas.add(`55${telefone}`);
    formas.add(`+55${telefone}`);
    const numero = telefone.slice(2);
    formas.add(`(${telefone.slice(0, 2)}) ${numero.slice(0, -4)}-${numero.slice(-4)}`);
  }
  return [...formas];
}

const limpar = (v?: string, max = 200) => v?.trim().slice(0, max) || undefined;

/** Lead criado pela ferramenta de teste da Meta ("<test lead: dummy data for …>"): não é pessoa. */
export function ehLeadDeTeste(lead: LeadMeta): boolean {
  return (lead.field_data ?? []).some((f) => (f.values ?? []).some((v) => String(v).trim().toLowerCase().startsWith('<test lead')));
}

/** Traduz um lead do formulário instantâneo para os campos do CRM. Perguntas próprias vão para `extras`. */
export function mapearLead(lead: LeadMeta, perguntas: PerguntaMeta[], formulario?: string): LeadMapeado {
  const porChave = new Map(perguntas.map((p) => [p.key, p]));
  const extras: Record<string, string> = {};
  const partes: { nome?: string; sobrenome?: string } = {};
  let name: string | undefined;
  let email: string | undefined;
  let phone: string | undefined;

  for (const campo of lead.field_data ?? []) {
    const valor = (campo.values ?? []).map((v) => String(v).trim()).filter(Boolean).join(', ');
    if (!valor) continue;
    const pergunta = porChave.get(campo.name);
    const tipo = pergunta?.type ?? TIPO_PELA_CHAVE[campo.name];

    if (tipo === 'FULL_NAME' && !name) { name = valor; continue; }
    if (tipo === 'FIRST_NAME') { partes.nome = valor; continue; }
    if (tipo === 'LAST_NAME') { partes.sobrenome = valor; continue; }
    if (tipo && TIPO_EMAIL.has(tipo) && !email) { email = valor.toLowerCase(); continue; }
    if (tipo && TIPO_TELEFONE.has(tipo) && !phone) { phone = telefoneCrm(valor); continue; }
    extras[pergunta?.label?.trim() || campo.name] = valor;
  }

  if (!name) name = [partes.nome, partes.sobrenome].filter(Boolean).join(' ') || undefined;
  if (formulario) extras['Formulário'] = formulario;

  return {
    name: limpar(name),
    email: limpar(email, 255),
    phone,
    utmSource: lead.platform === 'ig' ? 'instagram' : lead.platform === 'fb' ? 'facebook' : 'meta',
    utmMedium: 'formulario_instantaneo',
    utmCampaign: limpar(lead.campaign_name ?? lead.campaign_id) ?? (lead.is_organic ? 'Sem anúncio (orgânico ou teste)' : undefined),
    utmContent: limpar(lead.ad_name),
    utmTerm: limpar(lead.adset_name),
    extras,
  };
}
