const { getFollowupCandidates, markFollowupSent, appendMessage } = require('./context');
const { getSettings } = require('./settings');
const { shouldSilence } = require('./handoff');
const iaSwitch = require('./switch');
const { sendText } = require('../adapters/evolution');
const { info: logInfo, warn: logWarn } = require('./logger');

function getCurrentHourBRT(date = new Date()) {
  try {
    const str = date.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false });
    const h = parseInt(str, 10);
    return Number.isFinite(h) ? h % 24 : date.getHours();
  } catch {
    return date.getHours();
  }
}

function isWithinBusinessHours(settings, date = new Date()) {
  const hour = getCurrentHourBRT(date);
  const start = Number(settings.followupStartHour ?? 8);
  const end = Number(settings.followupEndHour ?? 21);
  return hour >= start && hour < end;
}

/**
 * Processa um ciclo de follow-up para leads ociosos em qualificacao ou cotacao.
 * Respeita horário comercial (BRT), switch global da IA, handoff humano e limite de 1 envio por ciclo.
 */
async function runFollowupCycle({ dryRun = false, now = new Date() } = {}) {
  const settings = getSettings();
  if (!settings.followupEnabled) return { sent: 0, skipped: 'disabled' };
  if (!iaSwitch.isEnabled()) return { sent: 0, skipped: 'ia_disabled' };
  if (!isWithinBusinessHours(settings, now)) return { sent: 0, skipped: 'outside_business_hours' };

  const candidates = getFollowupCandidates(settings.followupIdleHours, 48, now);
  const eligible = candidates.filter(c => !shouldSilence(c.phone_number));
  if (dryRun) {
    return { sent: 0, eligibleCount: eligible.length, eligible };
  }

  let sent = 0;
  for (const lead of eligible) {
    try {
      const msg = settings.followupMessage;
      const res = await sendText(lead.phone_number, msg);
      if (res && res.success) {
        appendMessage(lead.phone_number, 'assistant', msg);
        markFollowupSent(lead.phone_number);
        sent++;
        logInfo('[followup] Follow-up automático enviado', {
          phoneNumber: lead.phone_number,
          stage: lead.kanbanStage,
        });
      }
    } catch (err) {
      logWarn('[followup] Erro ao enviar follow-up', { phoneNumber: lead.phone_number, error: err.message });
    }
  }
  return { sent, eligibleCount: eligible.length };
}

let followupTimer = null;

function startFollowupScheduler() {
  if (followupTimer) return;
  // Roda a cada 15 minutos
  followupTimer = setInterval(() => {
    runFollowupCycle().catch(err => logWarn('[followup] Falha no ciclo', { error: err.message }));
  }, 15 * 60 * 1000);
  if (followupTimer.unref) followupTimer.unref();
}

module.exports = { runFollowupCycle, startFollowupScheduler, isWithinBusinessHours, getCurrentHourBRT };
