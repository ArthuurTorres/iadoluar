const axios = require('axios');
const { getLlmConfig, SUPPORTED_PROVIDERS } = require('./llmConfig');
const { info: logInfo, warn: logWarn } = require('./logger');
const {
  getConversationMessages,
  getState,
  listTags,
  getConversationTags,
  addConversationTag,
  setConversationSummary,
  applyDeterministicAutoTags,
  detectNoInterestMessage,
  ensureTagByName,
  setKanbanStage,
  KANBAN_STAGES,
} = require('./context');
const { getSettings } = require('./settings');

const inFlightByPhone = new Set();

function hasUsableLlmKey() {
  const key = String(process.env.LLM_API_KEY || '').trim();
  return Boolean(key && key !== 'sk-sua-chave' && !key.startsWith('sua-chave'));
}

function buildTranscript(messages) {
  return (messages || [])
    .slice(-14)
    .map((m) => {
      const who = m.role === 'user' ? 'Hóspede' : 'Pousada/IA';
      const txt = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 320);
      return `${who}: ${txt}`;
    })
    .filter(Boolean)
    .join('\n');
}

function parseJsonLoose(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  try {
    return JSON.parse(str);
  } catch (_) {
    const m = str.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch (_) {
      return null;
    }
  }
}

async function callSummaryLlm(systemPrompt, userPrompt) {
  const cfg = getLlmConfig();
  const providerMeta = SUPPORTED_PROVIDERS[cfg.provider] || SUPPORTED_PROVIDERS.openai;
  const apiKey = String(process.env.LLM_API_KEY || '').trim();
  const baseUrl = String(cfg.baseUrl || providerMeta.baseUrl).replace(/\/+$/, '');

  if (providerMeta.apiStyle === 'anthropic') {
    const resp = await axios.post(
      `${baseUrl}/messages`,
      {
        model: cfg.model,
        max_tokens: 220,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      },
      {
        timeout: 12000,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
      }
    );
    const parts = resp.data && Array.isArray(resp.data.content) ? resp.data.content : [];
    return parts.map((p) => p.text || '').join('\n').trim();
  }

  const body = {
    model: cfg.model,
    temperature: 0.2,
    max_tokens: 220,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (cfg.provider === 'openai') {
    body.response_format = { type: 'json_object' };
  }

  const resp = await axios.post(`${baseUrl}/chat/completions`, body, {
    timeout: 12000,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
  });
  return resp.data?.choices?.[0]?.message?.content?.trim() || '';
}

/**
 * Gera (via LLM configurada) um mini resumo objetivo da conversa para o consultor
 * e aplica etiquetas automáticas compatíveis (nunca removendo etiquetas existentes).
 * Seguro para chamar em background (fire-and-forget); nunca lança erro.
 */
async function refreshConversationSummaryAndTags(phoneNumber, onUpdated) {
  if (!phoneNumber || inFlightByPhone.has(phoneNumber)) return null;
  inFlightByPhone.add(phoneNumber);
  try {
    const msgs = getConversationMessages(phoneNumber);
    if (!msgs || !msgs.length) return null;

    // 1. Sempre aplica regras determinísticas (ex.: "Olá gostaria de verificar disponibilidade" -> Meta Ads)
    const userJoined = msgs.filter((m) => m.role === 'user').map((m) => m.content || '').join('\n');
    const ruleAdded = applyDeterministicAutoTags(phoneNumber, userJoined);

    let aiSummary = null;
    const aiAdded = [];

    // 2. Se houver chave LLM válida, gera mini resumo natural + classificação de etiquetas existentes
    if (hasUsableLlmKey()) {
      const allTags = listTags();
      const tagNames = allTags.map((t) => t.name);
      const state = getState(phoneNumber) || {};
      const transcript = buildTranscript(msgs);

      const systemPrompt = [
        'Você é um assistente interno do CRM da pousada Casarão do Luar.',
        'Sua tarefa é analisar a conversa do WhatsApp e responder APENAS um JSON válido no formato:',
        '{"summary": "...", "tags": ["..."], "noInterest": false}',
        'Regras para "summary":',
        '- Escreva em português do Brasil, de forma ultra objetiva (1 frase curta, máx. 140 caracteres) para o consultor bater o olho no Kanban e entender exatamente o que foi falado na conversa (datas, suíte, dúvidas como pet/estacionamento, objeção ou se quer fechar).',
        '- Não use emojis nem aspas desnecessárias.',
        'Regras para "tags":',
        '- Retorne APENAS nomes exatos presentes na lista de etiquetas disponíveis que realmente se aplicam à conversa.',
        '- Se o hóspede iniciou com mensagem estilo anúncio ("Olá! Quero verificar disponibilidade para fazer uma reserva." ou "Olá, gostaria de verificar disponibilidade"), inclua "Meta Ads".',
        '- Se o hóspede disser que vai pensar ou confirmar/conversar com marido, esposa, namorado(a), família ou amigos, inclua "Aguardando parceiro".',
        '- Se nenhuma etiqueta se aplicar, retorne [].',
        'Regras para "noInterest":',
        '- Retorne true APENAS se o hóspede deixou claro na mensagem mais recente que NÃO tem mais interesse, desistiu da viagem, fechou em outra pousada/hotel ou pediu para cancelar/encerrar.',
        '- Caso contrário, retorne false.',
      ].join('\n');

      const stateHint = [
        state.checkIn && state.checkOut ? `Datas: ${state.checkIn} a ${state.checkOut}` : null,
        state.selectedRoom ? `Suíte: ${state.selectedRoom}` : null,
        state.adults ? `Hóspedes: ${state.adults} adultos${state.children ? `, ${state.children} crianças` : ''}` : null,
      ].filter(Boolean).join(' | ');

      const userPrompt = [
        `Etiquetas disponíveis: ${JSON.stringify(tagNames)}`,
        stateHint ? `Dados estruturados: ${stateHint}` : null,
        'Conversa:',
        transcript,
      ].filter(Boolean).join('\n');

      const raw = await callSummaryLlm(systemPrompt, userPrompt);
      const parsed = parseJsonLoose(raw);

      if (parsed && typeof parsed.summary === 'string' && parsed.summary.trim()) {
        aiSummary = parsed.summary.trim();
        setConversationSummary(phoneNumber, aiSummary);
      }

      if (parsed && Array.isArray(parsed.tags) && parsed.tags.length) {
        const tagByLower = new Map(allTags.map((t) => [String(t.name).toLowerCase(), t]));
        const existingIds = new Set(getConversationTags(phoneNumber).map((t) => Number(t.id)));
        for (const candidate of parsed.tags) {
          const found = tagByLower.get(String(candidate || '').trim().toLowerCase());
          if (found && !existingIds.has(Number(found.id))) {
            addConversationTag(phoneNumber, found.id);
            existingIds.add(Number(found.id));
            aiAdded.push(found.name);
          }
        }
      }

      // Se a IA identificou que o hóspede não tem mais interesse, move para a coluna configurada + aplica etiqueta
      const lastUserMsg = [...msgs].reverse().find((m) => m.role === 'user');
      const noInterestDetected = Boolean((parsed && parsed.noInterest === true) || (lastUserMsg && detectNoInterestMessage(lastUserMsg.content)));
      if (noInterestDetected) {
        const settings = getSettings();
        if (settings.reactivationLostEnabled !== false) {
          const targetStage = KANBAN_STAGES.includes(settings.reactivationLostStage) ? settings.reactivationLostStage : 'perdida';
          setKanbanStage(phoneNumber, targetStage);
          if (settings.reactivationLostTag) {
            const lostTag = ensureTagByName(settings.reactivationLostTag, '#dc2626', 'perda');
            if (lostTag) {
              addConversationTag(phoneNumber, lostTag.id);
              aiAdded.push(lostTag.name);
            }
          }
          logInfo('[reactivation] IA identificou desinteresse — lead movido automaticamente', {
            phone: phoneNumber,
            targetStage,
            tag: settings.reactivationLostTag || null,
          });
        }
      }
    }

    const totalAdded = [...ruleAdded, ...aiAdded];
    if (aiSummary || totalAdded.length) {
      logInfo('[ai-summary] Updated conversation summary/tags', {
        phone: phoneNumber,
        hasSummary: Boolean(aiSummary),
        addedTags: totalAdded,
      });
      if (typeof onUpdated === 'function') {
        onUpdated({ summary: aiSummary, addedTags: totalAdded });
      }
    }
    return { summary: aiSummary, addedTags: totalAdded };
  } catch (err) {
    logWarn('[ai-summary] Failed to refresh summary/tags', { phone: phoneNumber, error: err.message });
    return null;
  } finally {
    inFlightByPhone.delete(phoneNumber);
  }
}

/**
 * Gera uma mensagem curta e humana de reativação via IA, lendo o histórico real
 * para retomar exatamente de onde a conversa parou (dúvida, datas, suíte ou cotação).
 * Retorna string ou null se não houver chave LLM válida / em caso de falha.
 */
async function generateContextualReactivationMessage({ phoneNumber, attemptNum = 1, maxAttempts = 3, previousStage = null, fallbackTemplate = '' }) {
  if (!phoneNumber || !hasUsableLlmKey()) return null;
  try {
    const msgs = getConversationMessages(phoneNumber);
    if (!msgs || !msgs.length) return null;
    const state = getState(phoneNumber) || {};
    const transcript = buildTranscript(msgs.slice(-10));

    const stageHints = {
      novo: 'O hóspede iniciou a conversa mas ainda não passou datas/hóspedes ou parou após uma primeira dúvida.',
      qualificacao: 'O hóspede já informou parte dos dados (datas ou hóspedes) mas parou antes de receber ou escolher uma opção.',
      cotacao: 'O hóspede já recebeu a cotação com valores e parou antes de confirmar a reserva.',
    };
    const isQuoteFollowup = previousStage === 'cotacao' || Boolean(state.quotePresented || state.lastQuote);
    const toneByAttempt = isQuoteFollowup
      ? (attemptNum === 1
        ? '1ª tentativa (Cotação Enviada): pergunte de forma leve e cordial se conseguiu analisar a cotação enviada (citando a suíte/datas se houver) e se ficou alguma dúvida sobre valores ou condições.'
        : (attemptNum === 2
          ? '2ª tentativa (Cotação Enviada): acompanhe com simpatia, oferecendo ajustar datas, mostrar outra suíte ou ajudar a garantir a reserva com o sinal.'
          : 'Última tentativa (Cotação Enviada): seja super gentil e sem pressão, deixando a cotação registrada e a porta aberta caso decida fechar em breve.'))
      : (attemptNum === 1
        ? '1ª tentativa: retome naturalmente exatamente do último assunto/dúvida da conversa, com tom acolhedor e prestativo.'
        : (attemptNum === 2
          ? '2ª tentativa: dê um acompanhamento leve e simpático, oferecendo ajustar datas, suíte ou esclarecer qualquer dúvida pendente.'
          : 'Última tentativa: seja super gentil, sem pressão, deixando a porta aberta caso decida retomar a viagem em breve.'));

    const quoteObj = state.lastQuote ? (state.lastQuote.result || state.lastQuote) : null;
    const stateContext = [
      previousStage && stageHints[previousStage] ? `Etapa onde parou: ${stageHints[previousStage]}` : null,
      state.checkIn && state.checkOut ? `Datas faladas: ${state.checkIn} a ${state.checkOut}` : null,
      state.selectedRoom ? `Suíte falada: ${state.selectedRoom}` : null,
      quoteObj && quoteObj.total != null ? `Valor cotado: R$ ${Number(quoteObj.total).toFixed(2).replace('.', ',')}` : null,
    ].filter(Boolean).join('\n');

    const systemPrompt = [
      'Você é o consultor de reservas da pousada Casarão do Luar (Cabo Frio).',
      'Escreva UMA única mensagem curta de WhatsApp (máximo 240 caracteres) para reativar um hóspede que parou de responder.',
      'Regras obrigatórias:',
      '- Retome EXATAMENTE de onde a conversa parou (cite o assunto real: dúvida sobre pet, datas, suíte ou cotação que estavam vendo).',
      '- Não invente preços, descontos ou disponibilidade que não estejam no histórico.',
      '- Seja natural, cordial e direto, incentivando o hóspede a responder para continuar de onde parou.',
      '- Responda APENAS o texto da mensagem (sem aspas, sem prefixos, sem explicações).',
      `- ${toneByAttempt}`,
    ].join('\n');

    const userPrompt = [
      `Tentativa ${attemptNum} de ${maxAttempts}.`,
      stateContext ? `Contexto da jornada:\n${stateContext}` : null,
      fallbackTemplate ? `Referência de tom:\n${fallbackTemplate}` : null,
      `Histórico recente:\n${transcript}`,
    ].filter(Boolean).join('\n\n');

    const cfg = getLlmConfig();
    const providerMeta = SUPPORTED_PROVIDERS[cfg.provider] || SUPPORTED_PROVIDERS.openai;
    const apiKey = String(process.env.LLM_API_KEY || '').trim();
    const baseUrl = String(cfg.baseUrl || providerMeta.baseUrl).replace(/\/+$/, '');

    let text = '';
    if (providerMeta.apiStyle === 'anthropic') {
      const resp = await axios.post(
        `${baseUrl}/messages`,
        {
          model: cfg.model,
          max_tokens: 180,
          temperature: 0.5,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        },
        {
          timeout: 12000,
          headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        }
      );
      const parts = resp.data && Array.isArray(resp.data.content) ? resp.data.content : [];
      text = parts.map((p) => p.text || '').join(' ').trim();
    } else {
      const resp = await axios.post(
        `${baseUrl}/chat/completions`,
        {
          model: cfg.model,
          temperature: 0.5,
          max_tokens: 180,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        },
        {
          timeout: 12000,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        }
      );
      text = resp.data?.choices?.[0]?.message?.content?.trim() || '';
    }

    const cleaned = text.replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 420);
    return cleaned || null;
  } catch (err) {
    logWarn('[reactivation-ai] Falha ao gerar mensagem contextual, usando fallback', { phone: phoneNumber, error: err.message });
    return null;
  }
}

module.exports = {
  refreshConversationSummaryAndTags,
  generateContextualReactivationMessage,
};
