const {
  getFollowupCandidates,
  getInactiveLeadsForNoContact,
  getInactiveNoAvailabilityLeads,
  markLeadNoAvailability,
  markFollowupSent,
  setKanbanStage,
  moveToContactAttempt,
  recordReactivationEvent,
  getReactivationCandidates,
  ensureTagByName,
  addConversationTag,
  appendMessage,
} = require('./context');
const { getSettings } = require('./settings');
const { shouldSilence, triggerHandoff } = require('./handoff');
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

function computeNextScheduledInfo(lead, settings, now = new Date()) {
  const maxAttempts = Number(settings.reactivationMaxAttempts || 3);
  const attempts = Number((lead && lead.attempts) || 0);
  const BRT_OFFSET_MS = -3 * 3600000;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  const wdNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const formatBrtLabel = (targetUtc) => {
    const brt = new Date(targetUtc.getTime() + BRT_OFFSET_MS);
    const nowBrt = new Date(now.getTime() + BRT_OFFSET_MS);
    const hhmm = `${pad(brt.getUTCHours())}:${pad(brt.getUTCMinutes())}`;
    const sameDay = brt.getUTCFullYear() === nowBrt.getUTCFullYear() &&
      brt.getUTCMonth() === nowBrt.getUTCMonth() &&
      brt.getUTCDate() === nowBrt.getUTCDate();
    const tomBrt = new Date(nowBrt.getTime() + 86400000);
    const isTomorrow = brt.getUTCFullYear() === tomBrt.getUTCFullYear() &&
      brt.getUTCMonth() === tomBrt.getUTCMonth() &&
      brt.getUTCDate() === tomBrt.getUTCDate();
    const dayLabel = sameDay
      ? 'Hoje'
      : (isTomorrow ? 'Amanhã' : `${wdNames[brt.getUTCDay()]} ${pad(brt.getUTCDate())}/${pad(brt.getUTCMonth() + 1)}`);
    return `${dayLabel} às ${hhmm}`;
  };

  if (attempts >= maxAttempts) {
    const isQuote = Boolean(lead && (lead.track === 'quote' || lead.kanbanStage === 'cotacao' || lead.staysInStage));
    const targetStage = isQuote
      ? (settings.reactivationQuoteExhaustedStage !== undefined ? settings.reactivationQuoteExhaustedStage : 'sem_retorno_cotacao')
      : (settings.reactivationExhaustedStage !== undefined ? settings.reactivationExhaustedStage : (settings.reactivationMoveAfterMax ? 'sem_contato' : ''));
    if (!targetStage) {
      return { scheduledIso: null, label: 'Tentativas esgotadas (mantido na coluna)' };
    }
    const exhaustedDelayHours = Number(settings.reactivationExhaustedDelayHours ?? 4);
    const refIso = (lead && (lead.lastAttemptAt || lead.last_message_at)) || null;
    const refMs = refIso ? new Date(refIso).getTime() : NaN;
    const moveMs = !isNaN(refMs) ? Math.max(now.getTime(), refMs + exhaustedDelayHours * 3600000) : now.getTime();
    const moveUtc = new Date(moveMs);
    const diffMin = Math.round((moveMs - now.getTime()) / 60000);
    if (diffMin <= 15) {
      return {
        scheduledIso: moveUtc.toISOString(),
        label: 'Move p/ etapa final · Próximo ciclo (~15 min)',
      };
    }
    return {
      scheduledIso: moveUtc.toISOString(),
      label: `Move p/ etapa final · ${formatBrtLabel(moveUtc)}`,
    };
  }
  const retryHours = Number(settings.reactivationRetryHours || 24);
  const startH = Number(settings.reactivationStartHour ?? 9);
  const endH = Number(settings.reactivationEndHour ?? 19);
  const days = Array.isArray(settings.reactivationDays) && settings.reactivationDays.length
    ? settings.reactivationDays
    : [1, 2, 3, 4, 5, 6];

  let targetMs = now.getTime();
  if (attempts > 0 && lead && lead.lastAttemptAt) {
    const lastMs = new Date(lead.lastAttemptAt).getTime();
    if (!isNaN(lastMs)) {
      targetMs = Math.max(now.getTime(), lastMs + retryHours * 3600000);
    }
  } else if (attempts === 0 && lead && lead.staysInStage && lead.last_message_at) {
    const lastMsgMs = new Date(lead.last_message_at).getTime();
    const inactivityHours = Number(settings.reactivationInactivityHours || 1);
    if (!isNaN(lastMsgMs)) {
      targetMs = Math.max(now.getTime(), lastMsgMs + inactivityHours * 3600000);
    }
  }

  // Avança em passos até cair dentro do horário comercial BRT (America/Sao_Paulo = UTC-3)
  let brt = new Date(targetMs + BRT_OFFSET_MS);
  for (let guard = 0; guard < 14; guard++) {
    const dow = brt.getUTCDay();
    const h = brt.getUTCHours();
    if (days.includes(dow) && h >= startH && h < endH) {
      break;
    }
    if (days.includes(dow) && h < startH) {
      brt.setUTCHours(startH, 0, 0, 0);
      break;
    }
    // Próximo dia às startH:00 BRT
    brt.setUTCDate(brt.getUTCDate() + 1);
    brt.setUTCHours(startH, 0, 0, 0);
  }

  const finalUtc = new Date(brt.getTime() - BRT_OFFSET_MS);
  const diffMin = Math.round((finalUtc.getTime() - now.getTime()) / 60000);
  if (diffMin <= 15) {
    return {
      scheduledIso: finalUtc.toISOString(),
      label: settings.reactivationSendMessages ? 'Próximo ciclo (~15 min)' : 'Pronto (envio pausado)',
    };
  }

  return {
    scheduledIso: finalUtc.toISOString(),
    label: formatBrtLabel(finalUtc),
  };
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
    const reactivationHandlesQuotes = !!(settings.reactivationEnabled && Array.isArray(settings.reactivationSourceStages || ['novo', 'qualificacao', 'cotacao']) && (settings.reactivationSourceStages || ['novo', 'qualificacao', 'cotacao']).includes('cotacao'));
    const inactive = getInactiveLeadsForNoContact(idleDays, now)
      .filter(c => !shouldSilence(c.phone_number) && !noAvailPhones.has(c.phone_number))
      .filter(c => !(reactivationHandlesQuotes && c.kanbanStage === 'cotacao'));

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
        const destStage = lead.kanbanStage === 'cotacao' ? 'sem_retorno_cotacao' : 'sem_contato';
        setKanbanStage(lead.phone_number, destStage);
        movedToNoContact++;
        logInfo('[followup] Lead inativo movido automaticamente (sem envio de mensagem)', {
          phoneNumber: lead.phone_number,
          idleDays,
          previousStage: lead.kanbanStage,
          destStage,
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
    exhaustedDelayHours: settings.reactivationExhaustedDelayHours ?? 4,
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
  let movedToQuoteExhausted = 0;

  for (const lead of candidates) {
    try {
      if (lead.action === 'exhausted') {
        const targetStage = settings.reactivationExhaustedStage !== undefined
          ? settings.reactivationExhaustedStage
          : (settings.reactivationMoveAfterMax ? 'sem_contato' : '');
        if (targetStage) {
          setKanbanStage(lead.phone_number, targetStage);
          if (targetStage === 'sem_contato' || targetStage === 'sem_retorno_cotacao' || targetStage === 'perdida') {
            triggerHandoff(lead.phone_number, `reactivation_${targetStage}`);
          }
          movedToNoContact++;
        }
        if (settings.reactivationExhaustedTag) {
          const exTag = ensureTagByName(settings.reactivationExhaustedTag, '#64748b', 'status');
          if (exTag) addConversationTag(lead.phone_number, exTag.id);
        }
        recordReactivationEvent(lead.phone_number, {
          eventType: 'exhausted',
          attemptNumber: lead.attempts,
          fromStage: 'tentativa_contato',
          toStage: targetStage || 'tentativa_contato',
        });
        logInfo('[reactivation] Tentativas de contato esgotadas — ação aplicada', {
          phoneNumber: lead.phone_number,
          targetStage: targetStage || null,
          tag: settings.reactivationExhaustedTag || null,
          attempts: lead.attempts,
        });
        continue;
      }

      if (lead.action === 'exhausted_quote') {
        const targetQuoteStage = settings.reactivationQuoteExhaustedStage !== undefined
          ? settings.reactivationQuoteExhaustedStage
          : 'sem_retorno_cotacao';
        if (targetQuoteStage) {
          setKanbanStage(lead.phone_number, targetQuoteStage);
          if (targetQuoteStage === 'sem_retorno_cotacao' || targetQuoteStage === 'sem_contato' || targetQuoteStage === 'perdida') {
            triggerHandoff(lead.phone_number, `reactivation_${targetQuoteStage}`);
          }
          movedToQuoteExhausted++;
        }
        if (settings.reactivationExhaustedTag) {
          const exTag = ensureTagByName(settings.reactivationExhaustedTag, '#64748b', 'status');
          if (exTag) addConversationTag(lead.phone_number, exTag.id);
        }
        recordReactivationEvent(lead.phone_number, {
          eventType: 'exhausted',
          attemptNumber: lead.attempts,
          fromStage: 'cotacao',
          toStage: targetQuoteStage || 'cotacao',
        });
        logInfo('[reactivation] Follow-up de cotação esgotado (3x) — movido para coluna final', {
          phoneNumber: lead.phone_number,
          targetStage: targetQuoteStage || null,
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
      const isQuoteLead = lead.action === 'send_quote_attempt' || lead.track === 'quote' || lead.previousStage === 'cotacao';
      const activeStage = isQuoteLead ? 'cotacao' : 'tentativa_contato';
      const tpl = isQuoteLead
        ? (attemptNum === 1
          ? (settings.reactivationQuoteMessage1 || settings.reactivationMessage1)
          : (attemptNum === 2
            ? (settings.reactivationQuoteMessage2 || settings.reactivationMessage2)
            : (settings.reactivationQuoteMessage3 || settings.reactivationMessage3)))
        : (attemptNum === 1
          ? settings.reactivationMessage1
          : (attemptNum === 2 ? settings.reactivationMessage2 : settings.reactivationMessage3));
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
        recordReactivationEvent(lead.phone_number, {
          eventType: 'attempt_sent',
          attemptNumber: attemptNum,
          message: msg,
          fromStage: activeStage,
          toStage: activeStage,
        });
        sent++;
        logInfo('[reactivation] Mensagem de recuperação enviada', {
          phoneNumber: lead.phone_number,
          track: isQuoteLead ? 'quote' : 'contact',
          stage: activeStage,
          attempt: attemptNum,
          maxAttempts: settings.reactivationMaxAttempts,
          usedAi,
        });
      }
    } catch (err) {
      logWarn('[reactivation] Erro ao processar lead', { phoneNumber: lead.phone_number, error: err.message });
    }
  }

  return { movedToAttempt, sent, movedToNoContact, movedToQuoteExhausted, withinBusinessHours: withinHours, eligibleCount: candidates.length };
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
  computeNextScheduledInfo,
  getCurrentHourBRT,
  getCurrentWeekdayBRT,
};
