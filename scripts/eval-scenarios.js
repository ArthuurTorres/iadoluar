/**
 * Bateria automática de cenários (Evals) — valida alinhamento da jornada,
 * máquina de estados, tratamento de comprovantes, fromMe auto-pause,
 * follow-up de recuperação, métricas de IA e backup SQLite.
 *
 * Uso: npm run eval
 */
process.env.HUMAN_DELAY_MS = '0';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { computeJourneyStage, buildStageDirective, recommendRooms, detectObjectionOrOfftrack } = require('../src/orchestrator/journey');
const { processMessage } = require('../src/orchestrator');
const { recordBotSent, isBotSentMessage } = require('../src/adapters/evolution');
const {
  clearHistory,
  appendMessage,
  updateState,
  recordAiUsage,
  getAiMetrics,
  getFollowupCandidates,
  markFollowupSent,
  getDb,
} = require('../src/utils/context');
const { shouldSilence, clearHandoff } = require('../src/utils/handoff');
const { isWithinBusinessHours } = require('../src/utils/followup');
const { runBackupNow, listBackups } = require('../src/utils/backup');

let passed = 0;
let failed = 0;

async function scenario(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}\n     ${err.message}`);
  }
}

(async () => {
  console.log('\n🧪 Evals de Alinhamento da IA & Sistema\n');

  // 1. Jornada: primeira mensagem -> etapa saudacao
  await scenario('1. Etapa inicial sem histórico retorna "saudacao"', () => {
    const j = computeJourneyStage({}, []);
    assert.strictEqual(j.stage, 'saudacao');
  });

  // 2. Jornada: cliente já mandou datas sem região apresentada -> etapa regiao obrigatória
  await scenario('2. Cliente informa datas sem região apresentada exige etapa "regiao"', () => {
    const j = computeJourneyStage({ checkIn: '2026-12-10', checkOut: '2026-12-13', regionAsked: false }, [
      { role: 'user', content: 'Tem vaga de 10 a 13 de dezembro?' },
    ]);
    assert.strictEqual(j.stage, 'regiao');
    assert.ok(/região/i.test(j.directive));
  });

  // 3. Jornada: região apresentada, faltam datas -> etapa coleta listando datas
  await scenario('3. Região apresentada com adultos mas sem datas -> "coleta" pedindo datas', () => {
    const j = computeJourneyStage({ regionAsked: true, adults: 2, children: 0 }, [
      { role: 'assistant', content: 'Você já conhece nossa região?' },
    ]);
    assert.strictEqual(j.stage, 'coleta');
    assert.ok(j.missingFields.some(f => /datas/i.test(f)));
  });

  // 4. Jornada: crianças sem idade -> etapa coleta exige idades
  await scenario('4. Crianças informadas sem idades -> "coleta" exige idade de cada criança', () => {
    const j = computeJourneyStage({ regionAsked: true, adults: 2, children: 2, childrenAges: [] }, [
      { role: 'assistant', content: 'Quantas pessoas?' },
    ]);
    assert.strictEqual(j.stage, 'coleta');
    assert.ok(j.missingFields.some(f => /idade/i.test(f)));
  });

  // 5. Jornada: tudo completo e região OK -> etapa disponibilidade
  await scenario('5. Região + datas + hóspedes completos -> etapa "disponibilidade"', () => {
    const j = computeJourneyStage(
      { regionAsked: true, checkIn: '2026-12-10', checkOut: '2026-12-13', adults: 2, children: 0 },
      [{ role: 'assistant', content: 'Anotado!' }]
    );
    assert.strictEqual(j.stage, 'disponibilidade');
    assert.ok(/check_availability/.test(j.directive));
  });

  // 6. Jornada: cotação apresentada -> etapa cotacao
  await scenario('6. Cotação apresentada -> etapa "cotacao" com instrução de handoff ao aprovar', () => {
    const j = computeJourneyStage(
      { regionAsked: true, lastQuote: { total: 1200 }, quotePresented: true },
      [{ role: 'assistant', content: 'Total: R$ 1.200,00' }]
    );
    assert.strictEqual(j.stage, 'cotacao');
    assert.ok(/handoff_to_human/.test(j.directive));
  });

  // 7. Jornada: handoff confirmado -> etapa fechamento
  await scenario('7. Handoff confirmado -> etapa "fechamento"', () => {
    const j = computeJourneyStage({ handoffConfirmed: true }, []);
    assert.strictEqual(j.stage, 'fechamento');
  });

  // 8. Diretiva injeta regra anti-repetição quando só adultos
  await scenario('8. buildStageDirective injeta regra obrigatória para "apenas adultos"', () => {
    const { content } = buildStageDirective({
      state: { regionAsked: true, adults: 2, children: 0 },
      history: [{ role: 'assistant', content: 'Oi' }],
      pushName: 'Arthur',
      phoneNumber: '5522999990001',
      todayIso: '2026-11-28',
      saidOnlyAdults: true,
    });
    assert.ok(/APENAS ADULTOS/.test(content));
    assert.ok(/Arthur/.test(content));
  });

  // 9. Best-fit e teto proporcional de capacidade de suítes
  await scenario('9. recommendRooms respeita faixa proporcional (2->max 4, 4->max 6, 6->até 10)', () => {
    const r2 = recommendRooms(2);
    assert.strictEqual(r2[0].name, 'Conchas');
    assert.ok(r2.every(r => r.capacity <= 4), `Para 2 pessoas não deve recomendar > 4: ${r2.map(r => r.name).join(',')}`);
    const r4 = recommendRooms(4);
    assert.strictEqual(r4[0].name, 'Peró');
    assert.ok(r4.every(r => r.capacity >= 4 && r.capacity <= 6), `Para 4 pessoas não deve recomendar > 6: ${r4.map(r => r.name).join(',')}`);
    const r6 = recommendRooms(6);
    assert.ok(r6.some(r => r.name === 'Forte'), 'Para 6 pessoas pode recomendar até a maior suíte (Forte)');
    const r7 = recommendRooms(7);
    assert.strictEqual(r7[0].name, 'Forte');
  });

  // 10. System prompt alinhado (sem contradição sobre áudio)
  await scenario('10. data/system-prompt.txt não proíbe áudios transcritos', () => {
    const promptText = fs.readFileSync(path.join(__dirname, '..', 'data', 'system-prompt.txt'), 'utf8');
    assert.ok(!/Se receber áudio, peça gentilmente para reenviar por texto\./i.test(promptText));
    assert.ok(/transcritos automaticamente/i.test(promptText));
  });

  // 11. Comprovante de pagamento roteia imediatamente para humano
  await scenario('11. Comprovante enviado pelo cliente aciona handoff imediato', async () => {
    const phone = '5522999998801';
    clearHistory(phone);
    clearHandoff(phone);
    const res = await processMessage(phone, '[Comprovante de pagamento enviado pelo cliente — legenda: "Pix do sinal"]', 'Teste');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/comprovante/i.test(res.content));
    assert.strictEqual(shouldSilence(phone), true);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 12. Pedido explícito de humano aciona handoff imediato
  await scenario('12. Pedido explícito de atendente humano aciona handoff imediato', async () => {
    const phone = '5522999998802';
    clearHistory(phone);
    clearHandoff(phone);
    const res = await processMessage(phone, 'Quero falar com um atendente humano por favor', 'Teste');
    assert.strictEqual(res.type, 'reply');
    assert.strictEqual(shouldSilence(phone), true);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 13. Rastreamento fromMe distingue bot vs resposta manual humana
  await scenario('13. isBotSentMessage distingue mensagem da IA de resposta manual no celular', () => {
    recordBotSent('5522999998803', 'MSG_BOT_123', 'Olá! Como posso ajudar?');
    assert.strictEqual(isBotSentMessage('5522999998803', 'MSG_BOT_123', 'Olá! Como posso ajudar?'), true);
    assert.strictEqual(isBotSentMessage('5522999998803', 'MSG_HUMAN_999', 'Oi, aqui é a recepção!'), false);
  });

  // 14. Follow-up estruturado: 2 tentativas iniciais -> move para sem_contato -> reset se cliente voltar
  await scenario('14. Follow-up executa 2 tentativas iniciais, move para sem_contato e reseta se cliente responder', () => {
    const { setKanbanStage } = require('../src/utils/context');
    const phone = '5522999998804';
    clearHistory(phone);
    clearHandoff(phone);

    // Simula conversa parada há 6 horas em qualificacao
    const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    getDb().prepare('INSERT INTO conversations (phone_number, role, content, timestamp) VALUES (?, ?, ?, ?)').run(
      phone, 'assistant', 'Para quais datas você está pensando?', sixHoursAgo
    );
    updateState(phone, { regionAsked: true, adults: 2 });

    // Tentativa 1 (após 4h)
    const cands1 = getFollowupCandidates({ firstDelayHours: 4, secondDelayHours: 24, maxAttempts: 2 });
    const hit1 = cands1.find(c => c.phone_number === phone);
    assert.ok(hit1 && hit1.action === 'send' && hit1.nextAttempt === 1, 'Deveria agendar tentativa 1');

    markFollowupSent(phone, 1);
    // Logo após tentativa 1, não deve disparar tentativa 2 ainda
    const candsWait = getFollowupCandidates({ firstDelayHours: 4, secondDelayHours: 24, maxAttempts: 2 });
    assert.ok(!candsWait.some(c => c.phone_number === phone), 'Não deveria disparar antes das 24h');

    // Simula 25h após tentativa 1 -> deve disparar tentativa 2
    const t25hAgo = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    getDb().prepare('UPDATE conversation_state SET followup_sent_at = ? WHERE phone_number = ?').run(t25hAgo, phone);
    const cands2 = getFollowupCandidates({ firstDelayHours: 4, secondDelayHours: 24, maxAttempts: 2 });
    const hit2 = cands2.find(c => c.phone_number === phone);
    assert.ok(hit2 && hit2.action === 'send' && hit2.nextAttempt === 2, 'Deveria agendar tentativa 2');

    // Após tentativa 2 + 25h sem resposta -> deve mover para sem_contato
    markFollowupSent(phone, 2);
    getDb().prepare('UPDATE conversation_state SET followup_sent_at = ? WHERE phone_number = ?').run(t25hAgo, phone);
    const cands3 = getFollowupCandidates({ firstDelayHours: 4, secondDelayHours: 24, maxAttempts: 2 });
    const hit3 = cands3.find(c => c.phone_number === phone);
    assert.ok(hit3 && hit3.action === 'move_no_contact', 'Deveria acionar move_no_contact');

    // Move para sem_contato -> para de receber follow-up
    setKanbanStage(phone, 'sem_contato');
    const cands4 = getFollowupCandidates({ firstDelayHours: 4, secondDelayHours: 24, maxAttempts: 2 });
    assert.ok(!cands4.some(c => c.phone_number === phone), 'Lead em sem_contato não recebe novos follow-ups');

    // Se cliente responder, zera tentativas e sai de sem_contato automaticamente
    appendMessage(phone, 'user', 'Oi, voltei! Quero reservar.');
    const row = getDb().prepare('SELECT followup_sent_at, followup_attempts, kanban_stage FROM conversation_state WHERE phone_number = ?').get(phone);
    assert.strictEqual(row.followup_sent_at, null);
    assert.strictEqual(row.followup_attempts, 0);
    assert.strictEqual(row.kanban_stage, null);

    // Checa janela comercial
    assert.strictEqual(isWithinBusinessHours({ followupStartHour: 8, followupEndHour: 21 }, new Date('2026-11-28T15:00:00Z')), true);
    assert.strictEqual(isWithinBusinessHours({ followupStartHour: 8, followupEndHour: 21 }, new Date('2026-11-28T05:00:00Z')), false);

    clearHistory(phone);
  });

  // 15. Métricas de uso da IA
  await scenario('15. recordAiUsage e getAiMetrics contabilizam tokens, custo e latência', () => {
    recordAiUsage({ phoneNumber: '5522999998805', model: 'gpt-4o-mini', promptTokens: 1000, completionTokens: 200, latencyMs: 850 });
    const m = getAiMetrics();
    assert.ok(m.last24h.calls >= 1);
    assert.ok(m.last24h.totalTokens >= 1200);
    assert.ok(m.last24h.costUsd > 0);
  });

  // 16. Backup online SQLite
  await scenario('16. runBackupNow cria backup válido do conversations.db', async () => {
    const res = await runBackupNow(false);
    assert.ok(res.file && res.file.endsWith('.db'));
    const all = listBackups();
    assert.ok(all.length >= 1);
  });

  // 17. Cliente que já tem reserva ou já é hóspede vai direto para humano
  await scenario('17. Cliente que já tem reserva ou já é hóspede aciona handoff imediato', async () => {
    const cases = [
      ['5522999998810', 'Oi, já tenho uma reserva confirmada para sexta'],
      ['5522999998811', 'Olá, já sou hóspede da pousada e preciso de uma informação'],
      ['5522999998812', 'Reservei pelo Booking e queria tirar uma dúvida sobre minha reserva'],
    ];
    for (const [phone, msg] of cases) {
      clearHistory(phone);
      clearHandoff(phone);
      const res = await processMessage(phone, msg, 'Teste');
      assert.strictEqual(res.type, 'reply', `Esperava reply para: ${msg}`);
      assert.strictEqual(shouldSilence(phone), true, `Esperava handoff imediato para: ${msg}`);
      clearHistory(phone);
      clearHandoff(phone);
    }
  });

  // 18. Negação ("ainda não tenho reserva") NÃO dispara handoff de hóspede existente
  await scenario('18. Cliente que diz "ainda não tenho reserva" não é encaminhado como hóspede existente', async () => {
    const phone = '5522999998813';
    clearHistory(phone);
    clearHandoff(phone);
    await processMessage(phone, 'Oi, ainda não tenho reserva, gostaria de ver disponibilidade', 'Teste');
    assert.strictEqual(shouldSilence(phone), false, 'Não deveria acionar handoff para quem ainda não tem reserva');
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 19. Intervalo ambíguo sem mês ("5 a 10") pede esclarecimento (qual mês / ou pessoas) e resolve quando mês chega
  await scenario('19. Intervalo curto sem mês ("5 a 10") esclarece mês/pessoas e combina quando cliente informa mês', async () => {
    const { getState } = require('../src/utils/context');
    const phone = '5522999998814';
    clearHistory(phone);
    clearHandoff(phone);
    const r1 = await processMessage(phone, '5 a 10', 'Teste');
    assert.strictEqual(r1.type, 'reply');
    assert.ok(/qual m[eê]s/i.test(r1.content) && /pessoas/i.test(r1.content), `Resposta deveria esclarecer mês ou pessoas, veio: ${r1.content}`);

    // Agora o cliente informa o mês -> deve resolver 05/12 a 10/12 no estado
    await processMessage(phone, 'dezembro', 'Teste');
    const st = getState(phone);
    assert.ok(st.checkIn && st.checkIn.endsWith('-12-05'), `Esperava checkIn -12-05, veio: ${st.checkIn}`);
    assert.ok(st.checkOut && st.checkOut.endsWith('-12-10'), `Esperava checkOut -12-10, veio: ${st.checkOut}`);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 20-25. Contorno de objeções e fuga de assunto mantendo rigorosamente a Jornada da IA
  await scenario('20. Objeção de preço/desconto aciona contorno de valor e mantém etapa da jornada', () => {
    const res = buildStageDirective({
      state: { regionAsked: true, checkIn: '2026-12-10', checkOut: '2026-12-13', adults: 2, lastQuote: { total: 1500 }, quotePresented: true },
      history: [{ role: 'assistant', content: 'Total: R$ 1.500,00' }],
      pushName: 'Arthur',
      phoneNumber: '5522999998820',
      todayIso: '2026-11-28',
      lastUserMessage: 'Achei meio caro, tem desconto no pix?',
    });
    assert.strictEqual(res.objection && res.objection.type, 'preco_desconto');
    assert.strictEqual(res.journey.stage, 'cotacao');
    assert.ok(/CONTORNO ATIVO/.test(res.content));
    assert.ok(/JORNADA OBRIGATÓRIA/.test(res.content));
  });

  await scenario('21. Objeção "sem café da manhã" orienta resposta + retomada da etapa atual', () => {
    const ob = detectObjectionOrOfftrack('Poxa, não tem café da manhã incluso?');
    assert.strictEqual(ob && ob.type, 'cafe_da_manha');
  });

  await scenario('22. Objeção de estacionamento/garagem orienta tranquilização + retomada', () => {
    const ob = detectObjectionOrOfftrack('Vocês não têm garagem? É seguro deixar o carro?');
    assert.strictEqual(ob && ob.type, 'estacionamento');
  });

  await scenario('23. Indecisão ("vou ver com minha esposa") aciona contorno sem pressão mantendo coleta', () => {
    const res = buildStageDirective({
      state: { regionAsked: true, adults: 2 },
      history: [{ role: 'assistant', content: 'Para quais datas você está pensando?' }],
      pushName: 'Arthur',
      phoneNumber: '5522999998823',
      todayIso: '2026-11-28',
      lastUserMessage: 'Vou ver com minha esposa ainda, só estou pesquisando',
    });
    assert.strictEqual(res.objection && res.objection.type, 'indecisao_fuga');
    assert.strictEqual(res.journey.stage, 'coleta');
  });

  await scenario('24. Dúvida sobre pet orienta até 10 kg + R$ 90,00; outras políticas (cancelamento/berço) vão para politica_especial', () => {
    const petOb = detectObjectionOrOfftrack('Vocês aceitam cachorro pequeno?');
    assert.strictEqual(petOb && petOb.type, 'pet');
    assert.ok(/10\s*kg/i.test(petOb.guidance) && /90,00/.test(petOb.guidance));
    const polOb = detectObjectionOrOfftrack('Qual a política de cancelamento?');
    assert.strictEqual(polOb && polOb.type, 'politica_especial');
  });

  await scenario('25. Resposta vaga/fuga ("kkk", "???") ativa retomada natural para a etapa pendente', () => {
    assert.strictEqual(detectObjectionOrOfftrack('kkkk')?.type, 'resposta_vaga_offtrack');
    assert.strictEqual(detectObjectionOrOfftrack('???')?.type, 'resposta_vaga_offtrack');
    assert.strictEqual(detectObjectionOrOfftrack('sei lá')?.type, 'resposta_vaga_offtrack');
  });

  // 26. "final do ano / reveillon de 29 a 01" resolve automaticamente 29/12 -> 01/01 sem perguntar se são pessoas
  await scenario('26. "final do ano para o reveilion de 29 a 01" resolve 29/12 -> 01/01 automaticamente', async () => {
    const { getState } = require('../src/utils/context');
    const phone = '5522999998826';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, { regionAsked: true });
    appendMessage(phone, 'assistant', 'Agora me conta: para quais datas você está pensando?');
    await processMessage(phone, 'quero final do ano para o reveilion de 29 a 01', 'Teste');
    const st = getState(phone);
    assert.ok(st.checkIn && st.checkIn.endsWith('-12-29'), `Esperava checkIn -12-29, veio: ${st.checkIn}`);
    assert.ok(st.checkOut && st.checkOut.endsWith('-01-01'), `Esperava checkOut -01-01, veio: ${st.checkOut}`);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 27. Resposta numérica "2" para "quantas pessoas?" filtra logo se são 2 adultos ou se há criança
  await scenario('27. Resposta "2" para "quantas pessoas?" esclarece "São 2 adultos ou há alguma criança?"', async () => {
    const phone = '5522999998827';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, { regionAsked: true, checkIn: '2026-12-29', checkOut: '2027-01-01' });
    appendMessage(phone, 'assistant', 'Agora, quantas pessoas vão se hospedar? (adultos e crianças)');
    const res = await processMessage(phone, '2', 'Teste');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/2 adultos ou h[aá] alguma crian[cç]a/i.test(res.content), `Resposta inesperada: ${res.content}`);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 28. Pedido de fotos dos quartos envia links reais do catálogo WhatsApp (nunca example.com)
  await scenario('28. "e vocês teriam foto dos quartos?" envia links oficiais wa.me/p proporcionais ao grupo', async () => {
    const phone = '5522999998828';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, { regionAsked: true, adults: 2, children: 0 });
    const res = await processMessage(phone, 'e vocês teriam foto dos quartos?', 'Teste');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/https:\/\/wa\.me\/p\//.test(res.content), 'Deveria conter links reais wa.me/p/');
    assert.ok(!/example\.com/i.test(res.content), 'Nunca deve conter example.com');
    assert.ok(!/Forte|Foguete|Siqueira/.test(res.content), 'Para 2 pessoas não deve mandar fotos de suítes de 6/10 pessoas');
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 29. Typo de mês ("22 a 30 de janiero") resolve 22/01 -> 30/01 sem perguntar o mês novamente
  await scenario('29. Typo de mês ("22 a 30 de janiero") resolve datas completas automaticamente', async () => {
    const { getState } = require('../src/utils/context');
    const phone = '5522999998829';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, { regionAsked: true });
    appendMessage(phone, 'assistant', 'Para quais datas você está pensando?');
    await processMessage(phone, '22 a 30 de janiero', 'Teste');
    const st = getState(phone);
    assert.ok(st.checkIn && st.checkIn.endsWith('-01-22'), `Esperava checkIn -01-22, veio: ${st.checkIn}`);
    assert.ok(st.checkOut && st.checkOut.endsWith('-01-30'), `Esperava checkOut -01-30, veio: ${st.checkOut}`);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 30. Se a LLM já perguntou sobre a região no histórico, o Region Gate NUNCA volta a perguntar no final
  await scenario('30. Pergunta de região já feita no histórico impede o Region Gate de repetir no final', async () => {
    const { getState } = require('../src/utils/context');
    const phone = '5522999998830';
    clearHistory(phone);
    clearHandoff(phone);
    // Simula que a LLM perguntou sobre a região (sem setar regionAsked no banco)
    appendMessage(phone, 'assistant', 'Claro! Mas antes, você já conhece nossa região?');
    appendMessage(phone, 'user', 'já sim');
    appendMessage(phone, 'assistant', 'Que maravilha! Para quais datas você está pensando?');
    const res = await processMessage(phone, '22 a 30 de janiero', 'Teste');
    assert.ok(!/conhece nossa regi[aã]o/i.test(res.content || ''), `Não deveria voltar para pergunta de região! Veio: ${res.content}`);
    assert.strictEqual(getState(phone).regionAsked, true);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 31. Aceitar data alternativa sugerida ("pode ser" ou "a segunda") adota a data 🗓️ e NUNCA a data lotada
  await scenario('31. "pode ser" / "a segunda" após lotação adota exatamente a data alternativa 🗓️ (não a lotada)', async () => {
    const { getState } = require('../src/utils/context');
    const phone = '5522999998831';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, { regionAsked: true, checkIn: '2027-01-15', checkOut: '2027-01-18', adults: 2, children: 0 });
    appendMessage(phone, 'assistant',
      'Poxa, nesse período (15/01/2027 a 18/01/2027) estamos com lotação máxima 😔\n\n' +
      'Mas tenho boas notícias! Encontrei disponibilidade mantendo suas *3 diárias* nestas datas próximas:\n' +
      '🗓️ Opção 1: 08/01/2027 a 11/01/2027\n' +
      '🗓️ Opção 2: 22/01/2027 a 25/01/2027\n\nAlguma dessas opções funciona para você? 😊'
    );
    await processMessage(phone, 'a segunda', 'Teste');
    const st = getState(phone);
    assert.strictEqual(st.checkIn, '2027-01-22', `Esperava 2027-01-22 (Opção 2), veio: ${st.checkIn}`);
    assert.strictEqual(st.checkOut, '2027-01-25', `Esperava 2027-01-25 (Opção 2), veio: ${st.checkOut}`);
    clearHistory(phone);
    clearHandoff(phone);
  });

  // 32. Pergunta sobre parcelamento após cotação encaminha direto para o especialista (não repete cotação)
  await scenario('32. "vocês parcelam esse valor?" pós-cotação encaminha direto para especialista (handoff)', async () => {
    const phone = '5522999998832';
    clearHistory(phone);
    clearHandoff(phone);
    updateState(phone, {
      regionAsked: true,
      checkIn: '2027-01-08',
      checkOut: '2027-01-11',
      adults: 2,
      children: 0,
      selectedRoom: 'Japonês',
      lastQuote: { total: 899.7, nights: 3 },
      quotePresented: true,
    });
    const res = await processMessage(phone, 'vocês parcelam esse valor?', 'Teste');
    assert.strictEqual(res.type, 'reply');
    assert.ok(/parcelamento|especialista/i.test(res.content), `Esperava encaminhamento sobre parcelamento, veio: ${res.content}`);
    assert.strictEqual(shouldSilence(phone), true, 'Deveria acionar handoff imediato ao perguntar parcelamento');
    clearHistory(phone);
    clearHandoff(phone);
  });

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Evals: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  console.log(`${'='.repeat(50)}\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
