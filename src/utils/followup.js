const {
  getFollowupCandidates,
  getInactiveLeadsForNoContact,
  getInactiveNoAvailabilityLeads,
  markLeadNoAvailability,
  markFollowupSent,
  setKanbanStage,
  moveToContactAttempt,
  getReactivationCandidates,
  ensureTagByName,
  addConversationTag,
  appendMessage,
} = require('./context');
const { getSettings } = require('./settings');
const { shouldSilence } = require('./handoff');
const iaSwitch = require('./switch');
const { sendText } = require('../adapters/evolution');
const { generateContextualReactivationMessage } = require('./aiSummary');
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

function getCurrentWeekdayBRT(date = new Date()) {
  try {
    const wd = date.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[wd] !== undefined ? map[wd] : date.getDay();
  } catch {
    return date.getDay();
  }
}

function isWithinBusinessHours(settings, date = new Date()) {
  const hour = getCurrentHourBRT(date);
  const start = Number(settings.followupStartHour ?? 8);
  const end = Number(settings.followupEndHour ?? 21);
  return hour >= start && hour < end;
}

function isWithinReactivationHours(settings, date = new Date()) {
  const hour = getCurrentHourBRT(date);
  const dow = getCurrentWeekdayBRT(date);
  const start = Number(settings.reactivationStartHour ?? 9);
  const end = Number(settings.reactivationEndHour ?? 19);
  const days = Array.isArray(settings.reactivationDays) && settings.reactivationDays.length
    ? settings.reactivationDays
    : [1, 2, 3, 4, 5, 6];
  return days.includes(dow) && hour >= start && hour < end;
}

function renderReactivationTemplate(template, lead) {
  const firstName = lead && lead.push_name ? String(lead.push_name).trim().split(/\s+/)[0] : '';
  const nomeToken = firstName ? `, ${firstName}` : '';
  const suiteToken = lead && lead.room ? ` sobre a Suíte ${lead.room}` : '';
  return String(template || '')
    .replace(/\{nome\}/gi, nomeToken)
    .replace(/\{suite\}/gi, suiteToken)
    .replace(/\s+/g, ' ')
    .trim();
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

/**
 * Ciclo de Tentativa de Contato / Reativação de leads inativos:
 * - Move leads que já interagiram e ficaram sem resposta (>= reactivationInactivityHours) para 'tentativa_contato'
 * - Dentro do horário comercial configurado, envia tentativas personalizadas (1..maxAttempts)
 * - Se esgotar tentativas e reactivationMoveAfterMax estiver ativo, move para 'sem_contato'
 */
async function runReactivationCycle({ dryRun = false, now = new Date() } = {}) {
  const settings = getSettings();
  if (!settings.reactivationEnabled && !dryRun) {
    return { movedToAttempt: 0, sent: 0, movedToNoContact: 0, skipped: 'disabled' };
  }

  const candidates = getReactivationCandidates({
    inactivityHours: settings.reactivationInactivityHours,
    retryIntervalHours: settings.reactivationRetryHours,
    maxAttempts: settings.reactivationMaxAttempts,
    sourceStages: settings.reactivationSourceStages || ['novo', 'qualificacao', 'cotacao'],
    excludedTagNames: settings.reactivationExcludedTags || [],
    now,
  }).filter(c => !shouldSilence(c.phone_number));

  const withinHours = isWithinReactivationHours(settings, now);
  if (dryRun) {
    return {
      dryRun: true,
      withinBusinessHours: withinHours,
      eligibleCount: candidates.length,
      eligible: candidates,
    };
  }

  let movedToAttempt = 0;
  let sent = 0;
  let movedToNoContact = 0;

  for (const lead of candidates) {
    try {
      if (lead.action === 'exhausted') {
        const targetStage = settings.reactivationExhaustedStage !== undefined
          ? settings.reactivationExhaustedStage
          : (settings.reactivationMoveAfterMax ? 'sem_contato' : '');
        if (targetStage) {
          setKanbanStage(lead.phone_number, targetStage);
          movedToNoContact++;
        }
        if (settings.reactivationExhaustedTag) {
          const exTag = ensureTagByName(settings.reactivationExhaustedTag, '#64748b', 'status');
          if (exTag) addConversationTag(lead.phone_number, exTag.id);
        }
        logInfo('[reactivation] Tentativas esgotadas — ação aplicada', {
          phoneNumber: lead.phone_number,
          targetStage: targetStage || null,
          tag: settings.reactivationExhaustedTag || null,
          attempts: lead.attempts,
        });
        continue;
      }

      if (lead.action === 'enter_and_attempt') {
        moveToContactAttempt(lead.phone_number, lead.previousStage);
        movedToAttempt++;
        logInfo('[reactivation] Lead alocado em Tentativa de Contato', {
          phoneNumber: lead.phone_number,
          previousStage: lead.previousStage,
          hoursSinceLastMsg: lead.hoursSinceLastMsg,
        });
      }

      if (!settings.reactivationSendMessages) continue;
      if (!iaSwitch.isEnabled()) continue;
      if (!withinHours) continue;

      const attemptNum = lead.nextAttempt || 1;
      const tpl = attemptNum === 1
        ? settings.reactivationMessage1
        : (attemptNum === 2 ? settings.reactivationMessage2 : settings.reactivationMessage3);
      const fallbackMsg = renderReactivationTemplate(tpl, lead);
      let msg = fallbackMsg;
      let usedAi = false;
      if (settings.reactivationUseAi !== false) {
        const aiMsg = await generateContextualReactivationMessage({
          phoneNumber: lead.phone_number,
          attemptNum,
          maxAttempts: settings.reactivationMaxAttempts,
          previousStage: lead.previousStage,
          fallbackTemplate: fallbackMsg,
        });
        if (aiMsg) {
          msg = aiMsg;
          usedAi = true;
        }
      }
      if (!msg) continue;

      const res = await sendText(lead.phone_number, msg);
      if (res && res.success) {
        appendMessage(lead.phone_number, 'assistant', msg);
        markFollowupSent(lead.phone_number, attemptNum);
        sent++;
        logInfo('[reactivation] Mensagem de reativação enviada', {
          phoneNumber: lead.phone_number,
          attempt: attemptNum,
          maxAttempts: settings.reactivationMaxAttempts,
          usedAi,
        });
      }
    } catch (err) {
      logWarn('[reactivation] Erro ao processar lead', { phoneNumber: lead.phone_number, error: err.message });
    }
  }

  return { movedToAttempt, sent, movedToNoContact, withinBusinessHours: withinHours, eligibleCount: candidates.length };
}

let followupTimer = null;

function startFollowupScheduler() {
  if (followupTimer) return;
  // Roda a cada 15 minutos
  followupTimer = setInterval(() => {
    runFollowupCycle().catch(err => logWarn('[followup] Falha no ciclo', { error: err.message }));
    runReactivationCycle().catch(err => logWarn('[reactivation] Falha no ciclo', { error: err.message }));
  }, 15 * 60 * 1000);
  if (followupTimer.unref) followupTimer.unref();
}

module.exports = {
  runFollowupCycle,
  runReactivationCycle,
  startFollowupScheduler,
  isWithinBusinessHours,
  isWithinReactivationHours,
  getCurrentHourBRT,
  getCurrentWeekdayBRT,
};
