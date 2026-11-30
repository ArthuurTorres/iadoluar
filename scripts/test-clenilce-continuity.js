/**
 * Testes de regressão baseados na conversa real da Clenilce (+5521964358268):
 * 1. Mensagem de anúncio Meta Ads ("Olá! Posso ter mais informações sobre isso?") já informa Cabo Frio / Região dos Lagos
 * 2. Perguntas diretas de localização ("Onde fica essa Pousada?", "Onde fica", "É região dos lagos") respondem com endereço + pin
 * 3. Cliques repetidos no botão do anúncio NUNCA causam loop_detectado nem silenciam a IA
 * 4. Loop da LLM em coleta inicial avança para o próximo dado faltante sem desligar a IA
 */
const assert = require('assert');
const Module = require('module');
const path = require('path');

process.env.HUMAN_DELAY_MS = '0';
process.env.LLM_API_KEY = 'sk-test-mock';
process.env.ENABLE_LLM_TOOLS = 'false';

const memHistory = new Map();
const memState = new Map();
let handoffCalls = [];
let incidentCalls = [];
let mockLlmReply = '';

function resetMocks() {
  memHistory.clear();
  memState.clear();
  handoffCalls = [];
  incidentCalls = [];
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
  checkAvailability: async () => ({ available: true, availableRooms: ['Conchas', 'Dunas'] }),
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
  setKanbanStage: (p, stage) => {
    memState.set(p, { ...(memState.get(p) || {}), kanbanStage: stage });
  },
  setConversationNotes: () => {},
  recordAiIncident: (inc) => { incidentCalls.push(inc); },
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

  console.log('\n📍 Testando continuidade e localização (caso Clenilce)...\n');

  await test('Fluxo completo Clenilce: anúncio Meta Ads + "Onde fica essa Pousada?" + cliques repetidos + "É região dos lagos" mantém IA viva', async () => {
    const phone = '5521964358268';

    // Turno 1: clique 1 no anúncio Meta Ads -> Opção 2 em 2 bolhas naturais
    const r1 = await processMessage(phone, 'Olá! Posso ter mais informações sobre isso?', 'Clenilce');
    assert.strictEqual(r1.type, 'multi_reply', `1º clique deve sair em 2 bolhas curtas: ${JSON.stringify(r1)}`);
    assert.strictEqual(r1.contents.length, 2);
    assert.ok(/Casarão do Luar.*Cabo Frio/i.test(r1.contents[0]), `Bolha 1 deve saudar e situar Cabo Frio: ${r1.contents[0]}`);
    assert.ok(/você já conhece Cabo Frio ou seria sua primeira vez por aqui/i.test(r1.contents[1]), `Bolha 2 deve usar a pergunta natural: ${r1.contents[1]}`);

    // Turno 2: pergunta direta "Onde fica essa Pousada?" -> 2 bolhas espaçadas (pousada + pergunta)
    const r2 = await processMessage(phone, 'Onde fica essa Pousada?', 'Clenilce');
    assert.strictEqual(r2.type, 'multi_reply', `Localização deve sair em 2 bolhas espaçadas: ${JSON.stringify(r2)}`);
    assert.strictEqual(r2.contents.length, 2);
    assert.ok(/Cabo Frio/i.test(r2.contents[0]) && /Praça Bandeira, 10/i.test(r2.contents[0]), `Bolha 1 deve responder endereço exato: ${r2.contents[0]}`);
    assert.ok(/quais datas/i.test(r2.contents[1]), `Bolha 2 deve perguntar datas separadamente: ${r2.contents[1]}`);
    assert.strictEqual(r2.sendLocationAfterReply, true, 'Deve disparar pin no WhatsApp');
    assert.ok(!/Vou verificar agora mesmo/i.test(r2.contents.join(' ')), 'Nunca pode ignorar pergunta de localização com "Vou verificar agora mesmo!"');

    // Simula que o pin foi entregue
    memHistory.get(phone).push({ role: 'assistant', content: '[LOCATION_SENT]' });

    // Turno 3: clique 2 no anúncio Meta Ads (2h depois)
    const r3 = await processMessage(phone, 'Olá! Posso ter mais informações sobre isso?', 'Clenilce');
    assert.strictEqual(r3.type, 'reply');
    assert.ok(/quais datas/i.test(r3.content), `Clique repetido no anúncio deve avançar pedindo datas: ${r3.content}`);
    assert.strictEqual(handoffCalls.length, 0, 'Não pode desligar a IA no 2º clique');

    // Turno 4: clique 3 no anúncio Meta Ads (dia seguinte)
    const r4 = await processMessage(phone, 'Olá! Posso ter mais informações sobre isso?', 'Clenilce');
    assert.strictEqual(r4.type, 'reply');
    assert.strictEqual(handoffCalls.length, 0, 'Não pode desligar a IA no 3º clique');
    assert.strictEqual(incidentCalls.length, 0, 'Não pode abrir incidente loop_detectado');

    // Turno 5: "É região dos lagos" -> confirma explicitamente em 2 bolhas espaçadas
    const r5 = await processMessage(phone, 'É região dos lagos', 'Clenilce');
    assert.strictEqual(r5.type, 'multi_reply');
    assert.strictEqual(r5.contents.length, 2);
    assert.ok(/Sim! Ficamos localizados na \*Região dos Lagos\*, em \*Cabo Frio/i.test(r5.contents[0]), `Bolha 1 deve confirmar Região dos Lagos / Cabo Frio: ${r5.contents[0]}`);
    assert.ok(/Praça Bandeira, 10/i.test(r5.contents[0]));
    assert.ok(/quais datas/i.test(r5.contents[1]));
    assert.strictEqual(r5.sendLocationAfterReply, false, 'Não reenvia pin após já ter enviado');
    assert.strictEqual(handoffCalls.length, 0);
  });

  await test('Caso Aline Moura: "Gostaria de saber o local" responde em 2 bolhas espaçadas (pousada + endereço na 1ª, pergunta de datas na 2ª)', async () => {
    const phone = '5521964358299';
    const r1 = await processMessage(phone, 'Olá! Posso ter mais informações sobre isso?', 'Aline Moura');
    assert.strictEqual(r1.type, 'multi_reply');

    const r2 = await processMessage(phone, 'Gostaria de saber o local', 'Aline Moura');
    assert.strictEqual(r2.type, 'multi_reply', `Deve separar apresentação da pousada e pergunta em 2 bolhas: ${JSON.stringify(r2)}`);
    assert.strictEqual(r2.contents.length, 2);
    assert.ok(!/^Sim!/i.test(r2.contents[0]), 'Não deve começar com "Sim!" quando a cliente pediu o local');
    assert.ok(/Bairro da Passagem/i.test(r2.contents[0]) && /Praça Bandeira, 10/i.test(r2.contents[0]));
    assert.ok(/Agora me conta: para quais datas/i.test(r2.contents[1]));
    assert.strictEqual(r2.sendLocationAfterReply, true);
  });

  await test('Resposta "Seria minha primeira vez!" e "Sim, já conheço!" à pergunta da Opção 2 disparam endereço + pin automático em ambos os casos', async () => {
    const phone1 = '5521964358270';
    const r1 = await processMessage(phone1, 'Olá! Posso ter mais informações sobre isso?', 'Carla');
    assert.strictEqual(r1.type, 'multi_reply');
    const r2 = await processMessage(phone1, 'Seria minha primeira vez!', 'Carla');
    assert.strictEqual(r2.type, 'multi_reply');
    assert.strictEqual(r2.sendLocationAfterReply, true, 'Deve enviar o pin automaticamente quando NÃO conhece');
    assert.ok(/Bairro da Passagem/i.test(r2.contents[0]));
    assert.ok(/quais datas/i.test(r2.contents[1]));

    const phone2 = '5521964358271';
    const r3 = await processMessage(phone2, 'Olá! Posso ter mais informações sobre isso?', 'Bruno');
    assert.strictEqual(r3.type, 'multi_reply');
    const r4 = await processMessage(phone2, 'Sim, já conheço!', 'Bruno');
    assert.strictEqual(r4.type, 'multi_reply');
    assert.strictEqual(r4.sendLocationAfterReply, true, 'Deve enviar o pin automaticamente quando JÁ conhece também');
    assert.ok(/Bairro da Passagem/i.test(r4.contents[0]));
    assert.ok(/Praça Bandeira, 10/i.test(r4.contents[0]));
  });

  await test('Loop da LLM em coleta inicial desbloqueia pedindo datas em vez de desligar a IA em revisao_ia', async () => {
    const phone = '5521964358269';
    memState.set(phone, { language: 'pt', regionAsked: true });
    memHistory.set(phone, [
      { role: 'user', content: 'Oi, quero informações' },
      { role: 'assistant', content: 'Você já conhece nossa região aqui em Cabo Frio?' },
    ]);
    // LLM tenta repetir exatamente a mesma resposta anterior
    mockLlmReply = 'Você já conhece nossa região aqui em Cabo Frio?';

    const res = await processMessage(phone, 'Me fala mais da pousada por favor', 'Cliente');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/quais datas/i.test(res.content), `Deve avançar pedindo datas: ${res.content}`);
    assert.strictEqual(handoffCalls.length, 0, 'Não deve silenciar a IA durante coleta inicial');
    assert.strictEqual(incidentCalls.length, 0, 'Não deve mover para revisao_ia');
  });

  await test('Pin nunca é oferecido condicionalmente: remove "Se precisar posso enviar o pin" e dispara pin automático se ainda não enviou', async () => {
    const phone = '5521981759227';
    memState.set(phone, { language: 'pt', regionAsked: true });
    memHistory.set(phone, [
      { role: 'user', content: 'Oi, me fala da pousada' },
      { role: 'assistant', content: 'Olá! Seja muito bem-vindo ao Casarão do Luar 🏡 Como posso ajudar você hoje?' },
    ]);
    // Reproduz exatamente a fala real encontrada na VPS
    mockLlmReply = 'Estamos a apenas 500 metros da Praia do Forte, a praia mais famosa da região, e ao lado do maior polo gastronômico de Cabo Frio.\n\nSe precisar do endereço exato e do pin de localização, posso enviar. Para quais datas você está pensando?';

    const res = await processMessage(phone, 'Me conta sobre a localização de vocês', 'Ana Paula');
    assert.strictEqual(res.type, 'reply');
    assert.ok(!/se precisar.*pin|posso enviar/i.test(res.content), `Não pode oferecer enviar o pin: ${res.content}`);
    assert.ok(/Praça Bandeira, 10/i.test(res.content), `Deve incluir endereço exato antes do pin: ${res.content}`);
    assert.strictEqual(res.sendLocationAfterReply, true, 'Deve enviar o pin automaticamente');
  });

  await test('Quando o pin já foi enviado antes, remove oferta redundante de pin e NÃO reenvia', async () => {
    const phone = '5521981047493';
    memState.set(phone, { language: 'pt', regionAsked: true, regionKnown: true });
    memHistory.set(phone, [
      { role: 'user', content: 'Oi' },
      { role: 'assistant', content: 'Estamos na Praça Bandeira, 10 - Passagem, Cabo Frio.' },
      { role: 'assistant', content: '[LOCATION_SENT]' },
    ]);
    mockLlmReply = 'O Casarão do Luar está no Bairro da Passagem, a 500 metros da Praia do Forte. Se precisar, posso te enviar o pin de localização. Para quais datas você está pensando?';

    const res = await processMessage(phone, 'Legal, fica perto da praia?', 'Hóspede');
    assert.strictEqual(res.type, 'reply');
    assert.ok(!/posso te enviar o pin|se precisar.*pin/i.test(res.content), `Não pode oferecer pin novamente: ${res.content}`);
    assert.strictEqual(res.sendLocationAfterReply, false, 'Não deve reenviar o pin quando já enviado');
  });

  console.log(`\n🎉 ${passed}/${passed} testes de continuidade/localização passaram!\n`);
}

run().catch((err) => {
  console.error('❌ Falha nos testes:', err);
  process.exit(1);
});
