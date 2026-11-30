/**
 * Testes para sincronização das anotações humanas nos leads com o Relatório IA (ai_incidents):
 * - extractHumanNoteContent ignora marcadores automáticos do sistema e preserva texto da equipe
 * - recordLeadNoteIncident cria report 'anotacao_equipe' com contexto (pushName + últimas msgs)
 * - Editar nota enquanto o report está aberto atualiza sem duplicar; após resolver, nova nota abre novo report
 * - listAiIncidents filtra por tipo ('anotacao_equipe' | 'auto') e status ('open' | 'resolved')
 * - Migration v20 (tag Ano Novo) e Migration v21 (backfill de notas existentes) executam sem erro
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// Fallback transparente para node:sqlite (Node 24+) caso better-sqlite3 não esteja compilado localmente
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

// Usa banco temporário isolado para nunca tocar em data/conversations.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ia-sdr-notes-test-'));
const tmpDbPath = path.join(tmpDir, 'test.db');

// Injeta DB_PATH isolado via cópia leve do módulo ou substituição de path.join no load de context.js
const origContextSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'context.js'), 'utf8');
const patchedSrc = origContextSrc.replace(
  "const DB_PATH = path.join(DATA_DIR, 'conversations.db');",
  `const DB_PATH = ${JSON.stringify(tmpDbPath)};`
);
assert.notStrictEqual(patchedSrc, origContextSrc, 'Falha ao isolar DB_PATH no teste');
const tmpContextFile = path.join(__dirname, '..', 'src', 'utils', 'context-test-tmp.js');
fs.writeFileSync(tmpContextFile, patchedSrc, 'utf8');

let ctx;
try {
  ctx = require(tmpContextFile);

  let passed = 0;
  function test(name, fn) {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  }

  console.log('\n📝 Testando contabilização de anotações dos leads no Relatório IA...\n');

  test('extractHumanNoteContent ignora linhas automáticas do sistema e mantém anotações humanas', () => {
    assert.strictEqual(ctx.extractHumanNoteContent(''), '');
    assert.strictEqual(ctx.extractHumanNoteContent('[Revisão IA · loop_detectado] IA repetiu resposta.'), '');
    assert.strictEqual(ctx.extractHumanNoteContent('[Carnaval 2027] Interesse no período de Carnaval (lotado)'), '');
    assert.strictEqual(ctx.extractHumanNoteContent('[Réveillon 2026/2027] Interesse no período de Réveillon (lotado)'), '');
    assert.strictEqual(
      ctx.extractHumanNoteContent('[Revisão IA · loop_detectado] loop\nBug: IA falou em espanhol do nada\nVerificar trava de DDI'),
      'Bug: IA falou em espanhol do nada\nVerificar trava de DDI'
    );
  });

  test('Migration v20 cria tag padrão "Ano Novo" e applyAnoNovoTag aplica no lead', () => {
    const phone = '5521999900100';
    ctx.appendMessage(phone, 'user', 'Tem vaga no Réveillon?');
    const tag = ctx.applyAnoNovoTag(phone);
    assert.ok(tag && tag.name === 'Ano Novo', `Esperava tag Ano Novo, veio: ${JSON.stringify(tag)}`);
    const leadTags = ctx.getConversationTags(phone);
    assert.ok(leadTags.some(t => t.name === 'Ano Novo'));
  });

  test('recordLeadNoteIncident cria report "anotacao_equipe" com pushName e últimas mensagens', () => {
    const phone = '5524993012918';
    ctx.setPushName(phone, 'Ana Lígia Henriques');
    ctx.appendMessage(phone, 'user', '10 anos e 3');
    ctx.appendMessage(phone, 'assistant', '¡Hola! ¿Preferís seguir en español?');

    ctx.setConversationNotes(phone, 'Bug: IA começou a falar em espanhol do nada quando cliente mandou idade das crianças.');
    const inc = ctx.recordLeadNoteIncident(
      phone,
      'Bug: IA começou a falar em espanhol do nada quando cliente mandou idade das crianças.',
      { prevNotes: '' }
    );
    assert.ok(inc && inc.id && inc.action === 'created');

    const openNotes = ctx.listAiIncidents('open', 50, 'anotacao_equipe');
    assert.strictEqual(openNotes.length, 1);
    assert.strictEqual(openNotes[0].phoneNumber, phone);
    assert.strictEqual(openNotes[0].pushName, 'Ana Lígia Henriques');
    assert.strictEqual(openNotes[0].incidentType, 'anotacao_equipe');
    assert.ok(/espanhol do nada/i.test(openNotes[0].reason));
    assert.strictEqual(openNotes[0].userMessage, '10 anos e 3');
    assert.ok(/¡Hola!/.test(openNotes[0].aiReply));
  });

  test('Salvar sem mudança não duplica; editar enquanto aberto atualiza o mesmo report; após resolver, nova anotação cria novo report', () => {
    const phone = '5524993012918';
    const note1 = 'Bug: IA começou a falar em espanhol do nada quando cliente mandou idade das crianças.';
    // Mesma nota sem mudança -> retorna null
    assert.strictEqual(ctx.recordLeadNoteIncident(phone, note1, { prevNotes: note1 }), null);

    // Edição enquanto aberto -> atualiza o mesmo id
    const note2 = note1 + '\nConfirmado: número é +55 (DDD 24).';
    const upd = ctx.recordLeadNoteIncident(phone, note2, { prevNotes: note1 });
    assert.strictEqual(upd.action, 'updated');
    assert.strictEqual(ctx.listAiIncidents('open', 50, 'anotacao_equipe').length, 1);
    assert.ok(/DDD 24/.test(ctx.listAiIncidents('open', 50, 'anotacao_equipe')[0].reason));

    // Marca como resolvido e adiciona nova anotação -> abre novo report
    assert.strictEqual(ctx.resolveAiIncident(upd.id, true), true);
    assert.strictEqual(ctx.listAiIncidents('open', 50, 'anotacao_equipe').length, 0);

    const note3 = note2 + '\nOutro ajuste: não enviou pin da localização.';
    const created2 = ctx.recordLeadNoteIncident(phone, note3, { prevNotes: note2 });
    assert.strictEqual(created2.action, 'created');
    assert.notStrictEqual(created2.id, upd.id);
    assert.strictEqual(ctx.listAiIncidents('open', 50, 'anotacao_equipe').length, 1);
    assert.strictEqual(ctx.listAiIncidents('resolved', 50, 'anotacao_equipe').length, 1);
  });

  test('Filtro typeFilter separa "anotacao_equipe" de incidentes automáticos ("auto")', () => {
    ctx.recordAiIncident({
      phoneNumber: '5521964358268',
      incidentType: 'loop_detectado',
      reason: 'IA tentou repetir resposta.',
      userMessage: 'Olá!',
      aiReply: 'Você já conhece nossa região?',
    });
    const allOpen = ctx.listAiIncidents('open', 50);
    const notesOnly = ctx.listAiIncidents('open', 50, 'anotacao_equipe');
    const autoOnly = ctx.listAiIncidents('open', 50, 'auto');
    assert.strictEqual(allOpen.length, 2);
    assert.strictEqual(notesOnly.length, 1);
    assert.strictEqual(autoOnly.length, 1);
    assert.strictEqual(autoOnly[0].incidentType, 'loop_detectado');
  });

  console.log(`\n🎉 ${passed}/${passed} testes de anotações no Relatório IA passaram!\n`);
} finally {
  try { fs.unlinkSync(tmpContextFile); } catch (_) {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
}
