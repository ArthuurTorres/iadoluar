/**
 * Testes de regressão dos 3 relatórios pendentes da equipe:
 * - #9 Ana Paula: "Dia 30 de janeiro pro dia 31" + "Quanto ficaria?" (parse do conector "pro",
 *   não re-perguntar hóspedes, não disparar cotação fantasma de 06/01..09/01 indisponível)
 * - #6 Giovanna: "sobre o ano novo de 2027 para 2028 qual seria o valor?" -> informa calendário fechado
 *   (sem reenviar cotação antiga de maio e sem confundir com Réveillon 2026/2027 lotado)
 * - #8 Catiele: Semana Santa 21/03 a 28/03/2027 (incluindo 20/03 a 23/03 e texto "semana santa") ->
 *   informa preferência para grupos maiores (>15 pessoas) e direciona para a equipe humana (handoff)
 */
const assert = require('assert');
const Module = require('module');

process.env.HUMAN_DELAY_MS = '0';

const memHist = new Map();
const memState = new Map();
const handoffs = [];
const notesSaved = [];

const defaultState = (phone) => ({
  phoneNumber: phone,
  stage: 'greeting',
  checkIn: null,
  checkOut: null,
  adults: null,
  children: null,
  childrenAges: null,
  selectedRoom: null,
  lastAvailability: null,
  lastQuote: null,
  regionAsked: true,
  regionKnown: true,
  quotePresented: false,
  quoteGenerated: false,
  handoffConfirmed: false,
  kanbanStage: null,
  notes: '',
  language: 'pt',
  languageAsked: true,
});

const mockContext = {
  getHistory: (p) => [...(memHist.get(p) || [])],
  getFullHistory: (p) => [...(memHist.get(p) || [])],
  appendMessage: (p, role, content) => {
    const arr = memHist.get(p) || [];
    arr.push({ role, content, timestamp: new Date().toISOString() });
    memHist.set(p, arr);
  },
  appendMessageWithState: (p, role, content) => {
    mockContext.appendMessage(p, role, content);
  },
  getState: (p) => {
    if (!memState.has(p)) memState.set(p, defaultState(p));
    return { ...memState.get(p) };
  },
  updateState: (p, patch) => {
    const cur = mockContext.getState(p);
    const next = { ...cur, ...patch };
    memState.set(p, next);
    return next;
  },
  persistResult: (p, kind, params, result) => {
    const cur = mockContext.getState(p);
    if (kind === 'availability') cur.lastAvailability = { params, result, timestamp: new Date().toISOString() };
    if (kind === 'quote') { cur.lastQuote = { params, result, timestamp: new Date().toISOString() }; cur.quoteGenerated = true; }
    memState.set(p, cur);
  },
  markQuotePresented: (p) => mockContext.updateState(p, { quotePresented: true }),
  markHandoffConfirmed: (p) => mockContext.updateState(p, { handoffConfirmed: true }),
  markLeadNoAvailability: (p) => mockContext.updateState(p, { kanbanStage: 'perdida' }),
  applyCarnavalTag: () => {},
  applyAnoNovoTag: () => {},
  isQuoteValidFor: () => null,
  extractGuestsFromText: (text) => {
    const res = {};
    if (/\bcasal\b/i.test(text)) { res.adults = 2; res.children = 0; }
    const m = text.match(/(\d+)\s*adultos?/i);
    if (m) res.adults = parseInt(m[1], 10);
    return res;
  },
  setKanbanStage: (p, stage) => mockContext.updateState(p, { kanbanStage: stage }),
  setConversationNotes: (p, notes) => {
    notesSaved.push({ p, notes });
    mockContext.updateState(p, { notes });
  },
  recordAiIncident: () => {},
  recordAiUsage: () => {},
};

const mockHandoff = {
  shouldSilence: (p) => handoffs.some((h) => h.phone === p),
  triggerHandoff: (phone, reason) => handoffs.push({ phone, reason }),
};

const mockHospedinn = {
  checkAvailability: async (checkIn, checkOut) => {
    if (checkIn === '2027-01-06' && checkOut === '2027-01-09') {
      return { available: true, availableRooms: ['Suite 07 - Foguete', 'Suite 06 - Siqueira'] };
    }
    return { available: true, availableRooms: ['Suite 04 - Conchas', 'Suite 02 - Dunas', 'Suite 01 - Peró'] };
  },
  getRoomTypes: async () => [],
};

const mockSettings = {
  getSettings: () => ({ humanDelayMs: 0 }),
};

const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === './utils/context') return mockContext;
  if (request === './utils/handoff') return mockHandoff;
  if (request === './adapters/hospedinn') return mockHospedinn;
  if (request === './utils/settings') return mockSettings;
  if (request === 'axios') return { post: async () => { throw new Error('LLM should not be called in deterministic tests'); } };
  return origLoad.apply(this, arguments);
};

const orch = require('../src/orchestrator');
Module._load = origLoad;

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n🔍 Testando correções dos 3 relatórios pendentes (#9 Ana Paula, #6 Giovanna, #8 Catiele)...\n');

  await test('#9 Ana Paula: extractDates reconhece "Dia 30 de janeiro pro dia 31" e variações com pro/pra/ao', () => {
    const r1 = orch.extractDates('Dia 30 de janeiro pro dia 31');
    assert.ok(r1, 'Deveria extrair datas de "Dia 30 de janeiro pro dia 31"');
    assert.strictEqual(r1.checkIn.slice(5), '01-30');
    assert.strictEqual(r1.checkOut.slice(5), '01-31');

    const r2 = orch.extractDates('de 30 de janeiro pra 01 de fevereiro');
    assert.ok(r2);
    assert.strictEqual(r2.checkIn.slice(5), '01-30');
    assert.strictEqual(r2.checkOut.slice(5), '02-01');
  });

  await test('#9 Ana Paula: "Dia 30 de janeiro pro dia 31" + "Quanto ficaria?" NÃO manda cotação fantasma de 06/01 e NÃO re-pergunta hóspedes', async () => {
    const phone = '5521981759227';
    memHist.set(phone, [
      { role: 'user', content: 'A princípio um casal' },
      { role: 'assistant', content: 'Infelizmente, para as datas de 06/01 a 09/01/2027, não temos suítes do porte adequado disponíveis.' },
    ]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2027-01-06',
      checkOut: '2027-01-09',
      adults: 2,
      children: 0,
      lastAvailability: {
        params: { checkIn: '2027-01-06', checkOut: '2027-01-09', guests: 2, room: null, ages: '' },
        result: { available: true, roomCount: 2, availableRooms: ['Suite 07 - Foguete', 'Suite 06 - Siqueira'] },
      },
    });

    const res1 = await orch.processMessage(phone, 'Dia 30 de janeiro pro dia 31', 'Ana Paula');
    const txt1 = res1.type === 'multi_reply' ? (res1.contents || []).join('\n') : (res1.content || '');
    assert.ok(res1.type === 'reply' || res1.type === 'multi_reply', `Tipo inesperado: ${res1.type}`);
    assert.ok(!/quantas pessoas/i.test(txt1), `Não deve re-perguntar quantas pessoas! Veio: ${txt1}`);
    assert.ok(!/06\/01\/2027|899,70/i.test(txt1), `Não deve enviar cotação antiga de 06/01! Veio: ${txt1}`);

    const res2 = await orch.processMessage(phone, 'Quanto ficaria?', 'Ana Paula');
    const txt2 = res2.type === 'multi_reply' ? (res2.contents || []).join('\n') : (res2.content || '');
    assert.ok(res2.type === 'reply' || res2.type === 'multi_reply');
    assert.ok(!/06\/01\/2027|899,70/i.test(txt2), `Jamais deve disparar cotação fantasma de 06/01! Veio: ${txt2}`);
    assert.ok(/30\/01\/2027|m[ií]nimo de \*?2 di[aá]rias/i.test(txt2), `Deve cotar 30/01/2027 ou avisar mínimo de 2 diárias! Veio: ${txt2}`);
  });

  await test('#9 Ana Paula (proteção extra): "Quanto ficaria?" com cache de disponibilidade só com suítes 6p para casal BLOQUEIA cotação fantasma', async () => {
    const phone = '5521981759999';
    memHist.set(phone, [{ role: 'user', content: 'Dia 6' }]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2027-01-06',
      checkOut: '2027-01-09',
      adults: 2,
      children: 0,
      lastAvailability: {
        params: { checkIn: '2027-01-06', checkOut: '2027-01-09', guests: 2, room: null, ages: '' },
        result: { available: true, roomCount: 2, availableRooms: ['Suite 07 - Foguete', 'Suite 06 - Siqueira'] },
      },
    });

    const res = await orch.processMessage(phone, 'Quanto ficaria?', 'Ana Paula');
    assert.strictEqual(res.type, 'reply');
    assert.ok(!/R\$\s*899,70|Conchas/i.test(res.content), `Não pode cotar Conchas indisponível! Veio: ${res.content}`);
    assert.ok(/lota[cç][aã]o m[aá]xima|porte adequado|datas pr[oó]ximas/i.test(res.content), `Deve informar indisponibilidade/alternativas, veio: ${res.content}`);
  });

  await test('#6 Giovanna: "sobre o ano novo de 2027 para 2028 qual seria o valor ?" informa calendário fechado e NÃO reenvia cotação de maio', async () => {
    const phone = '5521987792751';
    memHist.set(phone, [
      { role: 'user', content: 'Siqueira' },
      { role: 'assistant', content: '📅 Check-in: 27/05/2027 ... Total: R$ 2.339,70' },
    ]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2027-05-27',
      checkOut: '2027-05-30',
      adults: 6,
      children: 0,
      selectedRoom: 'Siqueira',
      quotePresented: true,
      lastQuote: { params: { checkIn: '2027-05-27', checkOut: '2027-05-30', adults: 6, room: 'Siqueira' }, result: { total: 2339.7, nights: 3 } },
    });

    // Não pode confundir com Réveillon 2026/2027 lotado
    assert.strictEqual(orch.detectSoldOutHolidayInMessage('sobre o ano novo de 2027 para 2028 qual seria o valor ?'), null);

    const res = await orch.processMessage(phone, 'Vou conversar com meu grupo , sobre o ano novo de 2027 para 2028 qual seria o valor ?', 'Giovanna');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/calend[aá]rio.*fechado/i.test(res.content), `Deve informar calendário fechado, veio: ${res.content}`);
    assert.ok(/2027.*2028/i.test(res.content), `Deve referenciar 2027/2028, veio: ${res.content}`);
    assert.ok(!/27\/05\/2027|2\.339,70/i.test(res.content), 'Não pode reenviar cotação antiga de maio');
    assert.ok(!/lota[cç][aã]o m[aá]xima/i.test(res.content), 'Não pode confundir com lotação de 2026/2027');
  });

  await test('#8 Catiele: Semana Santa (21/03 a 28/03/2027, incluindo 20/03 a 23/03) informa preferência para grupos > 15 pessoas e direciona para equipe', async () => {
    assert.strictEqual(orch.isSemanaSantaPeriod('2027-03-20', '2027-03-23'), true, '20/03 a 23/03 entra na Semana Santa (21..28/03)');
    assert.strictEqual(orch.isSemanaSantaPeriod('2027-03-21', '2027-03-28'), true);
    assert.strictEqual(orch.isSemanaSantaPeriod('2027-03-25', '2027-03-28'), true);
    assert.strictEqual(orch.isSemanaSantaPeriod('2027-03-18', '2027-03-21'), false, 'Check-out dia 21/03 não invade Semana Santa');
    assert.strictEqual(orch.isSemanaSantaPeriod('2027-03-29', '2027-03-31'), false, 'Após 28/03 está fora da Semana Santa');

    const phone = '553186076773';
    memHist.set(phone, [{ role: 'user', content: 'Olá! Quero verificar disponibilidade' }]);
    memState.set(phone, { ...defaultState(phone), adults: 2, children: 0 });

    const res = await orch.processMessage(phone, 'Queria de 20 a 23 de março de 2027 para 1 casal', 'Catiele Machado');
    assert.strictEqual(res.type, 'handoff', `Esperava handoff para Semana Santa, veio: ${JSON.stringify(res)}`);
    assert.strictEqual(res.reason, 'semana_santa_equipe');
    assert.ok(/semana santa/i.test(res.content) && /15 pessoas/i.test(res.content) && /equipe/i.test(res.content), `Resposta deve explicar preferência >15 pessoas e direcionar para equipe, veio: ${res.content}`);
    assert.ok(handoffs.some((h) => h.phone === phone && h.reason === 'semana_santa_equipe'), 'triggerHandoff deve ter sido acionado');
  });

  await test('#8 Catiele (texto explícito): "Tem vaga pra Semana Santa?" também direciona para equipe', async () => {
    const phone = '553186079999';
    memHist.set(phone, []);
    memState.set(phone, defaultState(phone));

    const res = await orch.processMessage(phone, 'Oi, tem vaga para a semana santa para um casal?', 'Cliente Teste');
    assert.strictEqual(res.type, 'handoff');
    assert.strictEqual(res.reason, 'semana_santa_equipe');
    assert.ok(/equipe/i.test(res.content));
  });

  await test('executeLlmTool também bloqueia Semana Santa e Calendário Fechado (2028) se LLM tentar chamar tool', async () => {
    const p1 = '5522999001111';
    const rClosed = await orch.executeLlmTool('calculate_quote', { checkIn: '2027-12-30', checkOut: '2028-01-02', adults: 2, room: 'Conchas' }, { phoneNumber: p1, toolState: {} });
    assert.strictEqual(rClosed.ok, false);
    assert.strictEqual(rClosed.closedCalendar, true);

    const p2 = '5522999002222';
    const rSS = await orch.executeLlmTool('check_availability', { checkIn: '2027-03-24', checkOut: '2027-03-27', adults: 2 }, { phoneNumber: p2, toolState: {} });
    assert.strictEqual(rSS.ok, false);
    assert.strictEqual(rSS.semanaSantaHandoff, true);
    assert.ok(handoffs.some((h) => h.phone === p2 && h.reason === 'semana_santa_equipe'));
  });

  console.log(`\n🎉 ${passed}/${passed} testes dos 3 relatórios pendentes passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes dos relatórios:', err);
  process.exit(1);
});
