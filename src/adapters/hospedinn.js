const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { error: logError } = require('../utils/logger');

const LOGS_DIR = path.join(__dirname, '..', '..', 'logs');
const HOSPEDINN_LOG_FILE = path.join(LOGS_DIR, 'hospedinn.log');

// Token cache
let cachedToken = null;
let cachedScope = null;
let tokenExpiresAt = 0;

// Short-lived calendar cache (45s) to keep UI snappy
const calendarCache = new Map();
const CALENDAR_CACHE_TTL_MS = 45 * 1000;

function ensureLogsDir() {
  if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  }
}

function logHospedinnError(message, context) {
  ensureLogsDir();
  const timestamp = new Date().toISOString();
  let ctx = '';
  if (context) {
    try {
      // Sanitize sensitive data
      const str = typeof context === 'string' ? context : JSON.stringify(context);
      ctx = ' ' + str
        .replace(/(\d{2})\d+(\d{4})/g, '$1*****$2')
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer ***REDACTED***')
        .replace(/(client_secret|token)["']?\s*[:=]\s*["']?[A-Za-z0-9\-._~+/]+/gi, '$1=***REDACTED***');
    } catch {
      ctx = '';
    }
  }
  const line = `[${timestamp}] ${message}${ctx}\n`;
  try {
    fs.appendFileSync(HOSPEDINN_LOG_FILE, line, 'utf-8');
  } catch {
    console.error('[hospedinn] Failed to write log:', line);
  }
}

/**
 * Get OAuth2 access token using client_credentials grant.
 * Caches token in memory; renews when expired (with 60s margin).
 */
async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt) {
    return cachedToken;
  }

  const clientId = process.env.HOSPEDINN_CLIENT_ID;
  const clientSecret = process.env.HOSPEDINN_CLIENT_SECRET;
  const authUrl = process.env.HOSPEDINN_AUTH_URL || 'https://pms.hospedin.com/oauth/token';

  if (!clientId || !clientSecret) {
    const msg = 'HOSPEDINN_CLIENT_ID or HOSPEDINN_CLIENT_SECRET not configured';
    logHospedinnError(msg);
    logError(msg);
    return null;
  }

  try {
    const params = new URLSearchParams();
    params.append('grant_type', 'client_credentials');
    params.append('client_id', clientId);
    params.append('client_secret', clientSecret);

    const response = await axios.post(authUrl, params.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15000,
    });

    const data = response.data;
    if (!data.access_token) {
      const msg = 'HospedInn auth response missing access_token';
      logHospedinnError(msg, data);
      logError(msg);
      return null;
    }

    cachedToken = data.access_token;
    cachedScope = data.scope || 'read';
    // expires_in is in seconds; renew 60s before actual expiry
    const expiresInMs = (data.expires_in || 3600) * 1000;
    tokenExpiresAt = now + expiresInMs - 60000;

    return cachedToken;
  } catch (err) {
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
      : err.message;
    logHospedinnError(`getAccessToken failed: ${detail}`);
    logError(`HospedInn getAccessToken failed: ${detail}`);
    return null;
  }
}

/**
 * Generate array of dates between checkIn (inclusive) and checkOut (exclusive).
 */
function getDateRange(checkIn, checkOut) {
  const dates = [];
  const current = new Date(checkIn + 'T00:00:00');
  const end = new Date(checkOut + 'T00:00:00');
  while (current < end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setDate(current.getDate() + 1);
  }
  return dates;
}

/**
 * Check room availability for a date range.
 * Cross-references /availabilities (real availability per date) with /rooms (names).
 * @param {string} checkIn - YYYY-MM-DD
 * @param {string} checkOut - YYYY-MM-DD
 * @param {number} [guests] - Total number of guests (adults + children)
 * @returns {{ available: boolean|null, nights: Array, roomCount?: number, availableRooms?: string[], error?: string }}
 */
async function checkAvailability(checkIn, checkOut, guests) {
  const token = await getAccessToken();
  if (!token) {
    return { available: null, nights: [], error: 'Não foi possível autenticar no sistema de reservas.' };
  }

  const baseUrl = process.env.HOSPEDINN_BASE_URL || 'https://pms.hospedin.com';
  const apiHeaders = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

  try {
    // Step 1: Get real availability per place_type_id per date
    const availParams = { check_in: checkIn, check_out: checkOut };
    if (guests && Number.isInteger(guests) && guests > 0) {
      availParams.guests = guests;
    }

    const availResponse = await axios.get(`${baseUrl}/api/v3/availabilities`, {
      params: availParams,
      headers: apiHeaders,
      timeout: 15000,
    });

    const availData = availResponse.data?.data || [];
    const requiredDates = getDateRange(checkIn, checkOut);

    // Group availability by place_type_id: count how many dates have availability > 0
    const typeAvailability = {};
    for (const entry of availData) {
      const attrs = entry.attributes || entry;
      const typeId = String(attrs.place_type_id);
      if (!typeAvailability[typeId]) {
        typeAvailability[typeId] = { totalDates: 0, availableDates: 0 };
      }
      typeAvailability[typeId].totalDates += 1;
      if ((attrs.availability || 0) > 0) {
        typeAvailability[typeId].availableDates += 1;
      }
    }

    // Only keep place_type_ids that have availability > 0 on ALL required dates
    const availableTypeIds = Object.entries(typeAvailability)
      .filter(([_, counts]) => counts.availableDates >= requiredDates.length)
      .map(([typeId]) => typeId);

    if (availableTypeIds.length === 0) {
      return { available: false, nights: [], roomCount: 0, availableRooms: [] };
    }

    // Step 2: Get all rooms and filter by available place_type_ids
    const roomsResponse = await axios.get(`${baseUrl}/api/v3/rooms`, {
      headers: apiHeaders,
      timeout: 15000,
    });

    const roomsData = roomsResponse.data?.data || roomsResponse.data || [];
    const availableRooms = [];

    for (const room of roomsData) {
      const attrs = room.attributes || room;
      const typeId = String(attrs.place_type_id);
      if (availableTypeIds.includes(typeId)) {
        const name = attrs.title || attrs.name || attrs.room_name || null;
        if (name) availableRooms.push(name);
      }
    }

    const roomCount = availableRooms.length;

    return { available: roomCount > 0, nights: [], roomCount, availableRooms };
  } catch (err) {
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
      : err.message;
    logHospedinnError(`checkAvailability failed (${checkIn} → ${checkOut}): ${detail}`);
    logError(`HospedInn checkAvailability failed: ${detail}`);
    return { available: null, nights: [], error: 'Erro ao consultar disponibilidade. Tente novamente em instantes.' };
  }
}

/**
 * Get room types from HospedInn.
 * @returns {Array} Array of room type objects, or empty array on error.
 */
async function getRoomTypes() {
  const token = await getAccessToken();
  if (!token) {
    logError('HospedInn getRoomTypes: no token');
    return [];
  }

  const baseUrl = process.env.HOSPEDINN_BASE_URL || 'https://pms.hospedin.com';

  try {
    const response = await axios.get(`${baseUrl}/api/v3/room_types`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      timeout: 15000,
    });

    const data = response.data;

    // Handle JSON:API or plain array
    if (Array.isArray(data?.data)) {
      return data.data.map((item) => item.attributes || item);
    }
    if (Array.isArray(data)) {
      return data;
    }

    return [];
  } catch (err) {
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
      : err.message;
    logHospedinnError(`getRoomTypes failed: ${detail}`);
    logError(`HospedInn getRoomTypes failed: ${detail}`);
    return [];
  }
}

function extractIsoDate(val) {
  if (!val) return null;
  const s = String(val).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function diffDays(startIso, endIso) {
  const a = new Date(`${startIso}T00:00:00Z`);
  const b = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function extractRoomNumber(title) {
  const m = String(title || '').match(/\b0*(\d{1,2})\b/);
  return m ? parseInt(m[1], 10) : 999;
}

function normalizeNameForMatch(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Fetch rooms, room types, daily availability, and bookings for a calendar window.
 * @param {{ startDate: string, endDate: string, includeCanceled?: boolean, forceRefresh?: boolean }} opts
 */
async function getCalendarData({ startDate, endDate, includeCanceled = false, forceRefresh = false } = {}) {
  const cacheKey = `${startDate}|${endDate}|${includeCanceled ? '1' : '0'}`;
  const cached = calendarCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
    return { ...cached.payload, fromCache: true };
  }

  const token = await getAccessToken();
  if (!token) {
    return {
      ok: false,
      error: 'Credenciais do Hospedin não configuradas ou falha na autenticação OAuth2.',
      scope: cachedScope,
      startDate,
      endDate,
      syncedAt: new Date().toISOString(),
      rooms: [],
      bookings: [],
      availabilities: {},
    };
  }

  const baseUrl = process.env.HOSPEDINN_BASE_URL || 'https://pms.hospedin.com';
  const apiHeaders = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

  try {
    // 1. Rooms & room types in parallel
    const [roomsRes, typesRes] = await Promise.all([
      axios.get(`${baseUrl}/api/v3/rooms`, { headers: apiHeaders, timeout: 15000 }),
      axios.get(`${baseUrl}/api/v3/room_types`, { headers: apiHeaders, timeout: 15000 }),
    ]);

    const rawRooms = roomsRes.data?.data || roomsRes.data || [];
    const rawTypes = typesRes.data?.data || typesRes.data || [];

    const typeById = new Map();
    for (const item of rawTypes) {
      const attrs = item.attributes || item;
      const id = String(item.id || attrs.id || '');
      if (id) typeById.set(id, { id, ...attrs });
    }

    // Match catalog capacity when available
    let catalogItems = [];
    try {
      const { getCatalog } = require('../utils/catalog');
      catalogItems = getCatalog();
    } catch {
      catalogItems = [];
    }

    const rooms = rawRooms
      .map((item) => {
        const attrs = item.attributes || item;
        const id = String(item.id || attrs.id || '');
        const placeTypeId = String(attrs.place_type_id || '');
        const rt = typeById.get(placeTypeId) || {};
        const title = attrs.title || attrs.name || rt.title || `Suíte ${id}`;
        const normTitle = normalizeNameForMatch(title);
        const normType = normalizeNameForMatch(rt.title || '');
        const matchedCatalog = catalogItems.find((c) => {
          const nc = normalizeNameForMatch(c.name);
          return nc && (normTitle.includes(nc) || normType.includes(nc));
        });
        return {
          id,
          placeTypeId,
          title,
          typeTitle: rt.title || title,
          code: Number(rt.code) || extractRoomNumber(title),
          sortable: rt.sortable || String(extractRoomNumber(title)).padStart(3, '0'),
          capacity: matchedCatalog ? matchedCatalog.capacity : (Number(rt.occupants) || 2),
          status: attrs.status !== false,
          note: attrs.note || '',
          catalogId: matchedCatalog ? matchedCatalog.id : null,
          imageUrl: matchedCatalog && matchedCatalog.imageFile ? `/catalog-image/${matchedCatalog.imageFile}` : null,
        };
      })
      .sort((a, b) => (a.code - b.code) || a.title.localeCompare(b.title, 'pt-BR'));

    const roomById = new Map(rooms.map((r) => [r.id, r]));

    // 2. Availabilities in <=30-day chunks
    const availabilities = {};
    const totalDays = Math.max(1, diffDays(startDate, endDate));
    const chunks = [];
    let cursor = startDate;
    while (cursor < endDate) {
      const next = addDaysIso(cursor, Math.min(30, diffDays(cursor, endDate)));
      chunks.push([cursor, next]);
      cursor = next;
      if (chunks.length >= 6) break;
    }

    const availResponses = await Promise.all(
      chunks.map(([cStart, cEnd]) =>
        axios
          .get(`${baseUrl}/api/v3/availabilities`, {
            params: { check_in: cStart, check_out: cEnd },
            headers: apiHeaders,
            timeout: 15000,
          })
          .catch((err) => {
            logHospedinnError(`getCalendarData availabilities chunk (${cStart}→${cEnd}) failed`, err.message);
            return { data: { data: [] } };
          })
      )
    );

    for (const resp of availResponses) {
      for (const entry of resp.data?.data || []) {
        const attrs = entry.attributes || entry;
        const ptId = String(attrs.place_type_id || '');
        const dt = extractIsoDate(attrs.date);
        if (!ptId || !dt) continue;
        if (!availabilities[ptId]) availabilities[ptId] = {};
        availabilities[ptId][dt] = Number(attrs.availability || 0);
      }
    }

    // 3. Bookings paginated (up to 5 pages of 100 = 500 most recent/active reservations)
    const rawBookings = [];
    let nextUrl = `${baseUrl}/api/v3/bookings?page[size]=100`;
    for (let page = 0; page < 5 && nextUrl; page += 1) {
      const fullUrl = nextUrl.startsWith('http') ? nextUrl : `${baseUrl}${nextUrl}`;
      const bRes = await axios.get(fullUrl, { headers: apiHeaders, timeout: 15000 });
      const batch = bRes.data?.data || [];
      rawBookings.push(...batch);
      nextUrl = bRes.data?.links?.next || null;
      if (batch.length < 100) break;
    }

    const bookings = [];
    for (const item of rawBookings) {
      const attrs = item.attributes || item;
      const units = Array.isArray(attrs.units) && attrs.units.length > 0
        ? attrs.units
        : [{
            unit_id: item.id,
            place_id: attrs.place_id,
            place_type_id: attrs.place_type_id,
            status: attrs.status || 'reservation',
            check_in: attrs.check_in,
            check_out: attrs.check_out,
            adults: attrs.adults || 1,
            children: attrs.children || 0,
            guests: [],
          }];

      for (const u of units) {
        const status = String(u.status || 'reservation').toLowerCase();
        if (!includeCanceled && (status === 'canceled' || status === 'cancelled')) continue;

        const checkIn = extractIsoDate(u.check_in || attrs.check_in);
        const checkOut = extractIsoDate(u.check_out || attrs.check_out);
        if (!checkIn || !checkOut) continue;

        // Overlap check: booking overlaps [startDate, endDate)
        if (checkOut <= startDate || checkIn >= endDate) continue;

        const placeId = String(u.place_id || '');
        const placeTypeId = String(u.place_type_id || '');
        const room = roomById.get(placeId);
        const guests = Array.isArray(u.guests) ? u.guests.map((g) => ({
          id: g.guest_id || g.id || null,
          name: g.name || '',
          email: g.email || '',
          role: g.role || 'guest',
        })) : [];

        const responsible = guests.find((g) => g.role === 'responsible') || guests[0];
        let guestName = responsible?.name || '';
        if (!guestName) {
          if (status === 'blocked') {
            guestName = 'Bloqueio';
          } else if (attrs.note) {
            guestName = String(attrs.note).split(/\r?\n/)[0].trim().slice(0, 60) || 'Reserva Hospedin';
          } else {
            guestName = 'Reserva Hospedin';
          }
        }

        bookings.push({
          id: String(item.id || `u_${u.unit_id}`),
          unitId: String(u.unit_id || item.id || ''),
          placeId,
          placeTypeId,
          roomTitle: room ? room.title : `Suíte #${placeId}`,
          status,
          checkIn,
          checkOut,
          checkInFull: u.check_in || attrs.check_in || null,
          checkOutFull: u.check_out || attrs.check_out || null,
          nights: Math.max(1, diffDays(checkIn, checkOut)),
          guestName,
          guests,
          adults: Number(u.adults || 0),
          children: Number(u.children || 0),
          dailyCents: Number(u.daily_cents || 0),
          totalDailyCents: Number(u.total_daily_cents || 0),
          totalAmount: Number(u.total_amount || 0),
          totalReceived: Number(u.total_received || 0),
          totalToReceive: Number(u.total_to_receive || 0),
          hasBreakfast: Boolean(u.has_breakfast),
          searchableCode: u.searchable_code || '',
          note: attrs.note || '',
          checkInOnlineUrl: u.check_in_online_url || null,
          source: 'hospedin',
        });
      }
    }

    const payload = {
      ok: true,
      scope: cachedScope || 'read',
      startDate,
      endDate,
      totalDays,
      syncedAt: new Date().toISOString(),
      rooms,
      bookings,
      availabilities,
    };

    calendarCache.set(cacheKey, {
      expiresAt: Date.now() + CALENDAR_CACHE_TTL_MS,
      payload,
    });

    return { ...payload, fromCache: false };
  } catch (err) {
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
      : err.message;
    logHospedinnError(`getCalendarData failed (${startDate} → ${endDate}): ${detail}`);
    logError(`HospedInn getCalendarData failed: ${detail}`);
    return {
      ok: false,
      error: 'Erro ao sincronizar calendário com o Hospedin. Tente novamente em instantes.',
      scope: cachedScope,
      startDate,
      endDate,
      syncedAt: new Date().toISOString(),
      rooms: [],
      bookings: [],
      availabilities: {},
    };
  }
}

module.exports = { getAccessToken, checkAvailability, getRoomTypes, getCalendarData };