import { ehLeadDeTeste, mapearLead, telefoneCrm, variantesTelefone, PerguntaMeta } from './meta-leads.util';

const perguntas: PerguntaMeta[] = [
  { key: 'quem_decide?', label: 'Quem decide?', type: 'CUSTOM' },
  { key: 'email', label: 'Email', type: 'EMAIL' },
  { key: 'nome_completo', label: 'Full name', type: 'FULL_NAME' },
  { key: 'número_do_whatsapp', label: 'WhatsApp number', type: 'WHATSAPP_NUMBER' },
];

describe('telefoneCrm', () => {
  it('tira o +55 do número brasileiro', () => {
    expect(telefoneCrm('+5551999998888')).toBe('51999998888');
    expect(telefoneCrm('555133334444')).toBe('5133334444');
  });
  it('mantém o código do país para número de fora e devolve undefined para vazio', () => {
    expect(telefoneCrm('+351912345678')).toBe('+351912345678');
    expect(telefoneCrm('')).toBeUndefined();
  });
});

describe('variantesTelefone', () => {
  it('cobre os formatos já gravados no CRM', () => {
    expect(variantesTelefone('51999998888')).toEqual(['51999998888', '5551999998888', '+5551999998888', '(51) 99999-8888']);
  });
});

describe('ehLeadDeTeste', () => {
  it('reconhece o lead da ferramenta de teste da Meta', () => {
    const base = { id: '3', created_time: '2026-12-07T17:38:51+0000' };
    expect(ehLeadDeTeste({ ...base, field_data: [{ name: 'nome_completo', values: ['<test lead: dummy data for full_name>'] }] })).toBe(true);
    expect(ehLeadDeTeste({ ...base, field_data: [{ name: 'nome_completo', values: ['Maria Teste'] }] })).toBe(false);
  });
});

describe('mapearLead', () => {
  it('separa contato e perguntas próprias, com a origem do anúncio', () => {
    const r = mapearLead({
      id: '1', created_time: '2026-12-15T14:41:53+0000', platform: 'ig',
      campaign_name: 'FSE | Leads', adset_name: 'Conjunto A', ad_name: 'AD01',
      field_data: [
        { name: 'quem_decide?', values: ['Eu decido'] },
        { name: 'email', values: ['MARIA@exemplo.com'] },
        { name: 'nome_completo', values: ['Maria Teste'] },
        { name: 'número_do_whatsapp', values: ['+5551999998888'] },
      ],
    }, perguntas, 'Casa que Funciona');
    expect(r).toEqual({
      name: 'Maria Teste', email: 'maria@exemplo.com', phone: '51999998888',
      utmSource: 'instagram', utmMedium: 'formulario_instantaneo',
      utmCampaign: 'FSE | Leads', utmContent: 'AD01', utmTerm: 'Conjunto A',
      extras: { 'Quem decide?': 'Eu decido', 'Formulário': 'Casa que Funciona' },
    });
  });

  it('marca lead sem anúncio e funciona sem as perguntas do formulário', () => {
    const r = mapearLead({
      id: '2', created_time: '2026-12-07T17:38:51+0000', is_organic: true,
      field_data: [
        { name: 'first_name', values: ['João'] }, { name: 'last_name', values: ['Silva'] },
        { name: 'phone_number', values: ['+5551988887777'] },
      ],
    }, []);
    expect(r.name).toBe('João Silva');
    expect(r.phone).toBe('51988887777');
    expect(r.utmSource).toBe('meta');
    expect(r.utmCampaign).toBe('Sem anúncio (orgânico ou teste)');
  });
});
