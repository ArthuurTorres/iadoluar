(function () {
  'use strict';

  var DOW_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  var MON_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  var MON_FULL = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

  var STATUS_META = {
    reservation: { label: 'Confirmada', cls: 'st-reservation', pill: 'pill-brand' },
    check_in: { label: 'Hospedado', cls: 'st-check_in', pill: 'pill-ok' },
    check_out: { label: 'Check-out', cls: 'st-check_out', pill: 'pill-neutral' },
    blocked: { label: 'Bloqueio', cls: 'st-blocked', pill: 'pill-warn' },
    canceled: { label: 'Cancelada', cls: 'st-canceled', pill: 'pill-danger' },
  };

  var clientCache = new Map();
  var CLIENT_CACHE_TTL = 45000;

  var state = {
    startDate: addDaysIso(todayIso(), -2),
    daysCount: 21,
    rooms: [],
    bookings: [],
    availabilities: {},
    hospedinConnected: false,
    syncedAt: null,
    warning: null,
    loading: false,
    statusFilter: 'all',
    guestQuery: '',
    search: null, // { checkIn, checkOut, adults, childrenAges, totalGuests, quote }
    selection: null, // drag-to-consult dates on empty cells (read-only!)
    fullscreen: false,
  };

  function $(id) { return document.getElementById(id); }

  function bridge() {
    return window.__adminBridge || {
      api: function (path, opts) {
        opts = opts || {};
        opts.headers = opts.headers || {};
        opts.headers.Authorization = 'Bearer ' + (localStorage.getItem('admin_token') || '');
        if (opts.body && typeof opts.body === 'object') {
          opts.headers['Content-Type'] = 'application/json';
          opts.body = JSON.stringify(opts.body);
        }
        return fetch(window.location.origin + path, opts).then(function (r) { return r.json().catch(function () { return {}; }); });
      },
      showToast: function (msg) { console.log('[calendar]', msg); },
    };
  }

  function todayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function addDaysIso(iso, days) {
    var p = String(iso).split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
    return d.toISOString().slice(0, 10);
  }

  function diffDaysIso(a, b) {
    var d1 = new Date(a + 'T00:00:00Z');
    var d2 = new Date(b + 'T00:00:00Z');
    return Math.round((d2 - d1) / 86400000);
  }

  function formatDateBR(iso) {
    if (!iso || iso.length < 10) return '—';
    var p = iso.slice(0, 10).split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function formatShortBR(iso) {
    if (!iso || iso.length < 10) return '—';
    var p = iso.slice(0, 10).split('-');
    return p[2] + '/' + p[1];
  }

  function formatCentsBRL(cents) {
    return (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function formatBRL(val) {
    return Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function parseChildrenAges(raw) {
    return String(raw || '')
      .split(/[\s,;e]+/i)
      .map(function (t) { return parseInt(t, 10); })
      .filter(function (n) { return Number.isFinite(n) && n >= 0 && n <= 17; });
  }

  function buildDaysList() {
    var arr = [];
    var today = todayIso();
    for (var i = 0; i < state.daysCount; i++) {
      var iso = addDaysIso(state.startDate, i);
      var p = iso.split('-').map(Number);
      var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
      var dow = d.getUTCDay();
      arr.push({
        iso: iso,
        year: p[0],
        monthIdx: p[1] - 1,
        day: p[2],
        month: MON_SHORT[p[1] - 1],
        dow: DOW_PT[dow],
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === today,
      });
    }
    return arr;
  }

  function getRoomById(placeId) {
    return state.rooms.find(function (r) { return String(r.id) === String(placeId); }) || null;
  }

  function hasBookingConflict(placeId, checkIn, checkOut) {
    for (var i = 0; i < state.bookings.length; i++) {
      var b = state.bookings[i];
      if (String(b.placeId) !== String(placeId)) continue;
      if (b.status === 'canceled') continue;
      if (b.checkIn < checkOut && b.checkOut > checkIn) return b;
    }
    return null;
  }

  function isRoomAvailableForWindow(room, checkIn, checkOut, totalGuests) {
    if (totalGuests && room.capacity && totalGuests > room.capacity) return false;
    if (hasBookingConflict(room.id, checkIn, checkOut)) return false;

    var ptAvail = state.availabilities && state.availabilities[String(room.placeTypeId)];
    if (ptAvail) {
      var nights = diffDaysIso(checkIn, checkOut);
      for (var i = 0; i < nights; i++) {
        var dt = addDaysIso(checkIn, i);
        if (typeof ptAvail[dt] === 'number' && ptAvail[dt] <= 0) return false;
      }
    }
    return true;
  }

  // Find nearest available date window inside loaded horizon for same night count
  function findNearestAvailableWindow(nights, totalGuests, afterIso) {
    var maxShift = Math.max(14, state.daysCount - nights);
    for (var offset = 1; offset <= maxShift; offset++) {
      var candIn = addDaysIso(afterIso, offset);
      var candOut = addDaysIso(candIn, nights);
      var avail = state.rooms.filter(function (r) {
        return isRoomAvailableForWindow(r, candIn, candOut, totalGuests);
      });
      if (avail.length > 0) {
        return { checkIn: candIn, checkOut: candOut, rooms: avail };
      }
    }
    return null;
  }

  function load(forceRefresh) {
    var endDate = addDaysIso(state.startDate, state.daysCount);
    var cacheKey = state.startDate + '|' + endDate;
    var cached = clientCache.get(cacheKey);

    if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
      applyServerData(cached.data);
      return;
    }

    if (state.loading) return;
    state.loading = true;

    var pill = $('cal-sync-pill');
    var syncTxt = $('cal-sync-text');
    if (pill) pill.className = 'cal-live-pill loading';
    if (syncTxt) syncTxt.textContent = 'Sincronizando...';

    if (!state.rooms.length) renderSkeleton();

    var url = '/admin/calendar?start=' + encodeURIComponent(state.startDate) +
      '&end=' + encodeURIComponent(endDate) +
      (forceRefresh ? '&refresh=1' : '');

    bridge().api(url).then(function (d) {
      state.loading = false;
      if (!d || !d.ok) {
        if (pill) pill.className = 'cal-live-pill offline';
        if (syncTxt) syncTxt.textContent = 'Erro na sincronização';
        bridge().showToast((d && d.error) || 'Erro ao sincronizar calendário', 'error');
        return;
      }
      clientCache.set(cacheKey, { expiresAt: Date.now() + CLIENT_CACHE_TTL, data: d });
      applyServerData(d);
      if (forceRefresh) bridge().showToast('Calendário atualizado com o Hospedin', 'ok');
    }).catch(function () {
      state.loading = false;
      if (pill) pill.className = 'cal-live-pill offline';
      if (syncTxt) syncTxt.textContent = 'Offline';
      bridge().showToast('Falha de conexão com o servidor', 'error');
    });
  }

  function applyServerData(d) {
    state.rooms = d.rooms || [];
    state.bookings = d.bookings || [];
    state.availabilities = d.availabilities || {};
    state.hospedinConnected = Boolean(d.hospedinConnected);
    state.syncedAt = d.syncedAt;
    state.warning = d.warning || null;
    syncControls();
    renderAll();
  }

  function renderSkeleton() {
    var matrix = $('cal-matrix');
    if (!matrix) return;
    matrix.innerHTML =
      '<div class="cal-skeleton-wrap">' +
        '<div class="cal-skel-row head"></div>' +
        '<div class="cal-skel-row"></div>' +
        '<div class="cal-skel-row"></div>' +
        '<div class="cal-skel-row"></div>' +
        '<div class="cal-skel-row"></div>' +
        '<div class="cal-skel-row"></div>' +
      '</div>';
  }

  function syncControls() {
    var startInp = $('cal-start-input');
    if (startInp) startInp.value = state.startDate;

    var seg = $('cal-days-seg');
    if (seg) {
      seg.querySelectorAll('.cal-seg-btn').forEach(function (btn) {
        btn.classList.toggle('active', Number(btn.dataset.days) === state.daysCount);
      });
    }

    var pill = $('cal-sync-pill');
    var syncTxt = $('cal-sync-text');
    if (pill && syncTxt) {
      if (state.hospedinConnected) {
        var hhmm = state.syncedAt
          ? new Date(state.syncedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
          : '';
        pill.className = 'cal-live-pill live';
        syncTxt.textContent = 'Hospedin · Ao vivo' + (hhmm ? ' · ' + hhmm : '');
      } else {
        pill.className = 'cal-live-pill warn';
        syncTxt.textContent = 'Modo catálogo (offline)';
      }
    }

    var warnEl = $('cal-warning');
    if (warnEl) {
      if (state.warning) {
        warnEl.style.display = 'flex';
        warnEl.textContent = state.warning;
      } else {
        warnEl.style.display = 'none';
      }
    }

    renderMonthPills();
  }

  function renderMonthPills() {
    var wrap = $('cal-month-pills');
    if (!wrap) return;
    var now = new Date();
    var activeYm = state.startDate.slice(0, 7);
    wrap.innerHTML = '';

    for (var i = 0; i < 6; i++) {
      var d = new Date(Date.UTC(now.getFullYear(), now.getMonth() + i, 1));
      var ym = d.toISOString().slice(0, 7);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-month-pill' + (ym === activeYm ? ' active' : '');
      btn.textContent = MON_SHORT[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2);
      btn.dataset.ym = ym;
      btn.addEventListener('click', (function (targetYm) {
        return function () {
          state.startDate = targetYm + '-01';
          syncControls();
          load(false);
        };
      })(ym));
      wrap.appendChild(btn);
    }
  }

  function renderKpis(days) {
    var totalSlots = state.rooms.length * days.length;
    var occupiedSlots = 0;
    var today = todayIso();
    var checkInsToday = [];
    var checkOutsToday = [];

    state.rooms.forEach(function (room) {
      days.forEach(function (day) {
        var busy = state.bookings.some(function (b) {
          return String(b.placeId) === String(room.id) &&
            b.status !== 'canceled' &&
            b.checkIn <= day.iso && b.checkOut > day.iso;
        });
        if (busy) occupiedSlots++;
      });
    });

    state.bookings.forEach(function (b) {
      if (b.status === 'canceled' || b.status === 'blocked') return;
      if (b.checkIn === today) checkInsToday.push(b.guestName);
      if (b.checkOut === today) checkOutsToday.push(b.guestName);
    });

    var occPct = totalSlots > 0 ? Math.round((occupiedSlots / totalSlots) * 100) : 0;
    var freeSlots = Math.max(0, totalSlots - occupiedSlots);

    if ($('cal-kpi-occ')) $('cal-kpi-occ').textContent = occPct + '%';
    if ($('cal-kpi-occ-bar')) {
      var bar = $('cal-kpi-occ-bar');
      bar.style.width = occPct + '%';
      bar.className = 'cal-kpi-meter-fill' + (occPct >= 85 ? ' high' : (occPct >= 55 ? ' mid' : ''));
    }
    if ($('cal-kpi-free')) $('cal-kpi-free').textContent = String(freeSlots);
    if ($('cal-kpi-free-sub')) $('cal-kpi-free-sub').textContent = 'de ' + totalSlots + ' diárias (' + days.length + ' dias)';

    if ($('cal-kpi-in-today')) $('cal-kpi-in-today').textContent = String(checkInsToday.length);
    if ($('cal-kpi-in-sub')) {
      $('cal-kpi-in-sub').textContent = checkInsToday.length
        ? checkInsToday.slice(0, 2).join(', ') + (checkInsToday.length > 2 ? ' +' + (checkInsToday.length - 2) : '')
        : 'Nenhuma chegada prevista hoje';
    }
    if ($('cal-kpi-out-today')) $('cal-kpi-out-today').textContent = String(checkOutsToday.length);
    if ($('cal-kpi-out-sub')) {
      $('cal-kpi-out-sub').textContent = checkOutsToday.length
        ? checkOutsToday.slice(0, 2).join(', ') + (checkOutsToday.length > 2 ? ' +' + (checkOutsToday.length - 2) : '')
        : 'Nenhuma saída prevista hoje';
    }
  }

  function renderFinderResult() {
    var box = $('cal-finder-result');
    var clearBtn = $('cal-find-clear');
    if (!box) return;
    if (!state.search) {
      box.style.display = 'none';
      if (clearBtn) clearBtn.style.display = 'none';
      return;
    }
    if (clearBtn) clearBtn.style.display = 'inline-flex';

    var s = state.search;
    var nights = diffDaysIso(s.checkIn, s.checkOut);
    var availRooms = state.rooms.filter(function (r) {
      return isRoomAvailableForWindow(r, s.checkIn, s.checkOut, s.totalGuests);
    });

    box.style.display = 'flex';

    if (availRooms.length === 0) {
      var nearest = findNearestAvailableWindow(nights, s.totalGuests, s.checkIn);
      box.className = 'cal-finder-result empty';
      box.innerHTML =
        '<div class="cal-fr-left">' +
          '<strong>Sem vagas para ' + formatShortBR(s.checkIn) + ' → ' + formatShortBR(s.checkOut) + '</strong>' +
          '<span class="cal-fr-meta">' + nights + ' ' + (nights === 1 ? 'noite' : 'noites') + ' · ' + s.totalGuests + ' hóspede' + (s.totalGuests > 1 ? 's' : '') + '</span>' +
          (nearest
            ? '<div class="cal-fr-alt">Próxima janela livre: <strong>' + formatDateBR(nearest.checkIn) + ' → ' + formatDateBR(nearest.checkOut) + '</strong> (' + nearest.rooms.length + ' suíte' + (nearest.rooms.length > 1 ? 's' : '') + ')</div>'
            : '') +
        '</div>' +
        (nearest
          ? '<button type="button" class="btn btn-brand btn-sm" id="cal-jump-nearest">Ver ' + formatShortBR(nearest.checkIn) + ' → ' + formatShortBR(nearest.checkOut) + '</button>'
          : '');

      if (nearest && $('cal-jump-nearest')) {
        $('cal-jump-nearest').addEventListener('click', function () {
          $('cal-find-in').value = nearest.checkIn;
          $('cal-find-out').value = nearest.checkOut;
          runAvailabilitySearch(nearest.checkIn, nearest.checkOut, s.adults, s.childrenAges);
        });
      }
      return;
    }

    var quoteHtml = '';
    if (s.quote && s.quote.ok) {
      var perNight = s.quote.total / s.quote.nights;
      quoteHtml =
        '<span class="cal-fr-quote">' +
          '<strong>' + formatBRL(s.quote.total) + '</strong>' +
          ' <small>(' + formatBRL(perNight) + '/noite)</small>' +
        '</span>';
    }

    var chipsHtml = availRooms.map(function (r) {
      return '<span class="cal-fr-chip">' + escHtml(r.typeTitle || r.title) + ' <small>' + (r.capacity || 2) + 'p</small></span>';
    }).join('');

    box.className = 'cal-finder-result';
    box.innerHTML =
      '<div class="cal-fr-left">' +
        '<div class="cal-fr-top">' +
          '<strong>' + availRooms.length + ' ' + (availRooms.length === 1 ? 'suíte livre' : 'suítes livres') + '</strong>' +
          '<span class="cal-fr-meta">' + formatDateBR(s.checkIn) + ' → ' + formatDateBR(s.checkOut) + ' · ' + nights + ' ' + (nights === 1 ? 'noite' : 'noites') + ' · ' + s.totalGuests + ' pax</span>' +
          quoteHtml +
        '</div>' +
        '<div class="cal-fr-chips">' + chipsHtml + '</div>' +
      '</div>' +
      '<div class="cal-fr-actions">' +
        '<button type="button" class="btn btn-brand btn-sm" id="cal-copy-avail"><svg class="ico ico-sm"><use href="#i-copy"/></svg> Copiar p/ WhatsApp</button>' +
      '</div>';

    if ($('cal-copy-avail')) {
      $('cal-copy-avail').addEventListener('click', function () {
        var names = availRooms.map(function (r) { return '• ' + r.title + ' (até ' + (r.capacity || 2) + ' pessoas)'; }).join('\n');
        var guestLabel = s.adults + ' adulto' + (s.adults > 1 ? 's' : '') +
          (s.childrenAges.length ? ' + ' + s.childrenAges.length + ' criança' + (s.childrenAges.length > 1 ? 's' : '') : '');
        var lines = [
          '✨ *Disponibilidade — Casarão do Luar*',
          '📅 ' + formatDateBR(s.checkIn) + ' a ' + formatDateBR(s.checkOut) + ' (' + nights + ' ' + (nights === 1 ? 'noite' : 'noites') + ')',
          '👥 ' + guestLabel,
          '',
          '*Suítes disponíveis:*',
          names,
        ];
        if (s.quote && s.quote.ok) {
          lines.push('', '💰 *Valor estimado:* ' + formatBRL(s.quote.total) + ' (' + formatBRL(s.quote.total / s.quote.nights) + '/noite)');
        }
        navigator.clipboard.writeText(lines.join('\n')).then(function () {
          bridge().showToast('Cotação e vagas copiadas para o WhatsApp!', 'ok');
        }).catch(function () {
          bridge().showToast('Não foi possível copiar', 'error');
        });
      });
    }
  }

  function bookingMatchesFilters(b) {
    if (state.statusFilter !== 'all' && b.status !== state.statusFilter) return false;
    if (state.guestQuery) {
      var q = state.guestQuery.toLowerCase();
      var hay = ((b.guestName || '') + ' ' + (b.searchableCode || '') + ' ' + (b.roomTitle || '')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderAll() {
    var days = buildDaysList();
    renderKpis(days);
    renderFinderResult();

    var matrix = $('cal-matrix');
    if (!matrix) return;

    if (!state.rooms.length) {
      matrix.innerHTML = '<div class="empty-note" style="padding:48px 20px">Nenhuma suíte encontrada.</div>';
      return;
    }

    matrix.style.setProperty('--cal-days', String(days.length));
    matrix.innerHTML = '';

    // 1. Month Span Band
    var monthRow = document.createElement('div');
    monthRow.className = 'cal-row cal-month-band';
    var monthCorner = document.createElement('div');
    monthCorner.className = 'cal-corner cal-corner-month';
    monthCorner.innerHTML = '<span>Período</span>';
    monthRow.appendChild(monthCorner);

    var runs = [];
    days.forEach(function (d) {
      var key = d.year + '-' + d.monthIdx;
      var last = runs[runs.length - 1];
      if (last && last.key === key) last.count++;
      else runs.push({ key: key, label: MON_FULL[d.monthIdx] + ' ' + d.year, count: 1 });
    });

    runs.forEach(function (run) {
      var span = document.createElement('div');
      span.className = 'cal-month-span';
      span.style.gridColumn = 'span ' + run.count;
      span.textContent = run.label;
      monthRow.appendChild(span);
    });
    matrix.appendChild(monthRow);

    // 2. Day Header Row
    var headRow = document.createElement('div');
    headRow.className = 'cal-row cal-row-head';

    var corner = document.createElement('div');
    corner.className = 'cal-corner';
    corner.innerHTML = '<strong>Suítes (' + state.rooms.length + ')</strong><span>Ocupação &amp; capacidade</span>';
    headRow.appendChild(corner);

    days.forEach(function (day, dayIdx) {
      var busyCount = 0;
      state.rooms.forEach(function (room) {
        var busy = state.bookings.some(function (b) {
          return String(b.placeId) === String(room.id) &&
            b.status !== 'canceled' &&
            b.checkIn <= day.iso && b.checkOut > day.iso;
        });
        if (busy) busyCount++;
      });
      var freeCount = Math.max(0, state.rooms.length - busyCount);
      var occRatio = state.rooms.length > 0 ? Math.round((busyCount / state.rooms.length) * 100) : 0;

      var hd = document.createElement('div');
      var inSearch = state.search && day.iso >= state.search.checkIn && day.iso < state.search.checkOut;
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
      hd.dataset.dayIdx = String(dayIdx);
      var freeCls = freeCount === 0 ? ' zero' : (freeCount <= 2 ? ' low' : '');
      var barCls = occRatio >= 88 ? ' full' : (occRatio >= 50 ? ' mid' : '');

      hd.innerHTML =
        '<span class="cal-day-dow">' + day.dow + '</span>' +
        '<span class="cal-day-num">' + String(day.day).padStart(2, '0') + '</span>' +
        '<span class="cal-day-free' + freeCls + '" title="' + freeCount + ' de ' + state.rooms.length + ' suítes livres">' + freeCount + '</span>' +
        '<span class="cal-day-meter"><span class="cal-day-meter-fill' + barCls + '" style="width:' + occRatio + '%"></span></span>';
      headRow.appendChild(hd);
    });
    matrix.appendChild(headRow);

    // 3. Room Rows
    var windowStart = days[0].iso;
    var windowEnd = addDaysIso(days[days.length - 1].iso, 1);
    var hasActiveFilter = state.statusFilter !== 'all' || Boolean(state.guestQuery);

    state.rooms.forEach(function (room) {
      var row = document.createElement('div');
      var matchCls = '';
      var isAvailSearch = false;
      var unavailReason = '';
      if (state.search) {
        isAvailSearch = isRoomAvailableForWindow(room, state.search.checkIn, state.search.checkOut, state.search.totalGuests);
        matchCls = isAvailSearch ? ' match-avail' : ' match-unavail';
        if (!isAvailSearch) {
          unavailReason = (state.search.totalGuests > (room.capacity || 2))
            ? 'Máx ' + (room.capacity || 2) + 'p'
            : 'Ocupada';
        }
      }
      row.className = 'cal-row cal-room-row' + matchCls;
      row.dataset.placeId = String(room.id);

      // Room occupancy in visible window
      var roomBusyDays = 0;
      days.forEach(function (day) {
        var busy = state.bookings.some(function (b) {
          return String(b.placeId) === String(room.id) &&
            b.status !== 'canceled' &&
            b.checkIn <= day.iso && b.checkOut > day.iso;
        });
        if (busy) roomBusyDays++;
      });
      var roomOccPct = Math.round((roomBusyDays / days.length) * 100);

      var suiteNum = String(room.code || '').padStart(2, '0');
      var cleanName = room.typeTitle || room.title.replace(/^Suite\s*\d+\s*-\s*/i, '').trim();

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-top">' +
          '<span class="cal-room-num">' + escHtml(suiteNum) + '</span>' +
          '<span class="cal-room-title" title="' + escHtml(room.title) + '">' + escHtml(cleanName) + '</span>' +
          (state.search
            ? (isAvailSearch
                ? '<span class="cal-room-tag ok">Livre</span>'
                : '<span class="cal-room-tag muted">' + escHtml(unavailReason) + '</span>')
            : '') +
        '</div>' +
        '<div class="cal-room-meta">' +
          '<span>até ' + (room.capacity || 2) + ' pax</span>' +
          '<span class="cal-room-occ" title="Ocupação no período: ' + roomOccPct + '%">' +
            '<span class="cal-room-occ-bar"><span style="width:' + roomOccPct + '%"></span></span>' +
            roomOccPct + '%' +
          '</span>' +
        '</div>';
      row.appendChild(roomCell);

      // Day cells (click-drag selects date range for instant availability & quote — NO booking creation!)
      days.forEach(function (day, dayIdx) {
        var cell = document.createElement('div');
        var inSearch = state.search && day.iso >= state.search.checkIn && day.iso < state.search.checkOut;
        cell.className = 'cal-cell' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
        cell.dataset.placeId = String(room.id);
        cell.dataset.date = day.iso;
        cell.dataset.dayIdx = String(dayIdx);

        cell.addEventListener('mousedown', function (ev) {
          if (ev.button !== 0 || ev.target !== cell) return;
          state.selection = { startIdx: dayIdx, endIdx: dayIdx };
          highlightDateSelection();
        });

        cell.addEventListener('mouseenter', function () {
          highlightColumn(dayIdx);
          if (state.selection) {
            state.selection.endIdx = dayIdx;
            highlightDateSelection();
          }
        });

        row.appendChild(cell);
      });

      // Booking bars overlay
      var barsLayer = document.createElement('div');
      barsLayer.className = 'cal-bars-layer';

      var roomBookings = state.bookings.filter(function (b) {
        return String(b.placeId) === String(room.id) &&
          b.checkOut > windowStart && b.checkIn < windowEnd;
      });

      roomBookings.forEach(function (b) {
        var clippedStart = b.checkIn < windowStart;
        var clippedEnd = b.checkOut > windowEnd;
        var effStart = clippedStart ? windowStart : b.checkIn;
        var effEnd = clippedEnd ? windowEnd : b.checkOut;

        var startCol = diffDaysIso(windowStart, effStart);
        var endCol = diffDaysIso(windowStart, effEnd);

        var leftUnits = clippedStart ? 0 : (startCol + 0.34);
        var rightUnits = clippedEnd ? days.length : (endCol + 0.26);
        var widthUnits = Math.max(0.58, rightUnits - leftUnits);

        var leftPct = (leftUnits / days.length) * 100;
        var widthPct = (widthUnits / days.length) * 100;

        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var matches = bookingMatchesFilters(b);
        var isBlocked = b.status === 'blocked';
        var hasPayInfo = !isBlocked && b.totalAmount > 0;
        var isPaid = hasPayInfo && b.totalToReceive <= 0;

        var bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'cal-bar ' + meta.cls +
          (clippedStart ? ' clip-l' : '') +
          (clippedEnd ? ' clip-r' : '') +
          (hasActiveFilter && !matches ? ' dimmed' : '') +
          (hasActiveFilter && matches ? ' highlighted' : '');
        bar.style.left = leftPct.toFixed(4) + '%';
        bar.style.width = widthPct.toFixed(4) + '%';

        var avatarHtml = isBlocked
          ? '<span class="cal-bar-ico">⊘</span>'
          : '<span class="cal-bar-av">' + escHtml(initials(b.guestName)) + '</span>';

        var payDotHtml = hasPayInfo
          ? '<span class="cal-pay-dot ' + (isPaid ? 'paid' : 'due') + '" title="' + (isPaid ? 'Pago integralmente' : 'Saldo a receber: ' + formatCentsBRL(b.totalToReceive)) + '"></span>'
          : '';

        bar.innerHTML =
          avatarHtml +
          '<span class="cal-bar-label">' + escHtml(b.guestName) + '</span>' +
          '<span class="cal-bar-nights">' + b.nights + 'n</span>' +
          payDotHtml;

        bar.addEventListener('click', function (ev) {
          ev.stopPropagation();
          hideTooltip();
          openDetailDrawer(b);
        });

        bar.addEventListener('mouseenter', function (ev) { showTooltip(b, ev); });
        bar.addEventListener('mousemove', function (ev) { moveTooltip(ev); });
        bar.addEventListener('mouseleave', hideTooltip);

        barsLayer.appendChild(bar);
      });

      row.appendChild(barsLayer);
      matrix.appendChild(row);
    });

    matrix.addEventListener('mouseleave', function () { highlightColumn(-1); });
  }

  function highlightColumn(dayIdx) {
    document.querySelectorAll('.cal-day-hd.col-hover').forEach(function (el) { el.classList.remove('col-hover'); });
    if (dayIdx < 0) return;
    var hd = document.querySelector('.cal-day-hd[data-day-idx="' + dayIdx + '"]');
    if (hd) hd.classList.add('col-hover');
  }

  function highlightDateSelection() {
    document.querySelectorAll('.cal-cell.selecting').forEach(function (c) { c.classList.remove('selecting'); });
    if (!state.selection) return;
    var minIdx = Math.min(state.selection.startIdx, state.selection.endIdx);
    var maxIdx = Math.max(state.selection.startIdx, state.selection.endIdx);
    document.querySelectorAll('.cal-cell').forEach(function (c) {
      var idx = Number(c.dataset.dayIdx);
      if (idx >= minIdx && idx <= maxIdx) c.classList.add('selecting');
    });
  }

  // Global mouseup finishes date-range consultation selection
  document.addEventListener('mouseup', function () {
    if (!state.selection) return;
    var sel = state.selection;
    state.selection = null;
    document.querySelectorAll('.cal-cell.selecting').forEach(function (c) { c.classList.remove('selecting'); });

    var minIdx = Math.min(sel.startIdx, sel.endIdx);
    var maxIdx = Math.max(sel.startIdx, sel.endIdx);
    var checkIn = addDaysIso(state.startDate, minIdx);
    var checkOut = addDaysIso(state.startDate, maxIdx + 1);

    if ($('cal-find-in')) $('cal-find-in').value = checkIn;
    if ($('cal-find-out')) $('cal-find-out').value = checkOut;
    var adults = Math.max(1, parseInt($('cal-find-guests')?.value, 10) || 2);
    var ages = parseChildrenAges($('cal-find-children')?.value);
    runAvailabilitySearch(checkIn, checkOut, adults, ages);
  });

  // ── FLOATING HOVER TOOLTIP ──
  function showTooltip(b, ev) {
    var tip = $('cal-tooltip');
    if (!tip) return;
    var meta = STATUS_META[b.status] || STATUS_META.reservation;
    var isBlocked = b.status === 'blocked';
    tip.innerHTML =
      '<div class="cal-tip-head">' +
        '<strong>' + escHtml(b.guestName) + '</strong>' +
        '<span class="cal-tip-st ' + meta.cls + '">' + meta.label + '</span>' +
      '</div>' +
      '<div class="cal-tip-meta">' +
        escHtml(b.roomTitle) + (b.searchableCode ? ' · <code>' + escHtml(b.searchableCode) + '</code>' : '') +
      '</div>' +
      '<div class="cal-tip-row"><span>Período</span><strong>' + formatDateBR(b.checkIn) + ' → ' + formatDateBR(b.checkOut) + ' (' + b.nights + 'n)</strong></div>' +
      (!isBlocked
        ? '<div class="cal-tip-row"><span>Hóspedes</span><strong>' + b.adults + ' adulto(s)' + (b.children ? ' · ' + b.children + ' criança(s)' : '') + '</strong></div>' +
          (b.totalAmount > 0
            ? '<div class="cal-tip-row"><span>Financeiro</span><strong>' + formatCentsBRL(b.totalAmount) +
              (b.totalToReceive > 0 ? ' <em class="due">(falta ' + formatCentsBRL(b.totalToReceive) + ')</em>' : ' <em class="paid">(pago)</em>') + '</strong></div>'
            : '')
        : '') +
      '<div class="cal-tip-foot">Clique para ver detalhes completos</div>';

    tip.classList.add('show');
    moveTooltip(ev);
  }

  function moveTooltip(ev) {
    var tip = $('cal-tooltip');
    if (!tip || !tip.classList.contains('show')) return;
    var pad = 14;
    var rect = tip.getBoundingClientRect();
    var x = ev.clientX + pad;
    var y = ev.clientY + pad;
    if (x + rect.width > window.innerWidth - 12) x = ev.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 12) y = ev.clientY - rect.height - pad;
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  }

  function hideTooltip() {
    var tip = $('cal-tooltip');
    if (tip) tip.classList.remove('show');
  }

  // ── SLIDE-OVER DETAIL DRAWER ──
  function openDetailDrawer(b) {
    var backdrop = $('cal-detail-modal');
    if (!backdrop) return;
    var meta = STATUS_META[b.status] || STATUS_META.reservation;
    var room = getRoomById(b.placeId);
    var isBlocked = b.status === 'blocked';

    $('cd-badge').className = 'pill ' + meta.pill;
    $('cd-badge').textContent = meta.label;
    $('cd-code').textContent = b.searchableCode || '';
    $('cd-title').textContent = b.guestName || 'Reserva';
    $('cd-sub').textContent = (room ? room.title : b.roomTitle) + ' · ' + b.nights + ' ' + (b.nights === 1 ? 'noite' : 'noites');

    var payPct = b.totalAmount > 0 ? Math.min(100, Math.round((b.totalReceived / b.totalAmount) * 100)) : 0;

    var guestsHtml = '';
    if (!isBlocked) {
      if (b.guests && b.guests.length) {
        guestsHtml = b.guests.map(function (g) {
          return '<div class="cal-guest-item">' +
            '<span class="cal-guest-av">' + escHtml(initials(g.name)) + '</span>' +
            '<div style="min-width:0"><div class="cal-guest-name">' + escHtml(g.name) +
            (g.role === 'responsible' ? ' <span class="cal-guest-role">Titular</span>' : '') + '</div>' +
            (g.email ? '<div class="cal-guest-email">' + escHtml(g.email) + '</div>' : '') + '</div>' +
          '</div>';
        }).join('');
      } else {
        guestsHtml = '<div class="cal-detail-note">' + b.adults + ' adulto(s)' + (b.children ? ', ' + b.children + ' criança(s)' : '') + '</div>';
      }
    }

    var bodyHtml =
      '<div class="cal-stay-card">' +
        '<div class="cal-stay-col"><span>Check-in</span><strong>' + formatDateBR(b.checkIn) + '</strong><small>a partir de 14:00</small></div>' +
        '<div class="cal-stay-mid"><span class="cal-stay-nights">' + b.nights + ' ' + (b.nights === 1 ? 'noite' : 'noites') + '</span></div>' +
        '<div class="cal-stay-col right"><span>Check-out</span><strong>' + formatDateBR(b.checkOut) + '</strong><small>até 12:00</small></div>' +
      '</div>';

    if (!isBlocked) {
      bodyHtml +=
        '<div class="cal-fin-card">' +
          '<div class="cal-fin-head"><span>Resumo financeiro</span><strong>' + formatCentsBRL(b.totalAmount) + '</strong></div>' +
          '<div class="cal-fin-bar"><div class="cal-fin-fill" style="width:' + payPct + '%"></div></div>' +
          '<div class="cal-fin-grid">' +
            '<div><span>Diária</span><strong>' + formatCentsBRL(b.dailyCents) + '</strong></div>' +
            '<div><span>Recebido (' + payPct + '%)</span><strong class="ok">' + formatCentsBRL(b.totalReceived) + '</strong></div>' +
            '<div><span>A receber</span><strong class="' + (b.totalToReceive > 0 ? 'warn' : 'ok') + '">' + formatCentsBRL(b.totalToReceive) + '</strong></div>' +
          '</div>' +
        '</div>' +
        '<div class="cal-section-block"><div class="cal-detail-lbl">Hóspedes (' + b.adults + ' ad.' + (b.children ? ' · ' + b.children + ' cr.' : '') + ')</div>' + guestsHtml + '</div>';
    }

    if (b.note) {
      bodyHtml += '<div class="cal-section-block"><div class="cal-detail-lbl">Observações do Hospedin</div><div class="cal-detail-note">' + escHtml(b.note) + '</div></div>';
    }

    $('cd-body').innerHTML = bodyHtml;

    var footHtml = '<button type="button" class="btn btn-ghost btn-sm" id="cd-copy-res"><svg class="ico ico-sm"><use href="#i-copy"/></svg> Copiar dados</button>';
    if (b.checkInOnlineUrl) {
      footHtml += '<button type="button" class="btn btn-ghost btn-sm" id="cd-copy-checkin">Link Check-in</button>';
    }
    footHtml += '<a href="https://pms.hospedin.com" target="_blank" rel="noopener" class="btn btn-brand btn-sm"><svg class="ico ico-sm"><use href="#i-external"/></svg> Gerenciar no Hospedin</a>';
    $('cd-foot').innerHTML = footHtml;

    if ($('cd-copy-res')) {
      $('cd-copy-res').addEventListener('click', function () {
        var txt = [
          (b.searchableCode ? '[' + b.searchableCode + '] ' : '') + b.guestName,
          'Suíte: ' + (room ? room.title : b.roomTitle),
          'Período: ' + formatDateBR(b.checkIn) + ' → ' + formatDateBR(b.checkOut) + ' (' + b.nights + ' noites)',
          !isBlocked ? ('Total: ' + formatCentsBRL(b.totalAmount) + ' | Recebido: ' + formatCentsBRL(b.totalReceived) + ' | A receber: ' + formatCentsBRL(b.totalToReceive)) : 'Status: Bloqueio',
        ].join('\n');
        navigator.clipboard.writeText(txt).then(function () {
          bridge().showToast('Dados da reserva copiados!', 'ok');
        });
      });
    }

    if ($('cd-copy-checkin') && b.checkInOnlineUrl) {
      $('cd-copy-checkin').addEventListener('click', function () {
        navigator.clipboard.writeText(b.checkInOnlineUrl).then(function () {
          bridge().showToast('Link de Check-in Online copiado!', 'ok');
        });
      });
    }

    backdrop.classList.add('active');
  }

  function closeDrawer() {
    var el = $('cal-detail-modal');
    if (el) el.classList.remove('active');
  }

  function runAvailabilitySearch(checkIn, checkOut, adults, childrenAges) {
    if (!checkIn || !checkOut || checkOut <= checkIn) {
      bridge().showToast('Informe check-in e check-out válidos', 'error');
      return;
    }

    var needReload = checkIn < state.startDate || checkOut > addDaysIso(state.startDate, state.daysCount);
    if (needReload) {
      state.startDate = addDaysIso(checkIn, -2);
    }

    var totalGuests = adults + childrenAges.length;
    bridge().api('/admin/calendar/quote', {
      method: 'POST',
      body: { checkIn: checkIn, checkOut: checkOut, adults: adults, childrenAges: childrenAges },
    }).then(function (q) {
      state.search = {
        checkIn: checkIn,
        checkOut: checkOut,
        adults: adults,
        childrenAges: childrenAges,
        totalGuests: totalGuests,
        quote: q,
      };
      if (needReload) load(false);
      else renderAll();
    });
  }

  function toggleFullscreen() {
    state.fullscreen = !state.fullscreen;
    var wrap = $('cal-wrap');
    if (wrap) wrap.classList.toggle('is-fullscreen', state.fullscreen);
    var btn = $('cal-btn-fullscreen');
    if (btn) btn.classList.toggle('active', state.fullscreen);
  }

  function bindEvents() {
    if ($('cal-prev')) $('cal-prev').addEventListener('click', function () {
      state.startDate = addDaysIso(state.startDate, -Math.max(7, Math.floor(state.daysCount / 2)));
      load(false);
    });
    if ($('cal-next')) $('cal-next').addEventListener('click', function () {
      state.startDate = addDaysIso(state.startDate, Math.max(7, Math.floor(state.daysCount / 2)));
      load(false);
    });
    if ($('cal-today')) $('cal-today').addEventListener('click', function () {
      state.startDate = addDaysIso(todayIso(), -2);
      load(false);
    });
    if ($('cal-start-input')) $('cal-start-input').addEventListener('change', function () {
      if (this.value) { state.startDate = this.value; load(false); }
    });

    var daysSeg = $('cal-days-seg');
    if (daysSeg) {
      daysSeg.querySelectorAll('.cal-seg-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.daysCount = Number(btn.dataset.days) || 21;
          syncControls();
          load(false);
        });
      });
    }

    if ($('cal-btn-refresh')) $('cal-btn-refresh').addEventListener('click', function () { load(true); });
    if ($('cal-btn-fullscreen')) $('cal-btn-fullscreen').addEventListener('click', toggleFullscreen);

    // Status filter chips
    var stWrap = $('cal-status-filters');
    if (stWrap) {
      stWrap.querySelectorAll('.cal-chip').forEach(function (chip) {
        chip.addEventListener('click', function () {
          stWrap.querySelectorAll('.cal-chip').forEach(function (c) { c.classList.remove('active'); });
          chip.classList.add('active');
          state.statusFilter = chip.dataset.st || 'all';
          renderAll();
        });
      });
    }

    // Live guest/code search
    if ($('cal-guest-filter')) {
      $('cal-guest-filter').addEventListener('input', function () {
        state.guestQuery = this.value.trim();
        renderAll();
      });
    }

    // Availability Finder
    if ($('cal-find-btn')) $('cal-find-btn').addEventListener('click', function () {
      var checkIn = $('cal-find-in').value;
      var checkOut = $('cal-find-out').value;
      var adults = Math.max(1, parseInt($('cal-find-guests').value, 10) || 2);
      var ages = parseChildrenAges($('cal-find-children')?.value);
      runAvailabilitySearch(checkIn, checkOut, adults, ages);
    });

    if ($('cal-find-clear')) $('cal-find-clear').addEventListener('click', function () {
      state.search = null;
      renderAll();
    });

    // Drawer close
    if ($('cd-close')) $('cd-close').addEventListener('click', closeDrawer);
    if ($('cal-detail-modal')) {
      $('cal-detail-modal').addEventListener('click', function (ev) {
        if (ev.target === $('cal-detail-modal')) closeDrawer();
      });
    }

    // Keyboard shortcuts when calendar screen is active
    document.addEventListener('keydown', function (ev) {
      var view = $('view-calendar');
      if (!view || !view.classList.contains('active')) return;
      var tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (ev.key === 'Escape') {
        if ($('cal-detail-modal')?.classList.contains('active')) closeDrawer();
        else if (state.fullscreen) toggleFullscreen();
        else if (state.search) { state.search = null; renderAll(); }
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        $('cal-prev')?.click();
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        $('cal-next')?.click();
      } else if (ev.key === 'h' || ev.key === 'H') {
        $('cal-today')?.click();
      } else if (ev.key === 'f' || ev.key === 'F') {
        toggleFullscreen();
      }
    });

    // Default finder dates (tomorrow -> +2 nights)
    if ($('cal-find-in') && !$('cal-find-in').value) {
      $('cal-find-in').value = addDaysIso(todayIso(), 1);
      $('cal-find-out').value = addDaysIso(todayIso(), 3);
    }
  }

  bindEvents();

  window.HospedinCalendar = { load: load };

  if ($('view-calendar') && $('view-calendar').classList.contains('active') && localStorage.getItem('admin_token')) {
    load(false);
  }
})();
