/**
 * Testes unitários para filtragem de eventos não-conversacionais no webhook Evolution API:
 * - Reações com emoji (reactionMessage, encReactionMessage, messageType: 'reactionMessage') são ignoradas
 * - Eventos de protocolo/sistema (protocolMessage, senderKeyDistributionMessage, pinInChatMessage, etc.) são ignorados
 * - Mensagens reais (texto, áudio, imagem, documento, figurinha, vídeo, localização) passam normalmente
 * - Payloads desconhecidos não caem mais em "[mídia]"
 */
const assert = require('assert');
const { shouldIgnoreWebhookMessage, isRealFallbackMediaMessage } = require('../src/utils/webhookFilter');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✅ ${name}`);
}

console.log('\n🔕 Testando filtro de reações e eventos de protocolo do webhook...\n');

test('Reação com emoji (reactionMessage) é ignorada', () => {
  const res = shouldIgnoreWebhookMessage({
    key: { remoteJid: '5521981047493@s.whatsapp.net', fromMe: false, id: 'ABC' },
    messageType: 'reactionMessage',
    message: {
      reactionMessage: { key: { id: 'ORIG' }, text: '👍', senderTimestampMs: 1700000000000 },
      messageContextInfo: { deviceListMetadataVersion: 2 },
    },
  });
  assert.strictEqual(res.ignored, true);
});

test('Reação sem messageType explícito e remoção de reação ("") são ignoradas', () => {
  const res1 = shouldIgnoreWebhookMessage({
    message: { reactionMessage: { key: { id: 'ORIG' }, text: '' } },
  });
  const res2 = shouldIgnoreWebhookMessage({
    message: { encReactionMessage: { targetMessageKey: { id: 'ORIG' } } },
  });
  const res3 = shouldIgnoreWebhookMessage({
    message: { ephemeralMessage: { message: { reactionMessage: { text: '❤️' } } } },
  });
  assert.strictEqual(res1.ignored, true);
  assert.strictEqual(res2.ignored, true);
  assert.strictEqual(res3.ignored, true);
});

test('Eventos de protocolo/sistema (protocolMessage, senderKeyDistributionMessage, messageContextInfo vazio) são ignorados', () => {
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { protocolMessage: { type: 0 } } }).ignored, true);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { senderKeyDistributionMessage: { groupId: 'x' } } }).ignored, true);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { messageContextInfo: { deviceListMetadataVersion: 2 } } }).ignored, true);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { pinInChatMessage: {} } }).ignored, true);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { pollUpdateMessage: {} } }).ignored, true);
});

test('Mensagens reais (texto, extendedText, áudio, imagem, documento, figurinha, efêmera) NÃO são ignoradas', () => {
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { conversation: 'Oi, tem vaga?' } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { extendedTextMessage: { text: 'Resposta citada' }, messageContextInfo: {} } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { audioMessage: { mimetype: 'audio/ogg' } } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { imageMessage: { mimetype: 'image/jpeg' } } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { documentMessage: { fileName: 'pix.pdf' } } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { stickerMessage: { mimetype: 'image/webp' } } }).ignored, false);
  assert.strictEqual(shouldIgnoreWebhookMessage({ message: { ephemeralMessage: { message: { conversation: 'Oi efêmero' } } } }).ignored, false);
});

test('isRealFallbackMediaMessage aceita apenas mídias reais (vídeo, localização, contato) e rejeita reações/objetos desconhecidos', () => {
  assert.strictEqual(isRealFallbackMediaMessage({ videoMessage: { mimetype: 'video/mp4' } }), true);
  assert.strictEqual(isRealFallbackMediaMessage({ locationMessage: { degreesLatitude: -22.88 } }), true);
  assert.strictEqual(isRealFallbackMediaMessage({ contactMessage: { displayName: 'João' } }), true);

  assert.strictEqual(isRealFallbackMediaMessage({ reactionMessage: { text: '👍' } }), false);
  assert.strictEqual(isRealFallbackMediaMessage({ protocolMessage: { type: 0 } }), false);
  assert.strictEqual(isRealFallbackMediaMessage({ unknownInternalEvent: { foo: 1 } }), false);
});

console.log(`\n🎉 ${passed}/${passed} testes de filtro do webhook passaram!\n`);
