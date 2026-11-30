/**
 * Testes unitários e de fluxo para períodos lotados (Réveillon e Carnaval):
 * - Detecta menção por texto ou datas em Réveillon (28/12/2026 a 02/01/2027) e Carnaval (05/02/2027 a 10/02/2027)
 * - Informa lotação máxima e recomenda datas alternativas (fora de Réveillon/Carnaval)
 * - NÃO dispara handoff para equipe humana (mantém IA ativa para converter outra data)
 * - Não bloqueia quando o hóspede pede explicitamente outra data fora do feriado
 */
const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.HUMAN_DELAY_MS = '0';

// Estado em memória para mocks determinísticos e independentes de APIs/SQLite nativo
const memHistory = new Map();
const memState = new Map();
let handoffCalls = [];
let carnavalTagCalls = [];
let anoNovoTagCalls = [];
let noAvailCalls = [];
let kanbanStageCalls = [];
let availCalls = [];
let mockAvailabilityImpl = async () => ({ available: true, availableRooms: ['Conchas', 'Dunas'] });

function resetMocks() {
  memHistory.clear();
  memState.clear();
  handoffCalls = [];
  carnavalTagCalls = [];
  anoNovoTagCalls = [];
  noAvailCalls = [];
  kanbanStageCalls = [];
  availCalls = [];
  mockAvailabilityImpl = async () => ({ available: true, availableRooms: ['Conchas', 'Dunas'] });
}

function injectStub(relPathFromRoot, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPathFromRoot));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

// Evita exigir axios/better-sqlite3 compilados em ambientes offline de teste
const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'axios') {
    return { post: async () => { throw new Error('LLM should not be called in deterministic holiday tests'); } };
  }
  return origLoad.apply(this, arguments);
};

injectStub('src/adapters/hospedinn.js', {
  checkAvailability: async (ci, co, guests) => {
    availCalls.push({ ci, co, guests });
    return mockAvailabilityImpl(ci, co, guests);
  },
  getRoomTypes: async () => [],
});

injectStub('src/utils/handoff.js', {
  shouldSilence: () => false,
  triggerHandoff: (phone, reason) => { handoffCalls.push({ phone, reason }); },
  clearHandoff: () => {},
});

injectStub('src/utils/settings.js', {
  getSettings: () => ({ humanDelayMs: 0, enableLlmTools: false }),
});

injectStub('src/utils/logger.js', {
  info: () => {},
  warn: () => {},
  error: () => {},
});

injectStub('src/utils/context.js', {
  getHistory: (p) => (memHistory.get(p) || []).slice(),
  getFullHistory: (p) => (memHistory.get(p) || []).slice(),
  appendMessage: (p, role, content) => {
    if (!memHistory.has(p)) memHistory.set(p, []);
    memHistory.get(p).push({ role, content });
  },
  getState: (p) => memState.get(p) || {},
  updateState: (p, patch) => {
    const cur = memState.get(p) || {};
    memState.set(p, { ...cur, ...patch });
  },
  persistResult: (p, kind, params, result) => {
    const cur = memState.get(p) || {};
    if (kind === 'availability') cur.lastAvailability = { params, result };
    if (kind === 'quote') cur.lastQuote = { params, result };
    memState.set(p, cur);
  },
  markQuotePresented: () => {},
  markHandoffConfirmed: () => {},
  markLeadNoAvailability: (p) => {
    noAvailCalls.push(p);
    const cur = memState.get(p) || {};
    memState.set(p, { ...cur, kanbanStage: 'perdida' });
  },
  applyCarnavalTag: (p) => { carnavalTagCalls.push(p); },
  applyAnoNovoTag: (p) => { anoNovoTagCalls.push(p); },
  isQuoteValidFor: () => false,
  appendMessageWithState: (p, role, content) => {
    if (!memHistory.has(p)) memHistory.set(p, []);
    memHistory.get(p).push({ role, content });
  },
  extractGuestsFromText: (txt) => {
    const m = String(txt || '').match(/(\d+)\s*adultos?/i);
    return m ? { adults: parseInt(m[1], 10), children: 0 } : {};
  },
  setKanbanStage: (p, stage) => {
    kanbanStageCalls.push({ phone: p, stage });
    const cur = memState.get(p) || {};
    memState.set(p, { ...cur, kanbanStage: stage });
  },
  setConversationNotes: (p, notes) => {
    const cur = memState.get(p) || {};
    memState.set(p, { ...cur, notes });
  },
  recordAiIncident: () => {},
  recordAiUsage: () => {},
});

const {
  processMessage,
  findAlternativeDates,
  executeLlmTool,
  getSoldOutHolidayByDates,
  detectSoldOutHolidayInMessage,
} = require('../src/orchestrator');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    resetMocks();
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n🧪 Testando lotação de Réveillon e Carnaval + recomendação de datas...\n');

  await test('getSoldOutHolidayByDates detecta exatamente Réveillon (30/12/2026 a 02/01/2027) e Carnaval (05/02/2027 a 10/02/2027)', async () => {
    assert.strictEqual(getSoldOutHolidayByDates('2026-12-30', '2027-01-02')?.id, 'reveillon');
    assert.strictEqual(getSoldOutHolidayByDates('2026-12-29', '2027-01-01')?.id, 'reveillon');
    assert.strictEqual(getSoldOutHolidayByDates('2026-12-30', '2027-01-03')?.id, 'reveillon');
    assert.strictEqual(getSoldOutHolidayByDates('2026-12-26', '2026-12-29'), null, '26/12 a 29/12 é Dezembro normal (não é Réveillon)');
    assert.strictEqual(getSoldOutHolidayByDates('2026-12-27', '2026-12-30'), null, 'Checkout em 30/12 não é Réveillon');
    assert.strictEqual(getSoldOutHolidayByDates('2027-01-03', '2027-01-06'), null, 'Janeiro a partir de 03/01 está livre');

    assert.strictEqual(getSoldOutHolidayByDates('2027-02-05', '2027-02-10')?.id, 'carnaval');
    assert.strictEqual(getSoldOutHolidayByDates('2027-02-06', '2027-02-09')?.id, 'carnaval');
    assert.strictEqual(getSoldOutHolidayByDates('2027-02-01', '2027-02-05'), null, 'Checkout em 05/02 não é Carnaval');
    assert.strictEqual(getSoldOutHolidayByDates('2027-02-11', '2027-02-14'), null, 'A partir de 11/02 está livre');
  });

  await test('detectSoldOutHolidayInMessage detecta variações de escrita e respeita exclusões/outras datas', async () => {
    assert.strictEqual(detectSoldOutHolidayInMessage('Tem vaga para o Réveillon?')?.id, 'reveillon');
    assert.strictEqual(detectSoldOutHolidayInMessage('Tem vaga no revelion?')?.id, 'reveillon');
    assert.strictEqual(detectSoldOutHolidayInMessage('Quero passar o reveilion aí')?.id, 'reveillon');
    assert.strictEqual(detectSoldOutHolidayInMessage('Vocês têm quarto para o ano novo?')?.id, 'reveillon');
    assert.strictEqual(detectSoldOutHolidayInMessage('Quero ir na virada de ano')?.id, 'reveillon');
    assert.strictEqual(detectSoldOutHolidayInMessage('Tem vaga no carnaval?')?.id, 'carnaval');

    // Exclusões explícitas não devem disparar bloqueio
    assert.strictEqual(detectSoldOutHolidayInMessage('Quero ir depois do carnaval'), null);
    assert.strictEqual(detectSoldOutHolidayInMessage('Quero fora do réveillon'), null);

    // Quando o hóspede informa datas explícitas fora do feriado, não bloqueia mesmo citando a palavra
    assert.strictEqual(
      detectSoldOutHolidayInMessage('Já que não tem no réveillon, vê de 05/01 a 08/01', { checkIn: '2027-01-05', checkOut: '2027-01-08' }),
      null
    );
  });

  await test('findAlternativeDates nunca sugere datas que caiam no Réveillon ou no Carnaval', async () => {
    const altsRev = await findAlternativeDates('2026-12-29', '2027-01-01', 2);
    assert.ok(altsRev.length > 0, 'Deve retornar alternativas para Réveillon');
    for (const a of altsRev) {
      assert.strictEqual(getSoldOutHolidayByDates(a.checkIn, a.checkOut), null, `Alternativa ${a.checkIn}..${a.checkOut} não pode cair no feriado`);
    }

    const altsCarn = await findAlternativeDates('2027-02-05', '2027-02-10', 2);
    assert.ok(altsCarn.length > 0, 'Deve retornar alternativas para Carnaval');
    for (const a of altsCarn) {
      assert.strictEqual(getSoldOutHolidayByDates(a.checkIn, a.checkOut), null, `Alternativa ${a.checkIn}..${a.checkOut} não pode cair no feriado`);
    }
  });

  await test('processMessage: pergunta sobre Réveillon informa lotação máxima, aplica tag Ano Novo, move para Sem Vaga e NÃO dispara handoff', async () => {
    const phone = '5522999900001';
    const res = await processMessage(phone, 'Olá, tem vaga para o Revelion?', 'Arthur');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/Casarão do Luar/i.test(res.content), 'Deve incluir boas-vindas no 1º turno');
    assert.ok(/lotação máxima|sem vagas/i.test(res.content), `Deve informar lotação máxima: ${res.content}`);
    assert.ok(/🗓️/.test(res.content), `Deve recomendar datas alternativas: ${res.content}`);
    assert.strictEqual(handoffCalls.length, 0, 'NÃO deve acionar handoff humano');
    assert.strictEqual(anoNovoTagCalls.length, 1, 'Deve aplicar tag Ano Novo');
    assert.strictEqual(carnavalTagCalls.length, 0, 'Não deve aplicar tag Carnaval no Réveillon');
    assert.strictEqual(noAvailCalls.length, 1, 'Deve mover para coluna Perdida / Sem Vaga + tag Sem Vaga');
    assert.strictEqual(memState.get(phone)?.kanbanStage, 'perdida');
    assert.strictEqual(memState.get(phone)?.lastAvailability?.result?.available, false);
    assert.strictEqual(memState.get(phone)?.lastAvailability?.result?.soldOutHoliday, 'reveillon');
  });

  await test('processMessage: pergunta sobre Carnaval informa lotação máxima, aplica tag Carnaval, move para Sem Vaga e NÃO dispara handoff', async () => {
    const phone = '5522999900002';
    const res = await processMessage(phone, 'Vocês têm vaga para o Carnaval?', 'Maria');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/Carnaval/i.test(res.content));
    assert.ok(/lotação máxima|sem vagas/i.test(res.content));
    assert.ok(/🗓️/.test(res.content), 'Deve recomendar datas alternativas');
    assert.strictEqual(handoffCalls.length, 0, 'NÃO deve acionar handoff humano no Carnaval');
    assert.strictEqual(carnavalTagCalls.length, 1, 'Deve aplicar tag Carnaval');
    assert.strictEqual(anoNovoTagCalls.length, 0, 'Não deve aplicar tag Ano Novo no Carnaval');
    assert.strictEqual(noAvailCalls.length, 1, 'Deve mover para coluna Perdida / Sem Vaga + tag Sem Vaga');
    assert.strictEqual(memState.get(phone)?.kanbanStage, 'perdida');
  });

  await test('processMessage: se o hóspede escolher nova data fora do feriado após Sem Vaga, retorna ao funil ativo', async () => {
    const phone = '5522999900008';
    await processMessage(phone, 'Olá, tem vaga para o Réveillon?', 'Lucas');
    assert.strictEqual(memState.get(phone)?.kanbanStage, 'perdida');
    // Hóspede agora informa outra data fora do Réveillon
    const st = memState.get(phone);
    st.regionAsked = true;
    st.adults = 2;
    st.children = 0;
    const res2 = await processMessage(phone, 'Então pode ver de 10/01/2027 a 13/01/2027 para 2 adultos?', 'Lucas');
    assert.ok(res2.type === 'reply' || res2.type === 'multi_reply', `Esperava reply/multi_reply, veio ${res2.type}`);
    assert.ok(kanbanStageCalls.some(c => c.phone === phone && c.stage === null), 'Deve retornar card ao funil automático (null)');
    assert.strictEqual(memState.get(phone)?.kanbanStage, null);
  });

  await test('processMessage: datas explícitas no Réveillon (29/12 a 02/01) informam lotação e recomendam datas sem handoff', async () => {
    const phone = '5522999900003';
    const res = await processMessage(phone, 'Tem vaga de 29/12/2026 a 02/01/2027 para 2 adultos?', 'João');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/lotação máxima/i.test(res.content));
    assert.ok(/29\/12\/2026 a 02\/01\/2027/.test(res.content));
    assert.ok(/🗓️/.test(res.content));
    assert.strictEqual(handoffCalls.length, 0);
  });

  await test('processMessage: faixa curta com Réveillon ("final do ano para o reveilion de 29 a 01") persiste datas e informa lotação', async () => {
    const phone = '5522999900004';
    const res = await processMessage(phone, 'quero final do ano para o reveilion de 29 a 01', 'Teste');
    assert.strictEqual(res.type, 'reply');
    const st = memState.get(phone);
    assert.ok(st.checkIn && st.checkIn.endsWith('-12-29'), `Esperava checkIn -12-29, veio ${st.checkIn}`);
    assert.ok(st.checkOut && st.checkOut.endsWith('-01-01'), `Esperava checkOut -01-01, veio ${st.checkOut}`);
    assert.ok(/lotação máxima/i.test(res.content));
    assert.strictEqual(handoffCalls.length, 0);
  });

  await test('processMessage: espanhol para Año Nuevo responde em espanhol sem handoff', async () => {
    const phone = '5491199990005';
    const res = await processMessage(phone, 'Hola, ¿tienen disponibilidad para Año Nuevo?', 'Camila');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/ocupación completa/i.test(res.content), `Deve responder em espanhol: ${res.content}`);
    assert.ok(/🗓️/.test(res.content));
    assert.strictEqual(handoffCalls.length, 0);
  });

  await test('processMessage: quando não há alternativas na HospedInn, recomenda períodos próximos por texto', async () => {
    mockAvailabilityImpl = async () => ({ available: false, availableRooms: [] });
    const phone = '5522999900006';
    const res = await processMessage(phone, 'Tem vaga para o Carnaval?', 'Ana');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/lotação máxima/i.test(res.content));
    assert.ok(/outra data/i.test(res.content), `Deve recomendar outra data: ${res.content}`);
    assert.ok(/11\/02/i.test(res.content), `Deve sugerir período pós-Carnaval: ${res.content}`);
    assert.strictEqual(handoffCalls.length, 0);
  });

  await test('executeLlmTool: check_availability, calculate_quote e check_half_day respeitam Réveillon e Carnaval sem handoff', async () => {
    const phone = '5522999900007';
    const toolState = {};

    const avRev = await executeLlmTool('check_availability', { checkIn: '2026-12-29', checkOut: '2027-01-02', adults: 2, children: 0 }, { phoneNumber: phone, toolState });
    assert.strictEqual(avRev.ok, true);
    assert.strictEqual(avRev.available, false);
    assert.strictEqual(avRev.soldOutHoliday, 'reveillon');
    assert.ok(Array.isArray(avRev.alternatives) && avRev.alternatives.length > 0);
    assert.strictEqual(handoffCalls.length, 0);

    const qCarn = await executeLlmTool('calculate_quote', { checkIn: '2027-02-05', checkOut: '2027-02-10', adults: 2, children: 0 }, { phoneNumber: phone, toolState });
    assert.strictEqual(qCarn.ok, false);
    assert.strictEqual(qCarn.available, false);
    assert.strictEqual(qCarn.soldOutHoliday, 'carnaval');
    assert.strictEqual(handoffCalls.length, 0);

    // Late check-out de estadia 02/02 a 05/02 travaria noite 05/02->06/02 (Carnaval) => indisponível sem handoff
    memState.set(phone, { checkIn: '2027-02-02', checkOut: '2027-02-05', adults: 2, children: 0, selectedRoom: 'Conchas' });
    const hdCarn = await executeLlmTool('check_half_day', { type: 'late_checkout', checkIn: '2027-02-02', checkOut: '2027-02-05', room: 'Conchas' }, { phoneNumber: phone, toolState });
    assert.strictEqual(hdCarn.available, false);
    assert.strictEqual(handoffCalls.length, 0);
  });

  console.log(`\n🎉 ${passed}/${passed} testes de Réveillon e Carnaval passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes:', err);
  process.exit(1);
});
