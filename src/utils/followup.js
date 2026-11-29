const { getFollowupCandidates, getInactiveLeadsForNoContact, getInactiveNoAvailabilityLeads, markLeadNoAvailability, markFollowupSent, setKanbanStage, appendMessage } = require('./context');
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
 * Processa o ciclo de inatividade / follow-up:
 * - Modo padrão (followupSendMessages = false): NÃO envia nenhuma mensagem automática no WhatsApp.
 *   Apenas move para a etapa 'sem_contato' leads nas etapas iniciais sem interação há >= followupMoveOnlyDays dias.
 */
async function runFollowupCycle({ dryRun = false, now = new Date() } = {}) {
  const settings = getSettings();
  if (!settings.followupEnabled) return { sent: 0, movedToNoContact: 0, skipped: 'disabled' };

  // Modo somente organização no Kanban (sem enviar nenhuma mensagem automática)
  if (!settings.followupSendMessages) {
    const noAvailHours = Number(settings.noAvailMoveHours || 6);
    const noAvailInactive = getInactiveNoAvailabilityLeads(noAvailHours, now).filter(c => !shouldSilence(c.phone_number));
    const idleDays = Number(settings.followupMoveOnlyDays || 2);
    const noAvailPhones = new Set(noAvailInactive.map(c => c.phone_number));
    const inactive = getInactiveLeadsForNoContact(idleDays, now)
      .filter(c => !shouldSilence(c.phone_number) && !noAvailPhones.has(c.phone_number));

    if (dryRun) {
      return { sent: 0, movedToNoContact: 0, movedToNoAvail: 0, eligibleCount: inactive.length + noAvailInactive.length, eligible: [...noAvailInactive, ...inactive] };
    }

    let movedToNoAvail = 0;
    for (const lead of noAvailInactive) {
      try {
        markLeadNoAvailability(lead.phone_number);
        movedToNoAvail++;
        logInfo('[followup] Lead sem vaga sem resposta movido para Perdida / Sem Vaga + tag Sem Vaga', {
          phoneNumber: lead.phone_number,
          noAvailHours,
          previousStage: lead.kanbanStage,
        });
      } catch (err) {
        logWarn('[followup] Erro ao mover lead sem vaga', { phoneNumber: lead.phone_number, error: err.message });
      }
    }

    let movedToNoContact = 0;
    for (const lead of inactive) {
      try {
        setKanbanStage(lead.phone_number, 'sem_contato');
        movedToNoContact++;
        logInfo('[followup] Lead inativo movido automaticamente para Sem Contato (sem envio de mensagem)', {
          phoneNumber: lead.phone_number,
          idleDays,
          previousStage: lead.kanbanStage,
        });
      } catch (err) {
        logWarn('[followup] Erro ao mover lead inativo', { phoneNumber: lead.phone_number, error: err.message });
      }
    }
    return { sent: 0, movedToNoContact, movedToNoAvail, eligibleCount: inactive.length + noAvailInactive.length };
  }

  if (!iaSwitch.isEnabled()) return { sent: 0, movedToNoContact: 0, skipped: 'ia_disabled' };
  if (!isWithinBusinessHours(settings, now)) return { sent: 0, movedToNoContact: 0, skipped: 'outside_business_hours' };

  const candidates = getFollowupCandidates({
    firstDelayHours: settings.followupIdleHours,
    secondDelayHours: settings.followupSecondDelayHours,
    maxAttempts: settings.followupMaxAttempts,
    maxAgeHours: 96,
    now,
  });
  const eligible = candidates.filter(c => !shouldSilence(c.phone_number));
  if (dryRun) {
    return { sent: 0, movedToNoContact: 0, eligibleCount: eligible.length, eligible };
  }

  let sent = 0;
  let movedToNoContact = 0;

  for (const lead of eligible) {
    try {
      if (lead.action === 'move_no_contact') {
        setKanbanStage(lead.phone_number, 'sem_contato');
        movedToNoContact++;
        logInfo('[followup] Lead movido automaticamente para Sem Contato (Follow-up)', {
          phoneNumber: lead.phone_number,
          attempts: lead.attempts,
          previousStage: lead.kanbanStage,
        });
        continue;
      }

      const msg = lead.nextAttempt >= 2
        ? (settings.followupMessage2 || settings.followupMessage)
        : settings.followupMessage;
      const res = await sendText(lead.phone_number, msg);
      if (res && res.success) {
        appendMessage(lead.phone_number, 'assistant', msg);
        markFollowupSent(lead.phone_number, lead.nextAttempt);
        sent++;
        logInfo('[followup] Follow-up automático enviado', {
          phoneNumber: lead.phone_number,
          attempt: lead.nextAttempt,
          maxAttempts: settings.followupMaxAttempts,
          stage: lead.kanbanStage,
        });
      }
    } catch (err) {
      logWarn('[followup] Erro ao processar follow-up', { phoneNumber: lead.phone_number, error: err.message });
    }
  }
  return { sent, movedToNoContact, eligibleCount: eligible.length };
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
