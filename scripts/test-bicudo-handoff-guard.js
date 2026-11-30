/**
 * Testes de regressão baseados no incidente do Bicudo (+5521985066708):
 * 1. computeJourneyStage retorna etapa explícita 'sem_vaga' quando lastAvailability.result.available === false
 * 2. handoff_to_human bloqueia fechamento de reserva em período sem vaga (mas mantém dúvidas/pedido humano)
 * 3. Placeholder [opção escolhida] / [suíte escolhida] é bloqueado e nunca dispara cotação em data lotada
 * 4. Resumo de encaminhamento de reserva (mesmo sem placeholder) é bloqueado quando não há disponibilidade/cotação
 */
const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.HUMAN_DELAY_MS = '0';
process.env.LLM_API_KEY = 'sk-test-mock';
process.env.ENABLE_LLM_TOOLS = 'false';

const { computeJourneyStage } = require('../src/orchestrator/journey');

const memHistory = new Map();
const memState = new Map();
let handoffCalls = [];
let mockLlmReply = '';

function resetMocks() {
  memHistory.clear();
  memState.clear();
  handoffCalls = [];
  mockLlmReply = '';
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
    return {
      post: async () => ({
        data: {
          choices: [{ message: { content: mockLlmReply } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        },
      }),
    };
  }
  return origLoad.apply(this, arguments);
};

injectStub('src/adapters/hospedinn.js', {
  checkAvailability: async () => ({ available: false, availableRooms: [] }),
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
injectStub('src/utils/logger.js', { info: () => {}, warn: () => {}, error: () => {} });
injectStub('src/utils/llmConfig.js', {
  getLlmConfig: () => ({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', temperature: 0.2, maxTokens: 400 }),
  getApiStyle: () => 'openai',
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

const { processMessage, executeLlmTool } = require('../src/orchestrator');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    resetMocks();
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n🛡️ Testando travas do incidente Bicudo (sem vaga + placeholders + resumo falso)...\n');

  await test('computeJourneyStage retorna etapa "sem_vaga" quando lastAvailability.result.available === false', async () => {
    const stage = computeJourneyStage({
      regionAsked: true,
      checkIn: '2027-03-15',
      checkOut: '2027-03-18',
      adults: 2,
      children: 0,
      lastAvailability: { params: { checkIn: '2027-03-15', checkOut: '2027-03-18' }, result: { available: false, roomCount: 0 } },
    }, [{ role: 'assistant', content: 'Estamos com lotação máxima nesse período.' }]);

    assert.strictEqual(stage.stage, 'sem_vaga');
    assert.ok(/PROIBIDO montar resumo de reserva/i.test(stage.directive));
  });

  await test('handoff_to_human bloqueia fechamento de reserva em período sem vaga, mas permite dúvidas não mapeadas', async () => {
    const phone = '5521985066708';
    memState.set(phone, {
      checkIn: '2027-03-15',
      checkOut: '2027-03-18',
      adults: 2,
      children: 0,
      lastAvailability: { params: { checkIn: '2027-03-15', checkOut: '2027-03-18' }, result: { available: false, roomCount: 0 } },
    });

    const toolState = {};
    const blocked = await executeLlmTool('handoff_to_human', { reason: 'confirmar_reserva' }, { phoneNumber: phone, pushName: 'Bicudo', toolState });
    assert.strictEqual(blocked.ok, false);
    assert.strictEqual(blocked.handedOff, false);
    assert.strictEqual(handoffCalls.length, 0, 'Não deve acionar triggerHandoff para reserva sem vaga');

    // Dúvida genuína não mapeada ainda deve ser permitida
    const allowedDoubt = await executeLlmTool('handoff_to_human', { reason: 'duvida: horario da piscina' }, { phoneNumber: phone, pushName: 'Bicudo', toolState });
    assert.strictEqual(allowedDoubt.ok, true);
    assert.strictEqual(allowedDoubt.handedOff, true);
    assert.ok(handoffCalls.length >= 1, 'Dúvida legítima deve acionar triggerHandoff');
  });

  await test('Caso Bicudo (com placeholder [opção escolhida]): bloqueia resumo e placeholder em data lotada sem cotar nem fazer handoff', async () => {
    const phone = '5521985066708';
    memState.set(phone, {
      language: 'pt',
      regionAsked: true,
      checkIn: '2027-03-15',
      checkOut: '2027-03-18',
      adults: 2,
      children: 0,
      lastAvailability: { params: { checkIn: '2027-03-15', checkOut: '2027-03-18' }, result: { available: false, roomCount: 0 } },
    });
    memHistory.set(phone, [
      { role: 'user', content: 'Tem vaga de 15/03 a 18/03 para 2 adultos?' },
      { role: 'assistant', content: 'Poxa, nesse período estamos com lotação máxima 😔 Qual outra data você gostaria?' },
    ]);

    mockLlmReply = [
      'Posso encaminhar seus dados para nosso especialista dar continuidade ao atendimento. Vou seguir com as informações que já coletamos.',
      '',
      'Por favor, confirme se está tudo certo:',
      '',
      '👤 Nome: Bicudo',
      '📱 Telefone: 5521985066708',
      '👥 Pessoas: 2 adultos',
      '📅 Check-in: 15 de março',
      '📅 Check-out: 18 de março',
      '🏡 Suíte: [opção escolhida]',
      '',
      'Em breve, nosso especialista dará continuidade ao atendimento para confirmar sua reserva.',
    ].join('\n');

    const res = await processMessage(phone, 'Será que não abre uma desistência nessa data?', 'Bicudo');
    assert.strictEqual(res.type, 'reply');
    assert.ok(!/\[opção escolhida\]/i.test(res.content), `Não pode vazar placeholder: ${res.content}`);
    assert.ok(!/encaminhar seus dados|confirmar sua reserva/i.test(res.content), `Não pode enviar resumo de encaminhamento: ${res.content}`);
    assert.ok(/lotação máxima|sem vagas/i.test(res.content), `Deve reforçar que está lotado e pedir outra data: ${res.content}`);
    assert.strictEqual(handoffCalls.length, 0, 'Não pode disparar handoff em data lotada');
  });

  await test('Resumo de encaminhamento de reserva SEM placeholder também é bloqueado quando não há vaga', async () => {
    const phone = '5521985066709';
    memState.set(phone, {
      language: 'pt',
      regionAsked: true,
      checkIn: '2027-03-15',
      checkOut: '2027-03-18',
      adults: 2,
      children: 0,
      lastAvailability: { params: { checkIn: '2027-03-15', checkOut: '2027-03-18' }, result: { available: false, roomCount: 0 } },
    });
    memHistory.set(phone, [
      { role: 'user', content: 'Tem vaga de 15/03 a 18/03?' },
      { role: 'assistant', content: 'Poxa, estamos com lotação máxima nesse período 😔' },
    ]);

    mockLlmReply = [
      'Posso encaminhar seus dados para nosso especialista dar continuidade ao atendimento.',
      '👤 Nome: Bicudo',
      '📅 Check-in: 15/03/2027',
      '📅 Check-out: 18/03/2027',
      '🏡 Suíte: Conchas',
      'Em breve, nosso especialista dará continuidade ao atendimento para confirmar sua reserva.',
    ].join('\n');

    const res = await processMessage(phone, 'Quero deixar reservado mesmo assim', 'Bicudo');
    assert.strictEqual(res.type, 'reply');
    assert.ok(!/encaminhar seus dados|confirmar sua reserva|👤 Nome/i.test(res.content), `Não pode encaminhar reserva sem vaga: ${res.content}`);
    assert.ok(/lotação máxima|sem vagas/i.test(res.content));
    assert.strictEqual(handoffCalls.length, 0, 'Não pode disparar handoff');
  });

  console.log(`\n🎉 ${passed}/${passed} testes de blindagem pós-sem-vaga passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes:', err);
  process.exit(1);
});
