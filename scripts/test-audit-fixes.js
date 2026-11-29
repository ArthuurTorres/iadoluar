/**
 * Regression test suite for the codebase audit fixes.
 * Covers: orchestrator availability/quote/date bugs, context hydration/invalidation,
 * test-user auto-reset removal, SSRF baseUrl allowlist, handoff cleanup, and ISO timestamps.
 */
const assert = require('assert');
const path = require('path');

process.chdir(path.join(__dirname, '..'));
process.env.HUMAN_DELAY_MS = '0';

const { formatAvailabilityReply, validateDates, LLM_TOOLS, executeLlmTool } = require('../src/orchestrator');
const { toISO } = require('../src/utils/pricing');
const context = require('../src/utils/context');
const llmConfig = require('../src/utils/llmConfig');
const handoff = require('../src/utils/handoff');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

console.log('\n🧪 Regression tests — Audit Fixes\n');

test('pricing.js exports toISO and formats YYYY-MM-DD', () => {
  assert.strictEqual(typeof toISO, 'function');
  assert.strictEqual(toISO(new Date('2026-12-28T12:00:00')), '2026-12-28');
});

test('formatAvailabilityReply handles available=false without ReferenceError (no alternatives)', () => {
  const reply = formatAvailabilityReply({ available: false }, '2026-12-28', '2027-01-02', 2);
  assert.strictEqual(typeof reply, 'string');
  assert.ok(reply.includes('lotação máxima'));
  assert.ok(reply.includes('28/12/2026'));
  assert.ok(reply.includes('02/01/2027'));
});

test('formatAvailabilityReply formats provided alternative dates cleanly', () => {
  const alts = [
    { checkIn: '2026-12-29', checkOut: '2027-01-03' },
    { checkIn: '2027-01-04', checkOut: '2027-01-09' },
  ];
  const reply = formatAvailabilityReply({ available: false }, '2026-12-28', '2027-01-02', 2, null, alts);
  assert.ok(reply.includes('29/12/2026 a 03/01/2027'));
  assert.ok(reply.includes('04/01/2027 a 09/01/2027'));
});

test('formatAvailabilityReply returns null on error result', () => {
  assert.strictEqual(formatAvailabilityReply({ available: null, error: 'timeout' }, '2026-12-10', '2026-12-12', 2), null);
});

test('validateDates preserves Dec->Jan year rollover when adjusting past dates', () => {
  const res = validateDates('2025-12-29', '2026-01-05');
  assert.strictEqual(res.valid, true, `Expected valid=true, got: ${JSON.stringify(res)}`);
  assert.strictEqual(res.checkIn, '2026-12-29');
  assert.strictEqual(res.checkOut, '2027-01-05');
});

test('context.js does NOT auto-reset 5522999990000 on getState()', () => {
  const phone = '5522999990000';
  context.clearHistory(phone);
  context.appendMessage(phone, 'user', 'Olá, somos 2 adultos');
  context.updateState(phone, { adults: 2, checkIn: '2026-12-10', checkOut: '2026-12-12' });
  const state = context.getState(phone);
  assert.strictEqual(state.adults, 2);
  assert.strictEqual(state.checkIn, '2026-12-10');
  assert.strictEqual(context.getHistory(phone).length, 1);
  context.clearHistory(phone);
});

test('context.js hydrates childrenAges from history when state does not exist yet', () => {
  const phone = '5522999998801';
  context.clearHistory(phone);
  context.appendMessage(phone, 'user', 'Somos 2 adultos e 1 criança de 6 anos');
  const state = context.getState(phone);
  assert.deepStrictEqual(state.childrenAges, [6]);
  context.clearHistory(phone);
});

test('context.js appendMessageWithState invalidates quote flags when room changes', () => {
  const phone = '5522999998802';
  context.clearHistory(phone);
  context.updateState(phone, { checkIn: '2026-12-10', checkOut: '2026-12-12', adults: 2, selectedRoom: 'Conchas' });
  context.persistResult(phone, 'quote', { checkIn: '2026-12-10', checkOut: '2026-12-12', adults: 2, room: 'Conchas' }, { total: 599.8, nights: 2 });
  context.markQuotePresented(phone);
  assert.strictEqual(context.getState(phone).quotePresented, true);

  context.appendMessageWithState(phone, 'user', 'prefiro a Dunas', { selectedRoom: 'Dunas' });
  const after = context.getState(phone);
  assert.strictEqual(after.lastQuote, null);
  assert.strictEqual(after.quoteGenerated, false);
  assert.strictEqual(after.quotePresented, false);
  assert.strictEqual(after.handoffConfirmed, false);
  context.clearHistory(phone);
});

test('context.js appendMessage stores ISO timestamp and getConversationMessages orders chronologically', () => {
  const phone = '5522999998803';
  context.clearHistory(phone);
  context.appendMessage(phone, 'user', 'Primeira mensagem');
  context.appendMessage(phone, 'assistant', 'Resposta da equipe');
  const msgs = context.getConversationMessages(phone);
  assert.strictEqual(msgs.length, 2);
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(msgs[0].timestamp), 'user timestamp must be ISO');
  assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(msgs[1].timestamp), 'assistant timestamp must be ISO');
  assert.strictEqual(msgs[0].content, 'Primeira mensagem');
  assert.strictEqual(msgs[1].content, 'Resposta da equipe');
  context.clearHistory(phone);
});

test('llmConfig.js blocks untrusted baseUrl (SSRF protection) and allows known providers', () => {
  const blocked = llmConfig.validateConfig({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://evil.example.com/v1' });
  assert.strictEqual(blocked, null, 'External baseUrl should be rejected');

  const blockedLocal = llmConfig.validateConfig({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'http://169.254.169.254/latest' });
  assert.strictEqual(blockedLocal, null, 'Metadata IP baseUrl should be rejected');

  const allowedOpenAI = llmConfig.validateConfig({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' });
  assert.ok(allowedOpenAI && allowedOpenAI.baseUrl === 'https://api.openai.com/v1');

  const allowedAnthropic = llmConfig.validateConfig({ provider: 'anthropic', model: 'claude-sonnet-4-5', baseUrl: 'https://api.anthropic.com/v1' });
  assert.ok(allowedAnthropic && allowedAnthropic.baseUrl === 'https://api.anthropic.com/v1');
});

test('handoff.clearAllHandoffs clears both handoffs and overrides', () => {
  const phone = '5522999998804';
  handoff.triggerHandoff(phone, 'test');
  handoff.resumeAI(phone);
  assert.strictEqual(handoff.isOverrideActive(phone), true);
  handoff.clearAllHandoffs();
  assert.strictEqual(handoff.isHandoffTriggered(phone), false);
  assert.strictEqual(handoff.isOverrideActive(phone), false);
});

test('LLM_TOOLS exposes the 5 hybrid tool schemas', () => {
  assert.ok(Array.isArray(LLM_TOOLS) && LLM_TOOLS.length === 5);
  const names = LLM_TOOLS.map(t => t.function.name);
  assert.deepStrictEqual(names, ['check_availability', 'calculate_quote', 'check_half_day', 'send_location_pin', 'handoff_to_human']);
});

(async () => {
  const phone = '5522999998809';
  context.clearHistory(phone);
  handoff.clearHandoff(phone);

  try {
    const toolState = { sendLocationPin: false, quoteGenerated: false, availabilityChecked: false, available: false, handoffTriggered: false };
    const locRes = await executeLlmTool('send_location_pin', {}, { phoneNumber: phone, pushName: 'Teste', toolState });
    assert.strictEqual(locRes.ok, true);
    assert.ok(locRes.address.includes('Praça Bandeira, 10'));
    assert.strictEqual(toolState.sendLocationPin, true);
    passed++;
    console.log('  ✅ executeLlmTool(send_location_pin) returns official address and flags pin');
  } catch (err) {
    failed++;
    console.error(`  ❌ executeLlmTool(send_location_pin): ${err.message}`);
  }

  try {
    const toolState = { sendLocationPin: false, quoteGenerated: false, availabilityChecked: false, available: false, handoffTriggered: false };
    const hoRes = await executeLlmTool('handoff_to_human', { reason: 'teste_hybrid' }, { phoneNumber: phone, pushName: 'Teste', toolState });
    assert.strictEqual(hoRes.ok, true);
    assert.strictEqual(toolState.handoffTriggered, true);
    assert.strictEqual(handoff.shouldSilence(phone), true);
    passed++;
    console.log('  ✅ executeLlmTool(handoff_to_human) silences AI and flags handoff');
  } catch (err) {
    failed++;
    console.error(`  ❌ executeLlmTool(handoff_to_human): ${err.message}`);
  }

  context.clearHistory(phone);
  handoff.clearHandoff(phone);

  console.log(`\nResultados: ${passed} passaram, ${failed} falharam\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
