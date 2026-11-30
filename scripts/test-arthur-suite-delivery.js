/**
 * Testes de regressão baseados na conversa real do Arthur Torres (+5522997822626):
 * 1. "pode ser 03 a 05" atualiza imediatamente checkIn/checkOut para 03/01..05/01 e já entrega as suítes recomendadas com links
 * 2. Quando só existem suítes grandes (Foguete/Siqueira 6p) para 2 adultos, NUNCA diz
 *    "Temos disponibilidade, mas preciso verificar uma suíte adequada para 2 grupo" nem pergunta "suíte específica"
 * 3. findAlternativeDates só recomenda datas alternativas que realmente tenham suíte compatível com o porte do grupo
 */
const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.HUMAN_DELAY_MS = '0';

const memHistory = new Map();
const memState = new Map();
let availHandler = async () => ({ available: true, availableRooms: ['Conchas', 'Dunas', 'Peró'] });

function resetMocks() {
  memHistory.clear();
  memState.clear();
  availHandler = async () => ({ available: true, availableRooms: ['Conchas', 'Dunas', 'Peró'] });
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

const origLoad = Module._load;
Module._load = function patchedLoad(request) {
  if (request === 'axios') {
    return { post: async () => { throw new Error('LLM should not be needed when dates+guests are complete'); } };
  }
  return origLoad.apply(this, arguments);
};

injectStub('src/adapters/hospedinn.js', {
  checkAvailability: async (ci, co, guests) => availHandler(ci, co, guests),
  getRoomTypes: async () => [],
});
injectStub('src/utils/handoff.js', {
  shouldSilence: () => false,
  triggerHandoff: () => {},
  clearHandoff: () => {},
});
injectStub('src/utils/settings.js', {
  getSettings: () => ({ humanDelayMs: 0, enableLlmTools: false }),
});
injectStub('src/utils/logger.js', { info: () => {}, warn: () => {}, error: () => {} });
injectStub('src/utils/context.js', {
  getHistory: (p) => (memHistory.get(p) || []).slice(),
  getFullHistory: (p) => (memHistory.get(p) || []).slice(),
  appendMessage: (p, role, content) => {
    if (!memHistory.has(p)) memHistory.set(p, []);
    memHistory.get(p).push({ role, content });
  },
  getState: (p) => memState.get(p) || {},
  updateState: (p, patch) => {
    memState.set(p, { ...(memState.get(p) || {}), ...patch });
  },
  persistResult: (p, kind, params, result) => {
    const cur = memState.get(p) || {};
    if (kind === 'availability') cur.lastAvailability = { params, result };
    if (kind === 'quote') cur.lastQuote = { params, result };
    memState.set(p, cur);
  },
  markQuotePresented: () => {},
  markHandoffConfirmed: () => {},
  markLeadNoAvailability: () => {},
  applyCarnavalTag: () => {},
  applyAnoNovoTag: () => {},
  isQuoteValidFor: () => null,
  appendMessageWithState: (p, role, content) => {
    if (!memHistory.has(p)) memHistory.set(p, []);
    memHistory.get(p).push({ role, content });
  },
  extractGuestsFromText: () => ({}),
  setKanbanStage: () => {},
  setConversationNotes: () => {},
  recordAiIncident: () => {},
  recordAiUsage: () => {},
});

const { processMessage, formatAvailabilityReply, findAlternativeDates } = require('../src/orchestrator');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    resetMocks();
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n🏡 Testando entrega direta de suítes e troca de datas (caso Arthur)...\n');

  await test('Caso Arthur: "pode ser 03 a 05" atualiza datas para 03/01..05/01 e entrega imediatamente Conchas, Dunas e Peró', async () => {
    const phone = '5522997822626';
    memState.set(phone, {
      language: 'pt',
      regionAsked: true,
      regionKnown: true,
      checkIn: '2027-01-05',
      checkOut: '2027-01-10',
      adults: 2,
      children: 0,
    });
    memHistory.set(phone, [
      { role: 'user', content: '5 a 10 de janeiro' },
      { role: 'assistant', content: 'Perfeito, anotei 05/01 a 10/01! Quantas pessoas vão se hospedar?' },
      { role: 'user', content: 'eu e minha esposa' },
      { role: 'assistant', content: 'Poxa, não temos suítes do porte adequado de 05 a 10 de janeiro. Encontrei de 03 a 05 de janeiro ou de 10 a 12 de janeiro.' },
    ]);

    availHandler = async (ci, co) => {
      if (ci === '2027-01-03' && co === '2027-01-05') {
        return { available: true, availableRooms: ['Conchas', 'Dunas', 'Peró', 'Foguete', 'Siqueira'], roomCount: 5 };
      }
      return { available: true, availableRooms: ['Foguete', 'Siqueira'], roomCount: 2 };
    };

    const res = await processMessage(phone, 'pode ser 03 a 05', 'Arthur Torres');
    const st = memState.get(phone);
    assert.strictEqual(st.checkIn, '2027-01-03', `Deve atualizar checkIn para 2027-01-03, veio: ${st.checkIn}`);
    assert.strictEqual(st.checkOut, '2027-01-05', `Deve atualizar checkOut para 2027-01-05, veio: ${st.checkOut}`);

    const text = res.type === 'multi_reply' ? res.contents.join('\n\n') : (res.content || '');
    assert.ok(/Conchas/i.test(text) && /Dunas/i.test(text) && /Per[oó]/i.test(text), `Deve listar as 3 suítes adequadas: ${text}`);
    assert.ok(/wa\.me\/p\//i.test(text), `Deve enviar links do catálogo: ${text}`);
    assert.ok(!/Foguete|Siqueira/i.test(text), `Não deve sugerir suítes de 6p para casal: ${text}`);
    assert.ok(!/su[ií]te espec[ií]fica|para 2 grupo/i.test(text), `Nunca pode perguntar suíte específica: ${text}`);
  });

  await test('formatAvailabilityReply: quando só há suítes grandes (6p) para 2 adultos, trata como indisponível para o porte e oferece alternativas', async () => {
    const reply = formatAvailabilityReply(
      { available: true, availableRooms: ['Foguete', 'Siqueira'], roomCount: 2 },
      '2027-01-05',
      '2027-01-10',
      2,
      null,
      [{ checkIn: '2027-01-12', checkOut: '2027-01-17' }],
      'pt'
    );
    assert.ok(!/ótima notícia|preciso verificar|su[ií]te espec[ií]fica|para 2 grupo/i.test(reply), `Texto quebrado não pode aparecer: ${reply}`);
    assert.ok(/não temos suítes do porte adequado/i.test(reply), `Deve explicar falta de porte adequado: ${reply}`);
    assert.ok(/12\/01\/2027 a 17\/01\/2027/.test(reply), `Deve mostrar data alternativa: ${reply}`);
  });

  await test('findAlternativeDates ignora datas que só têm suítes desproporcionais (6p/10p) para 2 adultos', async () => {
    availHandler = async (ci) => {
      // Simula apenas Foguete (6p) livre na primeira metade de março, e Conchas (2p) livre depois de 20/03
      if (ci < '2027-03-20') {
        return { available: true, availableRooms: ['Foguete', 'Siqueira'], roomCount: 2 };
      }
      return { available: true, availableRooms: ['Conchas', 'Dunas'], roomCount: 2 };
    };
    const alts = await findAlternativeDates('2027-03-15', '2027-03-18', 2);
    assert.ok(alts.length > 0, 'Deve encontrar alternativas válidas após 20/03');
    for (const a of alts) {
      assert.ok(a.checkIn >= '2027-03-20', `Alternativa ${a.checkIn} não podia ter sido sugerida (só tinha suíte 6p)`);
    }
  });

  console.log(`\n🎉 ${passed}/${passed} testes de entrega de suítes (caso Arthur) passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes:', err);
  process.exit(1);
});
