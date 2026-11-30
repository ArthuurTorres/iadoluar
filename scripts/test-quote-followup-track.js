/**
 * Testes das duas trilhas paralelas de recuperação:
 * 1) Tentativa de Contato (novo/qualificacao -> tentativa_contato -> 3x tentativas -> sem_contato)
 * 2) Follow-up de Cotação (cotacao -> PERMANECE em cotacao nas 3x tentativas -> sem_retorno_cotacao)
 * 3) Resposta do hóspede em sem_retorno_cotacao reseta contador e retoma fluxo automático
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let hasBetterSqlite = true;
try {
  require.resolve('better-sqlite3');
} catch (_) {
  hasBetterSqlite = false;
}

if (!hasBetterSqlite) {
  const { DatabaseSync } = require('node:sqlite');
  class BetterSqliteCompat {
    constructor(dbPath) {
      this._db = new DatabaseSync(dbPath);
    }
    pragma(sql) {
      try { this._db.exec(`PRAGMA ${sql}`); } catch (_) {}
    }
    exec(sql) {
      return this._db.exec(sql);
    }
    prepare(sql) {
      const stmt = this._db.prepare(sql);
      return {
        run: (...args) => stmt.run(...args),
        get: (...args) => stmt.get(...args),
        all: (...args) => stmt.all(...args),
      };
    }
    transaction(fn) {
      return (...args) => {
        this._db.exec('BEGIN');
        try {
          const out = fn(...args);
          this._db.exec('COMMIT');
          return out;
        } catch (err) {
          this._db.exec('ROLLBACK');
          throw err;
        }
      };
    }
    close() {
      this._db.close();
    }
  }
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'better-sqlite3') return BetterSqliteCompat;
    return origLoad.apply(this, arguments);
  };
}

// Banco temporário isolado para nunca tocar em data/conversations.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ia-sdr-quote-fu-test-'));
const tmpDbPath = path.join(tmpDir, 'test.db');

const origContextSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'context.js'), 'utf8');
const patchedSrc = origContextSrc.replace(
  "const DB_PATH = path.join(DATA_DIR, 'conversations.db');",
  `const DB_PATH = ${JSON.stringify(tmpDbPath)};`
);
assert.notStrictEqual(patchedSrc, origContextSrc, 'Falha ao isolar DB_PATH no teste');
const tmpContextFile = path.join(__dirname, '..', 'src', 'utils', 'context-quote-fu-tmp.js');
fs.writeFileSync(tmpContextFile, patchedSrc, 'utf8');

let ctx;
const sentMessages = [];
const handoffsTriggered = [];

function setAllMessageTimes(db, phone, isoDate) {
  db.prepare('UPDATE conversations SET timestamp = ?, created_at = ? WHERE phone_number = ?').run(isoDate, isoDate, phone);
}

function setFollowupTime(db, phone, isoDate) {
  db.prepare('UPDATE conversation_state SET followup_sent_at = ? WHERE phone_number = ?').run(isoDate, phone);
}

async function run() {
  try {
    ctx = require(tmpContextFile);

    // Injeta mocks para carregar followup.js apontando para o context isolado
    const origLoad = Module._load;
    const mockSettings = {
      reactivationEnabled: true,
      reactivationSendMessages: true,
      reactivationUseAi: false,
      reactivationInactivityHours: 1,
      reactivationRetryHours: 24,
      reactivationMaxAttempts: 3,
      reactivationStartHour: 0,
      reactivationEndHour: 24,
      reactivationDays: [0, 1, 2, 3, 4, 5, 6],
      reactivationSourceStages: ['novo', 'qualificacao', 'cotacao'],
      reactivationExcludedTags: [],
      reactivationExhaustedStage: 'sem_contato',
      reactivationQuoteExhaustedStage: 'sem_retorno_cotacao',
      reactivationExhaustedTag: '',
      reactivationMessage1: 'Oi{nome}, tudo bem? Ainda podemos te ajudar?',
      reactivationMessage2: 'Oi{nome}, segunda tentativa de contato.',
      reactivationMessage3: 'Oi{nome}, terceira e última tentativa de contato.',
      reactivationQuoteMessage1: 'Oi{nome}, viu o orçamento da {suite}?',
      reactivationQuoteMessage2: 'Oi{nome}, segunda msg de follow-up da {suite}.',
      reactivationQuoteMessage3: 'Oi{nome}, última msg sobre a cotação da {suite}.',
    };

    const patchedLoad = function (request, parent, isMain) {
      if (parent && parent.filename && parent.filename.endsWith(path.join('src', 'utils', 'followup.js'))) {
        if (request === './context') return ctx;
        if (request === './settings') return { getSettings: () => ({ ...mockSettings }) };
        if (request === './handoff') {
          return {
            shouldSilence: () => false,
            triggerHandoff: (phone, reason) => { handoffsTriggered.push({ phone, reason }); },
          };
        }
        if (request === './switch') return { isEnabled: () => true };
        if (request === '../adapters/evolution') {
          return {
            sendText: async (phone, text) => {
              sentMessages.push({ phone, text });
              return { success: true };
            },
          };
        }
        if (request === './aiSummary') {
          return { generateContextualReactivationMessage: async () => null };
        }
      }
      return origLoad.apply(this, arguments);
    };
    Module._load = patchedLoad;

    const followupPath = path.join(__dirname, '..', 'src', 'utils', 'followup.js');
    delete require.cache[require.resolve(followupPath)];
    const { runReactivationCycle } = require(followupPath);
    Module._load = origLoad;

    const db = ctx.getDb();
    let passed = 0;

    async function test(name, fn) {
      await fn();
      passed++;
      console.log(`  ✅ ${name}`);
    }

    console.log('\n🔄 Testando trilhas paralelas (Tentativa de Contato vs Follow-up de Cotação)...\n');

    await test('KANBAN_STAGES e getKanbanAndKpis incluem a nova coluna sem_retorno_cotacao', () => {
      assert.ok(ctx.KANBAN_STAGES.includes('sem_retorno_cotacao'), 'sem_retorno_cotacao deve estar em KANBAN_STAGES');
      const kb = ctx.getKanbanAndKpis(new Set());
      assert.strictEqual(kb.kpis.stageCounts.sem_retorno_cotacao, 0);
      assert.strictEqual(kb.kpis.stageValues.sem_retorno_cotacao, 0);
    });

    await test('Lead em Cotação Enviada recebe 3x follow-ups PERMANECENDO na coluna cotacao e após 3x vai para sem_retorno_cotacao', async () => {
      const phone = '5522999110001';
      ctx.setPushName(phone, 'Carla Cotação');
      ctx.appendMessage(phone, 'user', 'Quero cotação de 10 a 12 de novembro para 2 adultos');
      ctx.appendMessage(phone, 'assistant', 'Segue o orçamento da Suíte Peró: R$ 800,00');
      ctx.updateState(phone, {
        checkIn: '2026-11-10',
        checkOut: '2026-11-12',
        adults: 2,
        selectedRoom: 'Peró',
        quotePresented: true,
        lastQuote: { result: { ok: true, total: 800, nights: 2 } },
      });

      // Simula 2h de inatividade após a cotação
      const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
      setAllMessageTimes(db, phone, twoHoursAgo);

      // Ciclo 1 -> Tentativa 1/3 (permanece em cotacao)
      const r1 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r1.sent, 1, `Esperava 1 envio no ciclo 1, veio ${JSON.stringify(r1)}`);
      assert.strictEqual(r1.movedToAttempt, 0, 'Lead de cotação NÃO pode ser movido para tentativa_contato');
      let st = ctx.getState(phone);
      let derived = ctx.deriveKanbanStage(st, false);
      assert.strictEqual(derived.stage, 'cotacao', `Lead deve permanecer em cotacao, mas está em ${derived.stage}`);
      assert.strictEqual(st.followupAttempts, 1);

      // Verifica que aparece em listContactAttemptLeads com track='quote' e staysInStage=true
      const activeList = ctx.listContactAttemptLeads();
      const entry = activeList.find((l) => l.phone_number === phone);
      assert.ok(entry, 'Lead de cotação em follow-up deve aparecer em listContactAttemptLeads');
      assert.strictEqual(entry.track, 'quote');
      assert.strictEqual(entry.staysInStage, true);
      assert.strictEqual(entry.kanbanStage, 'cotacao');
      assert.strictEqual(entry.attempts, 1);

      // Avança 25h -> Ciclo 2 -> Tentativa 2/3 (permanece em cotacao)
      const past25h = new Date(Date.now() - 25 * 3600000).toISOString();
      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      const r2 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r2.sent, 1);
      st = ctx.getState(phone);
      assert.strictEqual(ctx.deriveKanbanStage(st, false).stage, 'cotacao');
      assert.strictEqual(st.followupAttempts, 2);

      // Avança 25h -> Ciclo 3 -> Tentativa 3/3 (permanece em cotacao)
      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      const r3 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r3.sent, 1);
      st = ctx.getState(phone);
      assert.strictEqual(ctx.deriveKanbanStage(st, false).stage, 'cotacao');
      assert.strictEqual(st.followupAttempts, 3);

      // Verifica no Kanban que o card está em 'cotacao' com followupAttempts=3
      const kbBefore = ctx.getKanbanAndKpis(new Set());
      const cardBefore = kbBefore.items.find((i) => i.phone_number === phone);
      assert.strictEqual(cardBefore.kanbanStage, 'cotacao');
      assert.strictEqual(cardBefore.followupAttempts, 3);

      // Avança 25h após a 3ª tentativa -> Ciclo 4 -> esgotado -> move para sem_retorno_cotacao
      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      const r4 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r4.movedToQuoteExhausted, 1);
      assert.strictEqual(r4.movedToNoContact, 0);
      assert.strictEqual(r4.sent, 0);
      st = ctx.getState(phone);
      assert.strictEqual(st.kanbanStage, 'sem_retorno_cotacao');
      assert.ok(
        handoffsTriggered.some((h) => h.phone === phone && h.reason === 'reactivation_sem_retorno_cotacao'),
        'Deve pausar IA ao mover para sem_retorno_cotacao'
      );

      // Verifica histórico de reativação
      const hist = ctx.getReactivationHistory(phone, 10);
      const attemptsSent = hist.filter((h) => h.event_type === 'attempt_sent');
      assert.strictEqual(attemptsSent.length, 3, 'Deve registrar exatamente 3 eventos attempt_sent');
      assert.ok(attemptsSent.every((h) => h.from_stage === 'cotacao' && h.to_stage === 'cotacao'));
      assert.ok(hist.some((h) => h.event_type === 'exhausted' && h.to_stage === 'sem_retorno_cotacao'));
    });

    await test('Lead em Novo Lead / Qualificação continua na trilha Tentativa de Contato -> 3x -> sem_contato', async () => {
      const phone = '5522999110002';
      ctx.setPushName(phone, 'Marcos Qualificação');
      ctx.appendMessage(phone, 'user', 'Oi, queria saber valores');
      ctx.appendMessage(phone, 'assistant', 'Claro! Para quais datas você planeja viajar?');
      ctx.updateState(phone, { adults: 2 });

      const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
      setAllMessageTimes(db, phone, twoHoursAgo);

      // Ciclo 1 -> move para tentativa_contato + envia 1/3
      const r1 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r1.movedToAttempt, 1);
      assert.strictEqual(r1.sent, 1);
      let st = ctx.getState(phone);
      assert.strictEqual(st.kanbanStage, 'tentativa_contato');
      assert.strictEqual(st.followupAttempts, 1);

      // Ciclo 2 e 3
      const past25h = new Date(Date.now() - 25 * 3600000).toISOString();
      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      await runReactivationCycle({ dryRun: false });
      assert.strictEqual(ctx.getState(phone).followupAttempts, 2);

      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      await runReactivationCycle({ dryRun: false });
      assert.strictEqual(ctx.getState(phone).followupAttempts, 3);

      // Ciclo 4 -> esgotado -> move para sem_contato
      setFollowupTime(db, phone, past25h);
      setAllMessageTimes(db, phone, past25h);
      const r4 = await runReactivationCycle({ dryRun: false });
      assert.strictEqual(r4.movedToNoContact, 1);
      assert.strictEqual(r4.movedToQuoteExhausted, 0);
      assert.strictEqual(ctx.getState(phone).kanbanStage, 'sem_contato');
    });

    await test('Quando o hóspede em sem_retorno_cotacao volta a responder, zera contador e sai da coluna', () => {
      const phone = '5522999110001';
      assert.strictEqual(ctx.getState(phone).kanbanStage, 'sem_retorno_cotacao');
      ctx.appendMessage(phone, 'user', 'Oi! Desculpa a demora, quero fechar sim!');
      const st = ctx.getState(phone);
      assert.strictEqual(st.kanbanStage, null, 'kanbanStage deve voltar para modo automático (null)');
      assert.strictEqual(st.followupAttempts, 0, 'Contador de follow-up deve zerar quando cliente responde');
      assert.strictEqual(ctx.deriveKanbanStage(st, false).stage, 'cotacao', 'Como já tem cotação, volta automaticamente para cotacao');
    });

    console.log(`\n🎉 ${passed} testes de follow-up de cotação passaram!\n`);
  } finally {
    try { if (ctx && ctx.getDb) ctx.getDb().close(); } catch (_) {}
    try { fs.unlinkSync(tmpContextFile); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error('❌ Falha no teste de follow-up de cotação:', err);
  process.exit(1);
});
