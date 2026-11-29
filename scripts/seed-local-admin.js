/**
 * Local-only seed script to populate realistic demo conversations, reservation states,
 * Kanban stages across the entire funnel, handoffs, notes, and log events for localhost preview.
 * NEVER run this in production!
 */
const fs = require('fs');
const path = require('path');

process.chdir(path.join(__dirname, '..'));

const context = require('../src/utils/context');
const handoff = require('../src/utils/handoff');

console.log('🌱 Populando ambiente local de demonstração (Atendimentos + Kanban + KPIs)...');

context.clearAllConversations();
handoff.clearAllHandoffs();

const demoGuests = [
  {
    phone: '5521998421104',
    name: 'Camila Rocha',
    handoff: true,
    notes: 'Prefere quarto no andar térreo; sinal combinado para hoje.',
    state: {
      regionAsked: true,
      regionKnown: true,
      checkIn: '2026-12-18',
      checkOut: '2026-12-21',
      adults: 2,
      children: 1,
      childrenAges: [6],
      selectedRoom: 'Conchas',
    },
    availability: { available: true, rooms: ['Conchas', 'Dunas'] },
    quote: { total: 1499.7, nights: 3, room: 'Conchas', adults: 2, children: 1 },
    quotePresented: true,
    handoffConfirmed: true,
    messages: [
      { role: 'user', content: 'Olá, gostaria de verificar disponibilidade para 18/12 a 21/12, somos 2 adultos e 1 criança de 6 anos.' },
      { role: 'assistant', content: 'Olá! Seja muito bem-vinda ao Casarão do Luar 🌙✨ Antes de consultar, você já conhece a nossa região aqui em Cabo Frio?' },
      { role: 'user', content: 'Sim, já conhecemos! Adoramos a Praia do Peró.' },
      { role: 'assistant', content: 'Que maravilha! Consultei aqui na HospedInn e temos disponibilidade de 18/12/2026 a 21/12/2026 (3 noites) nas suítes Conchas e Dunas. Para 2 adultos e 1 criança de 6 anos na Suíte Conchas, o valor total fica R$ 1.499,70 com café da manhã incluso. Gostaria de seguir com essa opção?' },
      { role: 'user', content: 'Perfeito! Gostei muito da Suíte Conchas, quero fechar!' },
      { role: 'assistant', content: '✨ Perfeito! Vou encaminhar seus dados para nosso especialista dar continuidade ao atendimento e confirmar sua reserva na Suíte Conchas (18/12 a 21/12 — R$ 1.499,70).' },
    ],
  },
  {
    phone: '5511987314420',
    name: 'Rafael Mendes',
    handoff: true,
    notes: 'Família de 4 adultos; pediu estacionamento.',
    state: {
      regionAsked: true,
      regionKnown: false,
      checkIn: '2027-01-08',
      checkOut: '2027-01-12',
      adults: 4,
      children: 0,
      selectedRoom: 'Peró',
    },
    availability: { available: true, rooms: ['Peró'] },
    quote: { total: 2159.6, nights: 4, room: 'Peró', adults: 4, children: 0 },
    quotePresented: true,
    handoffConfirmed: true,
    messages: [
      { role: 'user', content: 'Oi, quero falar com um atendente sobre reserva para 4 adultos de 08/01 a 12/01 na suíte Peró.' },
      { role: 'assistant', content: 'Claro! Já verifiquei que temos vaga na Suíte Peró (08/01 a 12/01 — 4 noites, total R$ 2.159,60) e estou passando sua conversa agora mesmo para nossa equipe humana te ajudar nos detalhes finais.' },
    ],
  },
  {
    phone: '5521991158832',
    name: 'Mariana Costa',
    handoff: false,
    manualStage: 'confirmada',
    notes: 'Sinal de 50% (R$ 899,85) confirmado via Pix.',
    state: {
      regionAsked: true,
      regionKnown: true,
      checkIn: '2026-12-04',
      checkOut: '2026-12-07',
      adults: 2,
      children: 0,
      selectedRoom: 'Conchas',
    },
    availability: { available: true, rooms: ['Conchas'] },
    quote: { total: 1799.7, nights: 3, room: 'Conchas', adults: 2, children: 0 },
    quotePresented: true,
    handoffConfirmed: true,
    messages: [
      { role: 'user', content: 'Acabei de enviar o comprovante do Pix do sinal para 04/12 a 07/12 na Suíte Conchas!' },
      { role: 'assistant', content: 'Comprovante recebido! Sua reserva na Suíte Conchas (04/12 a 07/12) está 100% confirmada. Será uma alegria receber vocês no Casarão do Luar!' },
    ],
  },
  {
    phone: '5522997103388',
    name: 'Lucas Almeida',
    handoff: false,
    state: {
      regionAsked: true,
      regionKnown: true,
      checkIn: '2026-12-11',
      checkOut: '2026-12-13',
      adults: 2,
      children: 0,
      selectedRoom: 'Dunas',
    },
    availability: { available: true, rooms: ['Dunas', 'Conchas'] },
    quote: { total: 799.8, nights: 2, room: 'Dunas', adults: 2, children: 0 },
    quotePresented: true,
    messages: [
      { role: 'user', content: 'Quanto fica um fim de semana para casal de 11/12 a 13/12?' },
      { role: 'assistant', content: 'Temos vaga de 11/12/2026 a 13/12/2026 (2 noites) para 2 adultos! Na Suíte Dunas o valor total fica R$ 799,80 com café da manhã artesanal incluso. O que achou?' },
      { role: 'user', content: 'Legal, vou confirmar com meu marido e já te aviso!' },
      { role: 'assistant', content: 'Combinado! Fico por aqui à disposição assim que decidirem 😊' },
    ],
  },
  {
    phone: '5531992047712',
    name: 'Fernanda Lima',
    handoff: false,
    state: {
      regionAsked: true,
      regionKnown: false,
      checkIn: '2026-12-29',
      checkOut: '2027-01-03',
      adults: 2,
      children: 2,
      childrenAges: [4, 9],
      selectedRoom: null,
    },
    availability: { available: false, rooms: [] },
    messages: [
      { role: 'user', content: 'Vocês têm vaga para o Réveillon de 29/12 a 03/01? Somos 2 adultos e 2 crianças (4 e 9 anos).' },
      { role: 'assistant', content: 'Para o período de 29/12/2026 a 03/01/2027 estamos com lotação máxima 😔 Mas verifiquei datas próximas e temos disponibilidade de 04/01/2027 a 09/01/2027. Alguma dessas datas funcionaria para vocês?' },
    ],
  },
  {
    phone: '5521976550091',
    name: 'Bruno Oliveira',
    handoff: false,
    state: {
      regionAsked: true,
      regionKnown: false,
    },
    messages: [
      { role: 'user', content: 'Boa noite! Vocês aceitam pet de pequeno porte?' },
      { role: 'assistant', content: 'Boa noite! Seja bem-vindo ao Casarão do Luar 🌙 Sim, somos pet friendly para pets de pequeno porte mediante taxa única de higienização. Você já conhece a nossa região aqui no Peró? Se quiser, pode me passar as datas desejadas para eu verificar disponibilidade!' },
      { role: 'user', content: 'Que ótimo! Seria para o próximo fim de semana, de sexta a domingo.' },
    ],
  },
];

for (const g of demoGuests) {
  for (const m of g.messages) {
    context.appendMessage(g.phone, m.role, m.content);
    if (m.role === 'user') {
      context.applyDeterministicAutoTags(g.phone, m.content);
    }
  }
  if (g.name) context.setPushName(g.phone, g.name);
  context.updateState(g.phone, g.state);
  if (g.availability) {
    context.persistResult(g.phone, 'availability', { checkIn: g.state.checkIn, checkOut: g.state.checkOut, adults: g.state.adults }, g.availability);
  }
  if (g.quote) {
    context.persistResult(g.phone, 'quote', { checkIn: g.state.checkIn, checkOut: g.state.checkOut, adults: g.state.adults, room: g.quote.room }, g.quote);
  }
  if (g.quotePresented) context.markQuotePresented(g.phone);
  if (g.handoffConfirmed) context.markHandoffConfirmed(g.phone);
  if (g.handoff) handoff.triggerHandoff(g.phone, 'demo_seed');
  if (g.manualStage) context.setKanbanStage(g.phone, g.manualStage);
  if (g.notes) context.setConversationNotes(g.phone, g.notes);
}

// Aplica etiquetas realistas nos leads demo para visualizar cores dos cards
const allTags = context.listTags();
const findTag = (name) => allTags.find((t) => t.name.toLowerCase() === name.toLowerCase());
const demoTagAssignments = [
  { phone: '5521998421104', tags: ['Meta Ads', 'VIP'] },
  { phone: '5511987314420', tags: ['Feriado / Pacote'] },
  { phone: '5521991158832', tags: ['Comprovante Pix'] },
  { phone: '5522997103388', tags: ['Instagram'] },
  { phone: '5521976550091', tags: ['Indicação'] },
];
for (const assign of demoTagAssignments) {
  const ids = assign.tags.map((n) => findTag(n)).filter(Boolean).map((t) => t.id);
  if (ids.length) context.setConversationTags(assign.phone, ids);
}

const logFile = path.join(__dirname, '..', 'logs', 'app.log');
fs.mkdirSync(path.dirname(logFile), { recursive: true });
const now = Date.now();
const sampleLogs = [
  `[${new Date(now - 3600000).toISOString()}] [INFO] [webhook] Mensagem recebida {"phone":"55*****1104","pushName":"Camila","text":"Olá! Gostaria de saber disponibilidade para 18/12 a 21/12"}`,
  `[${new Date(now - 3540000).toISOString()}] [INFO] [hospedinn] Disponibilidade confirmada {"phone":"55*****1104","checkIn":"2026-12-18","checkOut":"2026-12-21","rooms":"Conchas, Dunas"}`,
  `[${new Date(now - 3500000).toISOString()}] [INFO] [evolution] sendText success {"phoneNumber":"55*****1104","status":201}`,
  `[${new Date(now - 2400000).toISOString()}] [INFO] [handoff] Handoff acionado {"phoneNumber":"55*****1104","reason":"fechamento_cotacao"}`,
  `[${new Date(now - 1800000).toISOString()}] [INFO] [webhook] Mensagem recebida {"phone":"55*****4420","pushName":"Rafael","text":"Oi, quero falar com um atendente sobre reserva na suíte Peró"}`,
  `[${new Date(now - 1780000).toISOString()}] [INFO] [handoff] Handoff acionado {"phoneNumber":"55*****4420","reason":"pedido_atendente"}`,
  `[${new Date(now - 900000).toISOString()}] [INFO] [webhook] Mensagem recebida {"phone":"55*****7712","pushName":"Fernanda","text":"Vocês têm vaga para o Réveillon de 29/12 a 03/01?"}`,
  `[${new Date(now - 880000).toISOString()}] [INFO] [orchestrator] Datas alternativas sugeridas {"phone":"55*****7712","alternatives":"04/01/2027 a 09/01/2027"}`,
  `[${new Date(now - 870000).toISOString()}] [INFO] [evolution] sendText success {"phoneNumber":"55*****7712","status":201}`,
];
fs.writeFileSync(logFile, sampleLogs.join('\n') + '\n', 'utf-8');

console.log('✅ 6 hóspedes distribuídos nas etapas do Kanban (Novo → Qualificação → Cotação → Fechamento → Confirmada) + logs criados!');
