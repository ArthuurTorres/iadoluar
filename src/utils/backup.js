const fs = require('fs');
const path = require('path');
const { getDb } = require('./context');
const { info: logInfo, warn: logWarn } = require('./logger');

const BACKUP_DIR = path.join(__dirname, '..', '..', 'data', 'backups');
const MAX_BACKUPS = 7;

function todayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function listBackups() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR)
      .filter(f => /^conversations-\d{4}-\d{2}-\d{2}(?:-\d+)?\.db$/.test(f))
      .map(name => {
        const full = path.join(BACKUP_DIR, name);
        const stat = fs.statSync(full);
        return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

function pruneOldBackups() {
  try {
    const all = listBackups();
    if (all.length <= MAX_BACKUPS) return;
    for (const old of all.slice(MAX_BACKUPS)) {
      fs.unlinkSync(path.join(BACKUP_DIR, old.name));
    }
  } catch (err) {
    logWarn('[backup] Falha ao limpar backups antigos', { error: err.message });
  }
}

/**
 * Executa backup online seguro (WAL-safe) do conversations.db.
 */
async function runBackupNow(force = false) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const baseName = `conversations-${todayKey()}.db`;
  const destPath = path.join(BACKUP_DIR, baseName);

  if (!force && fs.existsSync(destPath)) {
    return { skipped: true, file: baseName };
  }

  const finalName = force && fs.existsSync(destPath)
    ? `conversations-${todayKey()}-${Date.now()}.db`
    : baseName;
  const finalPath = path.join(BACKUP_DIR, finalName);

  await getDb().backup(finalPath);
  pruneOldBackups();
  const stat = fs.statSync(finalPath);
  logInfo('[backup] Backup SQLite concluído', { file: finalName, sizeBytes: stat.size });
  return { skipped: false, file: finalName, sizeBytes: stat.size };
}

let backupTimer = null;

function startBackupScheduler() {
  if (backupTimer) return;
  // Executa 60s após subir (se o backup do dia ainda não existir) e verifica a cada 6h
  setTimeout(() => {
    runBackupNow(false).catch(err => logWarn('[backup] Falha no backup inicial', { error: err.message }));
  }, 60 * 1000).unref();

  backupTimer = setInterval(() => {
    runBackupNow(false).catch(err => logWarn('[backup] Falha no backup agendado', { error: err.message }));
  }, 6 * 60 * 60 * 1000);
  if (backupTimer.unref) backupTimer.unref();
}

module.exports = { runBackupNow, listBackups, startBackupScheduler, BACKUP_DIR };
