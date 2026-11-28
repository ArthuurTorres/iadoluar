const fs = require('fs');
const path = require('path');
const { getDb } = require('./context');
const { info: logInfo, warn: logWarn } = require('./logger');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const CHAT_MEDIA_DIR = path.join(DATA_DIR, 'chat-media');
const MAX_BACKUPS = 7;

function checkpointWal() {
  try {
    const res = getDb().pragma('wal_checkpoint(TRUNCATE)');
    logInfo('[backup] SQLite WAL checkpoint concluído', { result: res });
  } catch (err) {
    logWarn('[backup] Falha no WAL checkpoint', { error: err.message });
  }
}

function pruneDirByAge(dirPath, maxAgeDays) {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const name of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, name);
      try {
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {}
    }
    return removed;
  } catch {
    return 0;
  }
}

function pruneOldMedia() {
  const removedAvatars = pruneDirByAge(AVATARS_DIR, 14);
  const removedChat = pruneDirByAge(CHAT_MEDIA_DIR, 120);
  if (removedAvatars > 0 || removedChat > 0) {
    logInfo('[backup] Limpeza de mídia concluída', { removedAvatars, removedChat });
  }
}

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
  checkpointWal();
  pruneOldBackups();
  pruneOldMedia();
  const stat = fs.statSync(finalPath);
  logInfo('[backup] Backup SQLite concluído', { file: finalName, sizeBytes: stat.size });
  return { skipped: false, file: finalName, sizeBytes: stat.size };
}

let backupTimer = null;

function startBackupScheduler() {
  if (backupTimer) return;
  // Checkpoint inicial do WAL 15s após subir para evitar crescimento acumulado
  setTimeout(() => {
    checkpointWal();
    pruneOldMedia();
  }, 15 * 1000).unref();

  // Executa 60s após subir (se o backup do dia ainda não existir) e verifica a cada 6h
  setTimeout(() => {
    runBackupNow(false).catch(err => logWarn('[backup] Falha no backup inicial', { error: err.message }));
  }, 60 * 1000).unref();

  backupTimer = setInterval(() => {
    checkpointWal();
    pruneOldMedia();
    runBackupNow(false).catch(err => logWarn('[backup] Falha no backup agendado', { error: err.message }));
  }, 6 * 60 * 60 * 1000);
  if (backupTimer.unref) backupTimer.unref();
}

module.exports = { runBackupNow, listBackups, startBackupScheduler, checkpointWal, pruneOldMedia, BACKUP_DIR };
