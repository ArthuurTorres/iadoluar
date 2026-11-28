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
  followupStartHour: { min: 0, max: 23 },
  followupEndHour: { min: 1, max: 24 },
};

const DEFAULT_FOLLOWUP_MESSAGE =
  'Olá! Passando só para saber se ainda tem interesse na hospedagem no Casarão do Luar. Se quiser ajustar datas ou tirar qualquer dúvida, estou por aqui!';

// Padrão: respeita a variável de ambiente (se existir) para não quebrar deploys antigos.
const DEFAULTS = {
  debounceMs: parseInt(process.env.DEBOUNCE_MS || '2500', 10),
  typingDelayMs: parseInt(process.env.TYPING_DELAY_MS || '2500', 10),
  humanDelayMs: parseInt(process.env.HUMAN_DELAY_MS || '4500', 10),
  interMessageDelayMs: parseInt(process.env.INTER_MESSAGE_DELAY_MS || '2500', 10),
  followupEnabled: process.env.FOLLOWUP_ENABLED !== 'false',
  followupIdleHours: parseInt(process.env.FOLLOWUP_IDLE_HOURS || '4', 10),
  followupStartHour: parseInt(process.env.FOLLOWUP_START_HOUR || '8', 10),
  followupEndHour: parseInt(process.env.FOLLOWUP_END_HOUR || '21', 10),
  followupMessage: DEFAULT_FOLLOWUP_MESSAGE,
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
  if (typeof stored.followupEnabled === 'boolean') {
    result.followupEnabled = stored.followupEnabled;
  }
  if (typeof stored.followupMessage === 'string' && stored.followupMessage.trim()) {
    result.followupMessage = stored.followupMessage.trim().slice(0, 600);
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
  for (const [key, raw] of Object.entries(patch || {})) {
    if (key === 'followupEnabled' && typeof raw === 'boolean') {
      next.followupEnabled = raw;
      continue;
    }
    if (key === 'followupMessage' && typeof raw === 'string') {
      const cleaned = raw.trim().slice(0, 600);
      if (cleaned) next.followupMessage = cleaned;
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
