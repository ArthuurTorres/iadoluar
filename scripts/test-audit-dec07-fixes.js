/**
 * Testes de regressão da auditoria de 07/12/2026:
 * 1) #13 Grazie Vieira: "Minha filha de 17 anos e eu. 2 adultos" + Suíte Conchas (2p) ->
 *    NÃO conta 3 pessoas; cota corretamente para 2 adultos (R$ 1.199,60 / 4 noites).
 * 2) #14 Luiz Couto: após IA oferecer 1 data alternativa (08/01 a 13/01), "E qual valor?" ->
 *    assume a data alternativa 08/01..13/01 e gera cotação oficial sem repetir lotação máxima.
 * 3) #10 Rita Santos:
 *    - "[audio não transcrito]" responde educadamente pedindo para reenviar, sem erro_llm.
 *    - "estou conversando com uma pessoa ... para cinco pessoas" extrai 5 (NUNCA sobrescreve para 1!).
 * 4) Clenilce (06/12): data antiga vencida empurrada para 2027-12-04 no bloco de cotação ->
 *    informa calendário fechado em vez de deferir para especialista com outside_table.
 * 5) server.js stickerMessage passa string waMessageId para appendMessage (nunca objeto).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

process.env.HUMAN_DELAY_MS = '0';

// Carrega extractGuestsFromText real do context.js sem tocar em banco
let realExtractGuests;
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'context.js'), 'utf8');
  const start = src.indexOf('function extractGuestsFromText(');
  const end = src.indexOf('\nfunction hydrateStateFromHistory(');
  assert.ok(start > 0 && end > start, 'Falha ao localizar extractGuestsFromText');
  realExtractGuests = new Function(src.slice(start, end) + '\nreturn extractGuestsFromText;')();
}

const memHist = new Map();
const memState = new Map();
const handoffs = [];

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
  appendMessageWithState: (p, role, content) => mockContext.appendMessage(p, role, content),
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
  extractGuestsFromText: realExtractGuests,
  setKanbanStage: (p, stage) => mockContext.updateState(p, { kanbanStage: stage }),
  setConversationNotes: (p, notes) => mockContext.updateState(p, { notes }),
  recordAiIncident: () => {},
  recordAiUsage: () => {},
};

const mockHandoff = {
  shouldSilence: (p) => handoffs.some((h) => h.phone === p),
  triggerHandoff: (phone, reason) => handoffs.push({ phone, reason }),
};

const mockHospedinn = {
  checkAvailability: async (checkIn, checkOut) => {
    if (checkIn === '2027-01-12' && checkOut === '2027-01-17') {
      return { available: true, availableRooms: ['Suite 07 - Foguete', 'Suite 06 - Siqueira'] };
    }
    return { available: true, availableRooms: ['Suite 04 - Conchas', 'Suite 02 - Dunas', 'Suite 01 - Peró'] };
  },
  getRoomTypes: async () => [],
};

const mockSettings = { getSettings: () => ({ humanDelayMs: 0 }) };

const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === './utils/context') return mockContext;
  if (request === './utils/handoff') return mockHandoff;
  if (request === './adapters/hospedinn') return mockHospedinn;
  if (request === './utils/settings') return mockSettings;
  if (request === 'axios') return { post: async () => { throw new Error('LLM should not be called'); } };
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

  console.log('\n🛠️  Testando correções da auditoria de 07/12...\n');

  await test('#13 Grazie Vieira: "Minha filha de 17 anos e eu. 2 adultos" extrai adults=2, children=0, childrenAges=[] e cota Conchas normalmente', async () => {
    const parsed = realExtractGuests('Minha filha de 17 anos e eu. 2 adultos');
    assert.strictEqual(parsed.adults, 2);
    assert.strictEqual(parsed.children, 0);
    assert.deepStrictEqual(parsed.childrenAges, []);

    // Mesmo com estado legado contendo children:0 e childrenAges:[17], buildQuoteReply / processMessage cota Conchas (2p)!
    const phone = '553192426241';
    memHist.set(phone, [
      { role: 'user', content: 'Minha filha de 17 anos e eu. 2 adultos' },
      { role: 'assistant', content: 'Qual dessas opções combina mais com você?' },
    ]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2027-01-11',
      checkOut: '2027-01-15',
      adults: 2,
      children: 0,
      childrenAges: [17],
      lastAvailability: {
        params: { checkIn: '2027-01-11', checkOut: '2027-01-15', guests: 2, room: null, ages: '' },
        result: { available: true, roomCount: 3, availableRooms: ['Suite 04 - Conchas', 'Suite 02 - Dunas', 'Suite 01 - Peró'] },
      },
    });

    const res = await orch.processMessage(phone, 'Conchas', 'Grazie Vieira');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/Suíte: Conchas/i.test(res.content), `Deveria cotar Suíte Conchas, veio: ${res.content}`);
    assert.ok(/1\.199,60/.test(res.content), `Esperava R$ 1.199,60 (4 noites), veio: ${res.content}`);
    assert.ok(!/confirmar o valor com nosso especialista/i.test(res.content));
  });

  await test('#14 Luiz Couto: após 1 data alternativa (08/01 a 13/01), "E qual valor?" cota automaticamente 08/01..13/01', async () => {
    const phone = '5524992623622';
    memHist.set(phone, [
      { role: 'user', content: 'Seria 12 a 17 de janeiro 2027 diária pra um casal' },
      {
        role: 'assistant',
        content: 'Poxa, para esse período (12/01/2027 a 17/01/2027) não temos suítes do porte adequado disponíveis para o seu grupo 😔\n\nMas tenho boas notícias! Encontrei disponibilidade mantendo suas *5 diárias* nestas datas próximas:\n🗓️ 08/01/2027 a 13/01/2027\n\nAlguma dessas opções funciona para você? 😊',
      },
    ]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2027-01-12',
      checkOut: '2027-01-17',
      adults: 2,
      children: 0,
      lastAvailability: {
        params: { checkIn: '2027-01-12', checkOut: '2027-01-17', guests: 2, room: null, ages: '' },
        result: { available: false, roomCount: 0, availableRooms: ['Suite 07 - Foguete', 'Suite 06 - Siqueira'] },
      },
    });

    const res = await orch.processMessage(phone, 'E qual valor?', 'luizcouto');
    const txt = res.type === 'multi_reply' ? (res.contents || []).join('\n') : (res.content || '');
    assert.ok(/08\/01\/2027/.test(txt) && /13\/01\/2027/.test(txt), `Deveria cotar a alternativa 08/01 a 13/01, veio: ${txt}`);
    assert.ok(/1\.499,50/.test(txt), `Esperava total R$ 1.499,50 (5 noites), veio: ${txt}`);
    assert.ok(!/lota[cç][aã]o m[aá]xima/i.test(txt), 'Não deve repetir lotação máxima');
  });

  await test('#10 Rita Santos: "conversando com uma pessoa ... para cinco pessoas" extrai 5 (e nunca 1), e "[audio não transcrito]" pede reenvio sem erro_llm', async () => {
    const parsedAudio = realExtractGuests('Oi, é porque eu já estou conversando com uma pessoa de Cabo Frio para um apartamento ele é 150 metros da Feirinha. Então, seis dias para cinco pessoas.');
    assert.strictEqual(parsedAudio.adults, 5, `Esperava 5 pessoas, veio: ${JSON.stringify(parsedAudio)}`);

    const parsedOnlyChat = realExtractGuests('Estou conversando com uma pessoa sobre o passeio');
    assert.strictEqual(parsedOnlyChat.adults, undefined, `"conversando com uma pessoa" NÃO pode virar adults=1! Veio: ${JSON.stringify(parsedOnlyChat)}`);

    const phone = '553288521534';
    memHist.set(phone, []);
    memState.set(phone, defaultState(phone));
    const res = await orch.processMessage(phone, '[audio não transcrito]', 'Rita Santos');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/n[aã]o consegui ouvir|gravar novamente|texto/i.test(res.content), `Deve pedir para reenviar áudio/texto, veio: ${res.content}`);
  });

  await test('Clenilce (06/12): data vencida que vira 2027-12-04 no bloco de cotação informa calendário fechado', async () => {
    const phone = '5521964358268';
    memHist.set(phone, [{ role: 'user', content: 'Quero saber o valor' }]);
    memState.set(phone, {
      ...defaultState(phone),
      checkIn: '2026-12-04',
      checkOut: '2026-12-07',
      adults: 2,
      children: 0,
      selectedRoom: 'Peró',
    });

    const res = await orch.processMessage(phone, 'Qual o preço da diária?', 'Clenilce');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/calend[aá]rio.*fechado/i.test(res.content), `Esperava aviso de calendário fechado para dez/2027, veio: ${res.content}`);
    assert.ok(!/confirmar o valor com nosso especialista/i.test(res.content));
  });

  await test('server.js stickerMessage passa string waMessageId para appendMessage (evita crash SQLite)', () => {
    const srv = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
    assert.ok(!srv.includes('{ waMessageId: key.id || null }'), 'Não pode passar objeto para appendMessage no bloco de sticker');
    assert.ok(srv.includes("appendMessage(phoneNumber, 'user', stkContent, key && key.id ? key.id : null);"));
  });

  console.log(`\n🎉 ${passed}/${passed} testes da auditoria de 07/12 passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes da auditoria de 07/12:', err);
  process.exit(1);
});
