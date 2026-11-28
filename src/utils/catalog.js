const fs = require('fs');
const path = require('path');
const { ROOM_CATALOG } = require('../orchestrator/journey');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const IMAGES_DIR = path.join(DATA_DIR, 'catalog-images');

function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function defaultCatalog() {
  return ROOM_CATALOG.map((r) => ({
    id: slugify(r.name),
    name: r.name,
    capacity: r.capacity,
    link: r.link,
    description: `Suíte ${r.name} (até ${r.capacity} pessoas) — ar-condicionado, TV e frigobar. A 500m da Praia do Forte.`,
    imageFile: null,
  }));
}

function readStoredCatalog() {
  try {
    if (!fs.existsSync(CATALOG_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getCatalog() {
  const defaults = defaultCatalog();
  const stored = readStoredCatalog();
  if (!stored) return defaults;

  const byId = new Map(stored.map(it => [it.id || slugify(it.name), it]));
  return defaults.map(def => {
    const custom = byId.get(def.id);
    if (!custom) return def;
    return {
      ...def,
      name: custom.name || def.name,
      capacity: Number(custom.capacity) || def.capacity,
      link: custom.link || def.link,
      description: typeof custom.description === 'string' && custom.description.trim() ? custom.description.trim() : def.description,
      imageFile: custom.imageFile || null,
    };
  });
}

function saveCatalog(items) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(items, null, 2), 'utf-8');
}

function updateCatalogItem(idOrName, patch = {}) {
  const targetId = slugify(idOrName);
  const items = getCatalog();
  const idx = items.findIndex(i => i.id === targetId || slugify(i.name) === targetId);
  if (idx === -1) return null;

  const cur = items[idx];
  if (typeof patch.description === 'string') cur.description = patch.description.trim().slice(0, 500);
  if (typeof patch.link === 'string' && patch.link.trim()) cur.link = patch.link.trim().slice(0, 300);
  if (patch.capacity != null && Number.isFinite(Number(patch.capacity))) {
    cur.capacity = Math.max(1, Math.min(20, Math.round(Number(patch.capacity))));
  }

  if (patch.imageBase64) {
    const cleanB64 = String(patch.imageBase64).replace(/^data:[^;]+;base64,/, '').trim();
    if (cleanB64) {
      const mime = String(patch.imageMime || 'image/jpeg').toLowerCase();
      const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : 'jpg');
      const fileName = `${cur.id}.${ext}`;
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      fs.writeFileSync(path.join(IMAGES_DIR, fileName), Buffer.from(cleanB64, 'base64'));
      cur.imageFile = fileName;
    }
  }

  items[idx] = cur;
  saveCatalog(items);
  return cur;
}

function getCatalogImagePath(fileName) {
  if (!fileName || !/^[a-z0-9-]+\.(?:jpg|jpeg|png|webp)$/i.test(fileName)) return null;
  const full = path.join(IMAGES_DIR, fileName);
  return fs.existsSync(full) ? full : null;
}

module.exports = { getCatalog, updateCatalogItem, getCatalogImagePath, slugify, IMAGES_DIR };
