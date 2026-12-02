const fs = require('fs');
const path = require('path');
const { info: logInfo } = require('./logger');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

// Limites aceitos por cada temporizador / numérico. Valores fora disso são descartados.
const LIMITS = {
  debounceMs: { min: 200, max: 30000 },
  typingDelayMs: { min: 0, max: 20000 },
  humanDelayMs: { min: 0, max: 20000 },
  interMessageDelayMs: { min: 0, max: 20000 },
  followupIdleHours: { min: 1, max: 72 },
  followupSecondDelayHours: { min: 2, max: 120 },
  followupMaxAttempts: { min: 1, max: 3 },
  followupMoveOnlyDays: { min: 1, max: 30 },
  followupStartHour: { min: 0, max: 23 },
  followupEndHour: { min: 1, max: 24 },
  reactivationInactivityHours: { min: 1, max: 72 },
  reactivationRetryHours: { min: 1, max: 168 },
  reactivationExhaustedDelayHours: { min: 1, max: 72 },
  reactivationMaxAttempts: { min: 1, max: 5 },
  reactivationStartHour: { min: 0, max: 23 },
  reactivationEndHour: { min: 1, max: 24 },
};

const DEFAULT_FOLLOWUP_MESSAGE =
  'Olá! Passando só para saber se ficou alguma dúvida sobre as datas ou valores no Casarão do Luar. Se quiser ajustar alguma coisa, estou por aqui!';
const DEFAULT_FOLLOWUP_MESSAGE_2 =
  'Oi! Só dando um último toque caso ainda esteja planejando sua viagem para Cabo Frio. Sem pressa alguma — quando quiser retomar, é só me chamar por aqui!';

const DEFAULT_REACTIVATION_MSG_1 =
  'Olá{nome}! Vi que paramos nossa conversa{suite} no Casarão do Luar. Ficou alguma dúvida que eu possa te ajudar a resolver?';
const DEFAULT_REACTIVATION_MSG_2 =
  'Oi{nome}! Passando rapidinho dentro do nosso horário comercial para saber se ainda tem interesse em retomar sua reserva{suite}. Se quiser ajustar datas ou opções, estou à disposição!';
const DEFAULT_REACTIVATION_MSG_3 =
  'Olá{nome}! Este é nosso último toque por aqui para não te incomodar 😊 Caso decida vir para Cabo Frio em breve, é só me chamar que retomamos exatamente de onde paramos!';

const DEFAULT_REACTIVATION_QUOTE_MSG_1 =
  'Olá{nome}! Tudo bem? Passando para saber se você conseguiu analisar a cotação{suite} que te enviei 😊 Ficou alguma dúvida sobre valores, datas ou a suíte?';
const DEFAULT_REACTIVATION_QUOTE_MSG_2 =
  'Oi{nome}! Só acompanhando por aqui — se quiser ajustar as datas, ver outra opção de suíte ou tirar alguma dúvida sobre o orçamento{suite}, pode contar comigo! 🏡✨';
const DEFAULT_REACTIVATION_QUOTE_MSG_3 =
  'Olá{nome}! Este é nosso último toque por aqui para não te incomodar 😊 A cotação{suite} fica registrada caso decida garantir suas datas em breve. Estamos à disposição!';

// Padrão: respeita a variável de ambiente (se existir) para não quebrar deploys antigos.
const DEFAULTS = {
  debounceMs: parseInt(process.env.DEBOUNCE_MS || '2500', 10),
  typingDelayMs: parseInt(process.env.TYPING_DELAY_MS || '2500', 10),
  humanDelayMs: parseInt(process.env.HUMAN_DELAY_MS || '4500', 10),
  interMessageDelayMs: parseInt(process.env.INTER_MESSAGE_DELAY_MS || '2500', 10),
  followupEnabled: process.env.FOLLOWUP_ENABLED !== 'false',
  followupSendMessages: process.env.FOLLOWUP_SEND_MESSAGES === 'true',
  followupMoveOnlyDays: parseInt(process.env.FOLLOWUP_MOVE_ONLY_DAYS || '2', 10),
  followupIdleHours: parseInt(process.env.FOLLOWUP_IDLE_HOURS || '4', 10),
  followupSecondDelayHours: parseInt(process.env.FOLLOWUP_SECOND_DELAY_HOURS || '24', 10),
  followupMaxAttempts: parseInt(process.env.FOLLOWUP_MAX_ATTEMPTS || '2', 10),
  followupStartHour: parseInt(process.env.FOLLOWUP_START_HOUR || '8', 10),
  followupEndHour: parseInt(process.env.FOLLOWUP_END_HOUR || '21', 10),
  followupMessage: DEFAULT_FOLLOWUP_MESSAGE,
  followupMessage2: DEFAULT_FOLLOWUP_MESSAGE_2,
  reactivationEnabled: false,
  reactivationSendMessages: false,
  reactivationUseAi: true,
  reactivationInactivityHours: 1,
  reactivationRetryHours: 24,
  reactivationExhaustedDelayHours: 4,
  reactivationMaxAttempts: 3,
  reactivationStartHour: 9,
  reactivationEndHour: 19,
  reactivationDays: [1, 2, 3, 4, 5, 6],
  reactivationSourceStages: ['novo', 'qualificacao', 'cotacao'],
  reactivationExcludedTags: ['Aguardando parceiro'],
  reactivationMoveAfterMax: true,
  reactivationExhaustedStage: 'sem_contato',
  reactivationQuoteExhaustedStage: 'sem_retorno_cotacao',
  reactivationExhaustedTag: '',
  reactivationLostEnabled: true,
  reactivationLostStage: 'perdida',
  reactivationLostTag: 'Sem interesse',
  reactivationMessage1: DEFAULT_REACTIVATION_MSG_1,
  reactivationMessage2: DEFAULT_REACTIVATION_MSG_2,
  reactivationMessage3: DEFAULT_REACTIVATION_MSG_3,
  reactivationQuoteMessage1: DEFAULT_REACTIVATION_QUOTE_MSG_1,
  reactivationQuoteMessage2: DEFAULT_REACTIVATION_QUOTE_MSG_2,
  reactivationQuoteMessage3: DEFAULT_REACTIVATION_QUOTE_MSG_3,
};

function readJson() {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Configuração vigente dos temporizadores e follow-up automático.
 * Lida do disco a cada chamada para que o painel admin altere sem reiniciar o processo.
 */
function getSettings() {
  const stored = readJson();
  const result = { ...DEFAULTS };
  for (const key of Object.keys(LIMITS)) {
    if (stored[key] === undefined) continue;
    const value = Number(stored[key]);
    if (Number.isFinite(value)) {
      const { min, max } = LIMITS[key];
      result[key] = Math.min(max, Math.max(min, Math.round(value)));
    }
  }
  const boolKeys = [
    'followupEnabled',
    'followupSendMessages',
    'reactivationEnabled',
    'reactivationSendMessages',
    'reactivationUseAi',
    'reactivationMoveAfterMax',
    'reactivationLostEnabled',
  ];
  for (const bk of boolKeys) {
    if (typeof stored[bk] === 'boolean') result[bk] = stored[bk];
  }
  const strKeys = [
    'followupMessage',
    'followupMessage2',
    'reactivationMessage1',
    'reactivationMessage2',
    'reactivationMessage3',
    'reactivationQuoteMessage1',
    'reactivationQuoteMessage2',
    'reactivationQuoteMessage3',
  ];
  for (const sk of strKeys) {
    if (typeof stored[sk] === 'string' && stored[sk].trim()) {
      result[sk] = stored[sk].trim().slice(0, 600);
    }
  }
  if (typeof stored.reactivationExhaustedStage === 'string') {
    result.reactivationExhaustedStage = stored.reactivationExhaustedStage.trim().slice(0, 40);
  }
  if (typeof stored.reactivationQuoteExhaustedStage === 'string') {
    result.reactivationQuoteExhaustedStage = stored.reactivationQuoteExhaustedStage.trim().slice(0, 40);
  }
  if (typeof stored.reactivationExhaustedTag === 'string') {
    result.reactivationExhaustedTag = stored.reactivationExhaustedTag.trim().slice(0, 60);
  }
  if (typeof stored.reactivationLostStage === 'string' && stored.reactivationLostStage.trim()) {
    result.reactivationLostStage = stored.reactivationLostStage.trim().slice(0, 40);
  }
  if (typeof stored.reactivationLostTag === 'string') {
    result.reactivationLostTag = stored.reactivationLostTag.trim().slice(0, 60);
  }
  if (Array.isArray(stored.reactivationDays)) {
    const validDays = [...new Set(stored.reactivationDays.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
    if (validDays.length) result.reactivationDays = validDays;
  }
  if (Array.isArray(stored.reactivationSourceStages)) {
    const validStages = [...new Set(stored.reactivationSourceStages.map(s => String(s || '').trim()).filter(Boolean))];
    if (validStages.length) result.reactivationSourceStages = validStages;
  }
  if (Array.isArray(stored.reactivationExcludedTags)) {
    result.reactivationExcludedTags = [...new Set(stored.reactivationExcludedTags.map(s => String(s || '').trim()).filter(Boolean))];
  }
  return result;
}

/**
 * Aplica um patch parcial, descartando chaves desconhecidas e valores inválidos.
 * Retorna a configuração resultante.
 */
function updateSettings(patch) {
  const current = getSettings();
  const next = { ...current };
  const boolSet = new Set([
    'followupEnabled',
    'followupSendMessages',
    'reactivationEnabled',
    'reactivationSendMessages',
    'reactivationUseAi',
    'reactivationMoveAfterMax',
    'reactivationLostEnabled',
  ]);
  const strSet = new Set([
    'followupMessage',
    'followupMessage2',
    'reactivationMessage1',
    'reactivationMessage2',
    'reactivationMessage3',
    'reactivationQuoteMessage1',
    'reactivationQuoteMessage2',
    'reactivationQuoteMessage3',
  ]);
  for (const [key, raw] of Object.entries(patch || {})) {
    if (boolSet.has(key) && typeof raw === 'boolean') {
      next[key] = raw;
      continue;
    }
    if (strSet.has(key) && typeof raw === 'string') {
      const cleaned = raw.trim().slice(0, 600);
      if (cleaned) next[key] = cleaned;
      continue;
    }
    if (key === 'reactivationExhaustedStage' && typeof raw === 'string') {
      next.reactivationExhaustedStage = raw.trim().slice(0, 40);
      next.reactivationMoveAfterMax = Boolean(next.reactivationExhaustedStage);
      continue;
    }
    if (key === 'reactivationQuoteExhaustedStage' && typeof raw === 'string') {
      next.reactivationQuoteExhaustedStage = raw.trim().slice(0, 40);
      continue;
    }
    if (key === 'reactivationExhaustedTag' && typeof raw === 'string') {
      next.reactivationExhaustedTag = raw.trim().slice(0, 60);
      continue;
    }
    if (key === 'reactivationLostStage' && typeof raw === 'string') {
      const cleaned = raw.trim().slice(0, 40);
      if (cleaned) next.reactivationLostStage = cleaned;
      continue;
    }
    if (key === 'reactivationLostTag' && typeof raw === 'string') {
      next.reactivationLostTag = raw.trim().slice(0, 60);
      continue;
    }
    if (key === 'reactivationDays' && Array.isArray(raw)) {
      const validDays = [...new Set(raw.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
      if (validDays.length) next.reactivationDays = validDays;
      continue;
    }
    if (key === 'reactivationSourceStages' && Array.isArray(raw)) {
      const validStages = [...new Set(raw.map(s => String(s || '').trim()).filter(Boolean))];
      if (validStages.length) next.reactivationSourceStages = validStages;
      continue;
    }
    if (key === 'reactivationExcludedTags' && Array.isArray(raw)) {
      next.reactivationExcludedTags = [...new Set(raw.map(s => String(s || '').trim()).filter(Boolean))];
      continue;
    }
    if (!LIMITS[key]) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const { min, max } = LIMITS[key];
    next[key] = Math.min(max, Math.max(min, Math.round(value)));
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf-8');
  logInfo('[settings] Configurações atualizadas', next);
  return next;
}

module.exports = { getSettings, updateSettings, LIMITS, DEFAULTS };
