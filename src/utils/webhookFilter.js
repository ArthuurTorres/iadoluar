'use strict';

/**
 * Classificação de payloads de webhook da Evolution API para filtrar eventos
 * não-conversacionais (reações com emoji, mensagens de protocolo, chaves de sessão, etc.)
 * impedindo que sejam tratados como "[mídia]" ou acordem/pausem a IA indevidamente.
 */

const IGNORED_MESSAGE_TYPES = new Set([
  'reactionMessage',
  'encReactionMessage',
  'protocolMessage',
  'senderKeyDistributionMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'pollUpdateMessage',
  'encEventResponseMessage',
  'call',
  'bcallMessage',
]);

const MEDIA_FALLBACK_KEYS = [
  'videoMessage',
  'ptvMessage',
  'locationMessage',
  'liveLocationMessage',
  'contactMessage',
  'contactsArrayMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
];

function unwrapMessage(message) {
  if (!message || typeof message !== 'object') return {};
  if (message.ephemeralMessage && message.ephemeralMessage.message) {
    return message.ephemeralMessage.message;
  }
  return message;
}

/**
 * Retorna { ignored: true, reason } se o payload do webhook NÃO deve ser processado
 * como mensagem do cliente (nem como resposta humana fromMe), ou { ignored: false }.
 */
function shouldIgnoreWebhookMessage(data) {
  if (!data || typeof data !== 'object') {
    return { ignored: true, reason: 'missing_data' };
  }
  const msgType = String(data.messageType || '').trim();
  if (msgType && IGNORED_MESSAGE_TYPES.has(msgType)) {
    return { ignored: true, reason: `messageType:${msgType}` };
  }

  const rawMsg = data.message;
  if (!rawMsg || typeof rawMsg !== 'object') {
    return { ignored: true, reason: 'missing_message' };
  }

  const inner = unwrapMessage(rawMsg);
  const keys = Object.keys(inner).filter((k) => k !== 'messageContextInfo');
  if (keys.length === 0) {
    return { ignored: true, reason: 'empty_message_keys' };
  }

  // Reações e eventos de protocolo explícitos (mesmo que venham com messageContextInfo)
  if (inner.reactionMessage || inner.encReactionMessage) {
    return { ignored: true, reason: 'reactionMessage' };
  }
  if (inner.protocolMessage) {
    return { ignored: true, reason: 'protocolMessage' };
  }
  if (inner.pinInChatMessage || inner.keepInChatMessage || inner.pollUpdateMessage || inner.encEventResponseMessage) {
    return { ignored: true, reason: 'system_interaction_event' };
  }
  // Se TODAS as chaves presentes forem de tipos ignorados (ex.: só senderKeyDistributionMessage)
  if (keys.every((k) => IGNORED_MESSAGE_TYPES.has(k))) {
    return { ignored: true, reason: `ignored_keys:${keys.join(',')}` };
  }

  return { ignored: false, reason: null };
}

/**
 * Verifica se uma mensagem sem texto/áudio/imagem/documento/sticker é de fato
 * uma mídia suportada (vídeo, localização, contato, visualização única) — evitando
 * transformar eventos internos desconhecidos em "[mídia]".
 */
function isRealFallbackMediaMessage(message) {
  if (!message || typeof message !== 'object') return false;
  const inner = unwrapMessage(message);
  return MEDIA_FALLBACK_KEYS.some((k) => !!inner[k]);
}

module.exports = {
  IGNORED_MESSAGE_TYPES,
  shouldIgnoreWebhookMessage,
  isRealFallbackMediaMessage,
};
