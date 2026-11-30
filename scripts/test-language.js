/**
 * Testes de detecção de idioma e travas contra falso positivo em espanhol:
 * - Caso real Ana Lígia (+5524993012918): "10 anos e 3" nunca pode disparar espanhol
 * - Falsos positivos antigos em PT ("anos", "queria", "viajamos", "fecha", "Nina", "Chico")
 * - Trava por DDI brasileiro (+55) vs números estrangeiros (+54, +598, +56, +34)
 * - Trava de conversa já iniciada em português no orchestrator (nunca interrompe com pergunta de idioma)
 */
const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.HUMAN_DELAY_MS = '0';

const {
  isBrazilianPhone,
  detectSpanish,
  parseLanguageChoice,
  detectExplicitLanguageSwitch,
} = require('../src/utils/language');

// Setup mínimo de mocks para testar o fluxo no orchestrator sem depender de APIs/SQLite nativo
const memHistory = new Map();
const memState = new Map();

function resetMocks() {
  memHistory.clear();
  memState.clear();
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
    return { post: async () => { throw new Error('Unexpected LLM call'); } };
  }
  return origLoad.apply(this, arguments);
};

injectStub('src/adapters/hospedinn.js', {
  checkAvailability: async () => ({ available: true, availableRooms: ['Conchas', 'Dunas'] }),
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
  isQuoteValidFor: () => false,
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

const { processMessage } = require('../src/orchestrator');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    resetMocks();
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n🌐 Testando detecção de idioma e travas anti-falso-positivo...\n');

  await test('isBrazilianPhone distingue corretamente +55 de DDIs estrangeiros', async () => {
    assert.strictEqual(isBrazilianPhone('+55 (24) 99301-2918'), true);
    assert.strictEqual(isBrazilianPhone('5524993012918'), true);
    assert.strictEqual(isBrazilianPhone('5522992659153@s.whatsapp.net'), true);
    assert.strictEqual(isBrazilianPhone('552134567890'), true);

    assert.strictEqual(isBrazilianPhone('5491199990005'), false); // Argentina
    assert.strictEqual(isBrazilianPhone('59899123456'), false);   // Uruguai
    assert.strictEqual(isBrazilianPhone('56912345678'), false);   // Chile
    assert.strictEqual(isBrazilianPhone('34612345678'), false);   // Espanha
  });

  await test('Caso real Ana Lígia (+5524993012918): "10 anos e 3" e frases em PT NUNCA ativam espanhol', async () => {
    const brPhone = '5524993012918';
    const ptSamples = [
      '10 anos e 3',
      '5 anos e 8 anos',
      'queria saber o valor',
      'queriamos ficar 3 dias',
      'nós viajamos dia 10',
      'fecha a reserva pra mim',
      'quando fecha?',
      'meu filho Chico tem 6 anos',
      'Nina tem 3 anos',
      'somos 2 adultos e 2 crianças de 10 anos e 3',
    ];
    for (const s of ptSamples) {
      assert.strictEqual(detectSpanish(s), false, `Sem telefone: "${s}" não deveria detectar espanhol`);
      assert.strictEqual(detectSpanish(s, { phoneNumber: brPhone }), false, `Com +55: "${s}" não deveria detectar espanhol`);
    }
  });

  await test('Trava por DDI +55: 1 palavra isolada ("hola") em número brasileiro não aciona espanhol, mas frase forte sim', async () => {
    const brPhone = '5524993012918';
    assert.strictEqual(detectSpanish('hola', { phoneNumber: brPhone }), false);
    assert.strictEqual(detectSpanish('noches', { phoneNumber: brPhone }), false);
    // Frase forte e inequívoca em espanhol (turista usando chip brasileiro) ainda é detectada
    assert.strictEqual(
      detectSpanish('¡Hola! Quisiera saber disponibilidad para dos habitaciones en enero', { phoneNumber: brPhone }),
      true
    );
    // E pedido explícito sempre funciona
    assert.strictEqual(detectExplicitLanguageSwitch('prefiero hablar en español'), 'es');
    assert.strictEqual(detectExplicitLanguageSwitch('pode falar em português'), 'pt');
    assert.strictEqual(parseLanguageChoice('Português'), 'pt');
  });

  await test('Número estrangeiro (+54 Argentina) falando espanhol é detectado normalmente', async () => {
    const arPhone = '5491199990005';
    assert.strictEqual(detectSpanish('Hola, tienen disponibilidad para enero?', { phoneNumber: arPhone }), true);
    assert.strictEqual(detectSpanish('Necesito una habitación para 2 personas y 2 niños de 10 años y 3 años', { phoneNumber: arPhone }), true);
  });

  await test('Fluxo real Ana Lígia (+5524993012918): conversa já em PT recebendo "10 anos e 3" NÃO pergunta idioma e segue em português', async () => {
    const phone = '5524993012918';
    memState.set(phone, {
      regionAsked: true,
      checkIn: '2026-11-13',
      checkOut: '2026-11-15',
      adults: 2,
      children: 2,
    });
    memHistory.set(phone, [
      { role: 'user', content: 'Olá, tem vaga de 13 a 15 de novembro para 2 adultos e 2 crianças?' },
      { role: 'assistant', content: 'Qual a idade de cada criança? Temos condições especiais dependendo da faixa etária.' },
    ]);

    const res = await processMessage(phone, '10 anos e 3', 'Ana Lígia Henriques');
    const fullText = res.type === 'multi_reply' ? res.contents.join('\n') : (res.content || '');
    assert.ok(!/¡Hola!|¿preferís seguir|español/i.test(fullText), `Não deveria responder em espanhol: ${fullText}`);
    assert.strictEqual(memState.get(phone)?.language, 'pt', 'Deve fixar idioma como pt');
  });

  await test('Número estrangeiro (+54) no 1º turno em espanhol faz pergunta bilíngue normalmente', async () => {
    const phone = '5491199990005';
    const res = await processMessage(phone, 'Hola! Quisiera saber si tienen disponibilidad para marzo', 'Diego');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/¿preferís seguir la atención en \*español\*/i.test(res.content), `Esperava pergunta bilíngue: ${res.content}`);
    assert.strictEqual(memState.get(phone)?.languageAsked, true);
  });

  console.log(`\n🎉 ${passed}/${passed} testes de idioma passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes de idioma:', err);
  process.exit(1);
});
