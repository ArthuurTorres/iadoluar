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
} = require('./context');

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
        '{"summary": "...", "tags": ["..."]}',
        'Regras para "summary":',
        '- Escreva em português do Brasil, de forma ultra objetiva (1 frase curta, máx. 140 caracteres) para o consultor bater o olho no Kanban e entender exatamente o que foi falado na conversa (datas, suíte, dúvidas como pet/estacionamento, objeção ou se quer fechar).',
        '- Não use emojis nem aspas desnecessárias.',
        'Regras para "tags":',
        '- Retorne APENAS nomes exatos presentes na lista de etiquetas disponíveis que realmente se aplicam à conversa.',
        '- Se o hóspede iniciou com mensagem estilo anúncio ("Olá, gostaria de verificar disponibilidade"), inclua "Meta Ads".',
        '- Se nenhuma etiqueta se aplicar, retorne [].',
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

module.exports = {
  refreshConversationSummaryAndTags,
};
