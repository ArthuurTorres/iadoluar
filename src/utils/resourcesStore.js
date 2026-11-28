const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const RESOURCES_FILE = path.join(DATA_DIR, 'resources.json');
const AUDIO_DIR = path.join(DATA_DIR, 'resource-audio');

function starterData() {
  const now = new Date().toISOString();
  return {
    folders: [
      { id: 'fld_boasvindas', name: 'Boas-vindas', color: '#15803d', createdAt: now },
      { id: 'fld_pagamento', name: 'Pagamento & Pix', color: '#1d4ed8', createdAt: now },
      { id: 'fld_checkin', name: 'Localização & Check-in', color: '#b45309', createdAt: now },
    ],
    items: [
      {
        id: 'res_pix_50',
        folderId: 'fld_pagamento',
        kind: 'text',
        title: 'Sinal 50% via Pix',
        content: 'Para confirmar sua reserva, solicitamos um sinal de 50% via Pix. Assim que enviar o comprovante por aqui, já garantimos a sua suíte! ✨',
        audioFile: null,
        mimetype: null,
        durationSec: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'res_checkin_info',
        folderId: 'fld_checkin',
        kind: 'text',
        title: 'Horários de Check-in e Check-out',
        content: 'Nosso check-in é a partir das 14h e o check-out até as 12h. Estamos a 500m da Praia do Forte em Cabo Frio. Qualquer dúvida na chegada, pode chamar por aqui! 🏡',
        audioFile: null,
        mimetype: null,
        durationSec: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

function readStore() {
  try {
    if (!fs.existsSync(RESOURCES_FILE)) {
      const seed = starterData();
      writeStore(seed);
      return seed;
    }
    const parsed = JSON.parse(fs.readFileSync(RESOURCES_FILE, 'utf-8'));
    return {
      folders: Array.isArray(parsed?.folders) ? parsed.folders : [],
      items: Array.isArray(parsed?.items) ? parsed.items : [],
    };
  } catch {
    return starterData();
  }
}

function writeStore(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${RESOURCES_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, RESOURCES_FILE);
}

function getAll() {
  const store = readStore();
  return {
    folders: store.folders,
    items: store.items.map((it) => ({
      ...it,
      audioUrl: it.audioFile ? `/resource-audio/${it.audioFile}` : null,
    })),
  };
}

function createFolder({ name, color } = {}) {
  const cleanName = String(name || '').trim().slice(0, 60);
  if (!cleanName) throw new Error('Nome da pasta é obrigatório');
  const store = readStore();
  const folder = {
    id: `fld_${crypto.randomBytes(4).toString('hex')}`,
    name: cleanName,
    color: /^#[0-9a-f]{6}$/i.test(String(color || '')) ? String(color) : '#374151',
    createdAt: new Date().toISOString(),
  };
  store.folders.push(folder);
  writeStore(store);
  return folder;
}

function updateFolder(id, { name, color } = {}) {
  const store = readStore();
  const idx = store.folders.findIndex((f) => f.id === id);
  if (idx === -1) return null;
  if (name != null) {
    const cleanName = String(name).trim().slice(0, 60);
    if (!cleanName) throw new Error('Nome da pasta não pode ficar vazio');
    store.folders[idx].name = cleanName;
  }
  if (color && /^#[0-9a-f]{6}$/i.test(String(color))) {
    store.folders[idx].color = String(color);
  }
  writeStore(store);
  return store.folders[idx];
}

function deleteFolder(id) {
  const store = readStore();
  const before = store.folders.length;
  store.folders = store.folders.filter((f) => f.id !== id);
  if (store.folders.length === before) return false;
  store.items = store.items.map((it) => (it.folderId === id ? { ...it, folderId: null } : it));
  writeStore(store);
  return true;
}

function saveAudioBase64(base64, mimetype) {
  const cleanB64 = String(base64 || '').replace(/^data:[^,]+,/, '').trim();
  if (!cleanB64) throw new Error('Arquivo de áudio é obrigatório');
  const mime = String(mimetype || 'audio/ogg').toLowerCase();
  let ext = '.ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) ext = '.mp3';
  else if (mime.includes('wav')) ext = '.wav';
  else if (mime.includes('mp4') || mime.includes('m4a')) ext = '.m4a';
  else if (mime.includes('webm')) ext = '.webm';
  const fileName = `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${ext}`;
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  fs.writeFileSync(path.join(AUDIO_DIR, fileName), Buffer.from(cleanB64, 'base64'));
  return { fileName, mimetype: mime };
}

function createItem(input = {}) {
  const kind = input.kind === 'audio' ? 'audio' : 'text';
  const title = String(input.title || '').trim().slice(0, 100);
  if (!title) throw new Error('Título do recurso é obrigatório');

  const store = readStore();
  const folderId = input.folderId && store.folders.some((f) => f.id === input.folderId) ? input.folderId : null;
  const now = new Date().toISOString();

  let content = String(input.content || '').trim().slice(0, 3000);
  let audioFile = null;
  let mimetype = null;
  let durationSec = null;

  if (kind === 'text') {
    if (!content) throw new Error('Texto da mensagem é obrigatório');
  } else {
    const saved = saveAudioBase64(input.audioBase64, input.mimetype);
    audioFile = saved.fileName;
    mimetype = saved.mimetype;
    durationSec = Number.isFinite(Number(input.durationSec)) ? Math.round(Number(input.durationSec)) : null;
  }

  const item = {
    id: `res_${crypto.randomBytes(4).toString('hex')}`,
    folderId,
    kind,
    title,
    content,
    audioFile,
    mimetype,
    durationSec,
    createdAt: now,
    updatedAt: now,
  };

  store.items.unshift(item);
  writeStore(store);
  return { ...item, audioUrl: item.audioFile ? `/resource-audio/${item.audioFile}` : null };
}

function updateItem(id, patch = {}) {
  const store = readStore();
  const idx = store.items.findIndex((it) => it.id === id);
  if (idx === -1) return null;
  const cur = { ...store.items[idx] };

  if (patch.title != null) {
    const t = String(patch.title).trim().slice(0, 100);
    if (!t) throw new Error('Título não pode ficar vazio');
    cur.title = t;
  }
  if (patch.folderId !== undefined) {
    cur.folderId = patch.folderId && store.folders.some((f) => f.id === patch.folderId) ? patch.folderId : null;
  }
  if (patch.content != null) {
    cur.content = String(patch.content).trim().slice(0, 3000);
  }
  if (cur.kind === 'audio' && patch.audioBase64) {
    if (cur.audioFile) {
      try { fs.unlinkSync(path.join(AUDIO_DIR, cur.audioFile)); } catch {}
    }
    const saved = saveAudioBase64(patch.audioBase64, patch.mimetype);
    cur.audioFile = saved.fileName;
    cur.mimetype = saved.mimetype;
    if (patch.durationSec != null) cur.durationSec = Math.round(Number(patch.durationSec)) || null;
  }
  cur.updatedAt = new Date().toISOString();
  store.items[idx] = cur;
  writeStore(store);
  return { ...cur, audioUrl: cur.audioFile ? `/resource-audio/${cur.audioFile}` : null };
}

function deleteItem(id) {
  const store = readStore();
  const found = store.items.find((it) => it.id === id);
  if (!found) return false;
  if (found.audioFile) {
    try { fs.unlinkSync(path.join(AUDIO_DIR, found.audioFile)); } catch {}
  }
  store.items = store.items.filter((it) => it.id !== id);
  writeStore(store);
  return true;
}

function getItemById(id) {
  const store = readStore();
  return store.items.find((it) => it.id === id) || null;
}

function getAudioFilePath(fileName) {
  if (!fileName || !/^[a-z0-9._-]+$/i.test(fileName)) return null;
  const full = path.join(AUDIO_DIR, fileName);
  return fs.existsSync(full) ? full : null;
}

module.exports = {
  getAll,
  createFolder,
  updateFolder,
  deleteFolder,
  createItem,
  updateItem,
  deleteItem,
  getItemById,
  getAudioFilePath,
};
