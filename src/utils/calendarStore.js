const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'calendar-holds.json');

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function defaultData() {
  return { holds: [], plannedMoves: [] };
}

function readStore() {
  try {
    if (!fs.existsSync(STORE_FILE)) return defaultData();
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
    return {
      holds: Array.isArray(parsed?.holds) ? parsed.holds : [],
      plannedMoves: Array.isArray(parsed?.plannedMoves) ? parsed.plannedMoves : [],
    };
  } catch {
    return defaultData();
  }
}

function writeStore(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, STORE_FILE);
}

function isValidIsoDate(str) {
  if (!ISO_DATE_RE.test(String(str || ''))) return false;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

function diffDays(startIso, endIso) {
  const a = new Date(`${startIso}T00:00:00Z`);
  const b = new Date(`${endIso}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function listHolds() {
  return readStore().holds;
}

function listPlannedMoves() {
  return readStore().plannedMoves;
}

function createHold(input = {}) {
  const kind = input.kind === 'bloqueio' ? 'bloqueio' : 'pre_reserva';
  const placeId = String(input.placeId || '').trim();
  const checkIn = String(input.checkIn || '').trim();
  const checkOut = String(input.checkOut || '').trim();

  if (!placeId) throw new Error('Suíte (placeId) é obrigatória');
  if (!isValidIsoDate(checkIn) || !isValidIsoDate(checkOut) || checkOut <= checkIn) {
    throw new Error('Datas inválidas: check-out deve ser posterior ao check-in');
  }

  const now = new Date().toISOString();
  const hold = {
    id: `hold_${crypto.randomBytes(5).toString('hex')}`,
    kind,
    placeId,
    roomTitle: String(input.roomTitle || '').trim().slice(0, 80),
    checkIn,
    checkOut,
    nights: diffDays(checkIn, checkOut),
    guestName: String(input.guestName || (kind === 'bloqueio' ? 'Bloqueio local' : 'Pré-reserva')).trim().slice(0, 100),
    phone: String(input.phone || '').replace(/[^\d+()\s-]/g, '').trim().slice(0, 30),
    adults: Math.max(1, Math.min(20, parseInt(input.adults, 10) || 2)),
    children: Math.max(0, Math.min(15, parseInt(input.children, 10) || 0)),
    totalEstimate: Number.isFinite(Number(input.totalEstimate)) ? Number(input.totalEstimate) : null,
    note: String(input.note || '').trim().slice(0, 500),
    source: 'local',
    createdAt: now,
    updatedAt: now,
  };

  const store = readStore();
  store.holds.push(hold);
  writeStore(store);
  return hold;
}

function updateHold(id, patch = {}) {
  const store = readStore();
  const idx = store.holds.findIndex((h) => h.id === id);
  if (idx === -1) return null;

  const cur = { ...store.holds[idx] };
  if (patch.kind === 'bloqueio' || patch.kind === 'pre_reserva') cur.kind = patch.kind;
  if (patch.placeId != null && String(patch.placeId).trim()) cur.placeId = String(patch.placeId).trim();
  if (patch.roomTitle != null) cur.roomTitle = String(patch.roomTitle).trim().slice(0, 80);

  const nextIn = patch.checkIn != null ? String(patch.checkIn).trim() : cur.checkIn;
  const nextOut = patch.checkOut != null ? String(patch.checkOut).trim() : cur.checkOut;
  if (!isValidIsoDate(nextIn) || !isValidIsoDate(nextOut) || nextOut <= nextIn) {
    throw new Error('Datas inválidas: check-out deve ser posterior ao check-in');
  }
  cur.checkIn = nextIn;
  cur.checkOut = nextOut;
  cur.nights = diffDays(nextIn, nextOut);

  if (patch.guestName != null) cur.guestName = String(patch.guestName).trim().slice(0, 100) || cur.guestName;
  if (patch.phone != null) cur.phone = String(patch.phone).replace(/[^\d+()\s-]/g, '').trim().slice(0, 30);
  if (patch.adults != null) cur.adults = Math.max(1, Math.min(20, parseInt(patch.adults, 10) || 2));
  if (patch.children != null) cur.children = Math.max(0, Math.min(15, parseInt(patch.children, 10) || 0));
  if (patch.totalEstimate !== undefined) {
    cur.totalEstimate = patch.totalEstimate === null ? null : (Number.isFinite(Number(patch.totalEstimate)) ? Number(patch.totalEstimate) : cur.totalEstimate);
  }
  if (patch.note != null) cur.note = String(patch.note).trim().slice(0, 500);
  cur.updatedAt = new Date().toISOString();

  store.holds[idx] = cur;
  writeStore(store);
  return cur;
}

function deleteHold(id) {
  const store = readStore();
  const before = store.holds.length;
  store.holds = store.holds.filter((h) => h.id !== id);
  if (store.holds.length === before) return false;
  writeStore(store);
  return true;
}

function upsertPlannedMove(input = {}) {
  const bookingId = String(input.bookingId || '').trim();
  const toPlaceId = String(input.toPlaceId || '').trim();
  const toCheckIn = String(input.toCheckIn || '').trim();
  const toCheckOut = String(input.toCheckOut || '').trim();

  if (!bookingId) throw new Error('bookingId é obrigatório');
  if (!toPlaceId) throw new Error('Suíte de destino é obrigatória');
  if (!isValidIsoDate(toCheckIn) || !isValidIsoDate(toCheckOut) || toCheckOut <= toCheckIn) {
    throw new Error('Datas de destino inválidas');
  }

  const store = readStore();
  const fromPlaceId = String(input.fromPlaceId || '').trim();
  const fromCheckIn = String(input.fromCheckIn || '').trim();
  const fromCheckOut = String(input.fromCheckOut || '').trim();

  // If moved back to its exact original position, remove the planned move
  if (fromPlaceId === toPlaceId && fromCheckIn === toCheckIn && fromCheckOut === toCheckOut) {
    store.plannedMoves = store.plannedMoves.filter((m) => m.bookingId !== bookingId);
    writeStore(store);
    return { removed: true, bookingId };
  }

  const now = new Date().toISOString();
  const move = {
    bookingId,
    searchableCode: String(input.searchableCode || '').trim().slice(0, 40),
    guestName: String(input.guestName || '').trim().slice(0, 100),
    fromPlaceId,
    fromRoomTitle: String(input.fromRoomTitle || '').trim().slice(0, 80),
    fromCheckIn,
    fromCheckOut,
    toPlaceId,
    toRoomTitle: String(input.toRoomTitle || '').trim().slice(0, 80),
    toCheckIn,
    toCheckOut,
    updatedAt: now,
  };

  const idx = store.plannedMoves.findIndex((m) => m.bookingId === bookingId);
  if (idx >= 0) {
    store.plannedMoves[idx] = { ...store.plannedMoves[idx], ...move };
  } else {
    store.plannedMoves.push({ ...move, createdAt: now });
  }
  writeStore(store);
  return { removed: false, move: store.plannedMoves.find((m) => m.bookingId === bookingId) };
}

function deletePlannedMove(bookingId) {
  const store = readStore();
  const before = store.plannedMoves.length;
  store.plannedMoves = store.plannedMoves.filter((m) => m.bookingId !== bookingId);
  if (store.plannedMoves.length === before) return false;
  writeStore(store);
  return true;
}

function clearPlannedMoves() {
  const store = readStore();
  const count = store.plannedMoves.length;
  store.plannedMoves = [];
  writeStore(store);
  return count;
}

module.exports = {
  listHolds,
  listPlannedMoves,
  createHold,
  updateHold,
  deleteHold,
  upsertPlannedMove,
  deletePlannedMove,
  clearPlannedMoves,
  isValidIsoDate,
  STORE_FILE,
};
