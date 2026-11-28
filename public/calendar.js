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

  var nowDate = new Date();
  var state = {
    mode: 'month', // 'month' (Blocos) | 'suites' (Por Suíte 14d)
    year: nowDate.getFullYear(),
    month: nowDate.getMonth(), // 0..11
    suitesStart: addDaysIso(todayIso(), -1),
    selectedPlaceId: 'all', // 'all' or specific room.id
    rooms: [],
    bookings: [],
    availabilities: {},
    hospedinConnected: false,
    syncedAt: null,
    warning: null,
    loading: false,
    highlightWindow: null, // { checkIn, checkOut, bestName }
  };

  var sim = {
    adults: 2,
    children: 0,
    childAges: [],
    rec: null,
    calData: null,
    selectedSuiteName: null,
    includeLink: true,
    includeGreeting: true,
    initialized: false,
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
      showScreen: function () {},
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

  function normName(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function shortRoomName(room) {
    if (!room) return '';
    return room.typeTitle || String(room.title || '').replace(/^Suite\s*\d+\s*-\s*/i, '').trim();
  }

  function getRoomById(placeId) {
    return state.rooms.find(function (r) { return String(r.id) === String(placeId); }) || null;
  }

  function getMonthGridRange(year, month) {
    var first = new Date(Date.UTC(year, month, 1));
    var last = new Date(Date.UTC(year, month + 1, 0));
    var start = new Date(first);
    start.setUTCDate(start.getUTCDate() - first.getUTCDay()); // Sunday
    var end = new Date(last);
    end.setUTCDate(end.getUTCDate() + (6 - last.getUTCDay()) + 1); // exclusive next Sunday
    return {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
      totalCells: diffDaysIso(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)),
    };
  }

  // =========================================================================
  // 1. CALENDÁRIO HOSPEDINN (BLOCOS DO MÊS + POR SUÍTE 14D)
  // =========================================================================
  function getActiveFetchRange() {
    if (state.mode === 'month') {
      var r = getMonthGridRange(state.year, state.month);
      return { startDate: r.startDate, endDate: r.endDate };
    }
    return { startDate: state.suitesStart, endDate: addDaysIso(state.suitesStart, 14) };
  }

  function load(forceRefresh) {
    var rng = getActiveFetchRange();
    var cacheKey = rng.startDate + '|' + rng.endDate;
    var cached = clientCache.get(cacheKey);

    syncHeader();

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

    var url = '/admin/calendar?start=' + encodeURIComponent(rng.startDate) +
      '&end=' + encodeURIComponent(rng.endDate) +
      (forceRefresh ? '&refresh=1' : '');

    bridge().api(url).then(function (d) {
      state.loading = false;
      if (!d || !d.ok) {
        if (pill) pill.className = 'cal-live-pill offline';
        if (syncTxt) syncTxt.textContent = 'Erro';
        bridge().showToast((d && d.error) || 'Erro ao sincronizar calendário', 'error');
        return;
      }
      clientCache.set(cacheKey, { expiresAt: Date.now() + CLIENT_CACHE_TTL, data: d });
      applyServerData(d);
      if (forceRefresh) bridge().showToast('Calendário atualizado!', 'ok');
    }).catch(function () {
      state.loading = false;
      if (pill) pill.className = 'cal-live-pill offline';
      if (syncTxt) syncTxt.textContent = 'Offline';
    });
  }

  function applyServerData(d) {
    state.rooms = d.rooms || [];
    state.bookings = d.bookings || [];
    state.availabilities = d.availabilities || {};
    state.hospedinConnected = Boolean(d.hospedinConnected);
    state.syncedAt = d.syncedAt;
    state.warning = d.warning || null;
    syncHeader();
    renderSuiteStrip();
    renderStage();
  }

  function syncHeader() {
    var titleEl = $('cal-period-title');
    if (titleEl) {
      if (state.mode === 'month') {
        titleEl.textContent = MON_FULL[state.month] + ' ' + state.year;
      } else {
        var end14 = addDaysIso(state.suitesStart, 13);
        titleEl.textContent = formatDateBR(state.suitesStart).slice(0, 5) + ' a ' + formatDateBR(end14);
      }
    }

    var modeSeg = $('cal-mode-seg');
    if (modeSeg) {
      modeSeg.querySelectorAll('.cal-seg-btn').forEach(function (b) {
        b.classList.toggle('active', b.dataset.mode === state.mode);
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
        syncTxt.textContent = 'Hospedin · ' + (hhmm || 'Ao vivo');
      } else if (!state.loading) {
        pill.className = 'cal-live-pill warn';
        syncTxt.textContent = 'Offline';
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
  }

  function renderSuiteStrip() {
    var strip = $('cal-suite-strip');
    if (!strip || !state.rooms.length) return;
    strip.innerHTML = '';

    var allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'cal-suite-pill all-pill' + (state.selectedPlaceId === 'all' ? ' active' : '');
    allBtn.innerHTML = 'Todas as suítes <small>(' + state.rooms.length + ')</small>';
    allBtn.addEventListener('click', function () {
      state.selectedPlaceId = 'all';
      renderSuiteStrip();
      renderStage();
    });
    strip.appendChild(allBtn);

    state.rooms.forEach(function (room) {
      var btn = document.createElement('button');
      btn.type = 'button';
      var active = String(state.selectedPlaceId) === String(room.id);
      btn.className = 'cal-suite-pill' + (active ? ' active' : '');
      var img = room.imageUrl ? '<img src="' + escHtml(room.imageUrl) + '" alt="" loading="lazy">' : '';
      btn.innerHTML = img + '<span>' + escHtml(shortRoomName(room)) + '</span><small>' + (room.capacity || 2) + 'p</small>';
      btn.addEventListener('click', function () {
        state.selectedPlaceId = String(room.id);
        renderSuiteStrip();
        renderStage();
      });
      strip.appendChild(btn);
    });
  }

  function renderStage() {
    var stage = $('cal-stage');
    if (!stage) return;
    if (!state.rooms.length) {
      stage.innerHTML = '<div class="empty-note" style="padding:48px 20px">Nenhuma suíte encontrada.</div>';
      return;
    }

    if (state.mode === 'month') renderMonthlyBlocks(stage);
    else renderSuite14Grid(stage);
  }

  // ── VIEW A: BLOCOS DO MÊS (SUPER INTUITIVO) ──
  function renderMonthlyBlocks(stage) {
    var range = getMonthGridRange(state.year, state.month);
    var today = todayIso();
    var targetRooms = state.selectedPlaceId === 'all'
      ? state.rooms
      : state.rooms.filter(function (r) { return String(r.id) === String(state.selectedPlaceId); });
    var isSingleSuite = state.selectedPlaceId !== 'all';

    stage.innerHTML = '';

    // Weekday header
    var dowRow = document.createElement('div');
    dowRow.className = 'cal-mgrid-dow';
    DOW_PT.forEach(function (d, i) {
      var sp = document.createElement('span');
      if (i === 0 || i === 6) sp.className = 'wknd';
      sp.textContent = d;
      dowRow.appendChild(sp);
    });
    stage.appendChild(dowRow);

    // Day blocks grid
    var grid = document.createElement('div');
    grid.className = 'cal-mgrid';

    for (var i = 0; i < range.totalCells; i++) {
      var iso = addDaysIso(range.startDate, i);
      var p = iso.split('-').map(Number);
      var inMonth = (p[0] === state.year && (p[1] - 1) === state.month);
      var dow = i % 7;
      var isWknd = dow === 0 || dow === 6;
      var isToday = iso === today;
      var inHl = state.highlightWindow && iso >= state.highlightWindow.checkIn && iso < state.highlightWindow.checkOut;

      // Active bookings occupying this night
      var dayBookings = state.bookings.filter(function (b) {
        if (b.status === 'canceled') return false;
        if (isSingleSuite && String(b.placeId) !== String(state.selectedPlaceId)) return false;
        return b.checkIn <= iso && b.checkOut > iso;
      });

      var busyRoomIds = new Set(dayBookings.map(function (b) { return String(b.placeId); }));
      var freeCount = Math.max(0, targetRooms.length - busyRoomIds.size);

      var block = document.createElement('div');
      block.className = 'cal-day-block' +
        (!inMonth ? ' out-month' : '') +
        (isWknd ? ' wknd' : '') +
        (isToday ? ' is-today' : '') +
        (inHl ? ' in-hl' : '') +
        (isSingleSuite ? (freeCount > 0 ? ' suite-free' : ' suite-busy') : '');

      var availBadgeHtml = '';
      if (isSingleSuite) {
        availBadgeHtml = freeCount > 0
          ? '<span class="cal-db-avail">Livre</span>'
          : '<span class="cal-db-avail zero">Ocupada</span>';
      } else {
        var cls = freeCount === 0 ? ' zero' : (freeCount <= 2 ? ' low' : '');
        var txt = freeCount === 0 ? 'Lotado' : (freeCount === 1 ? '1 livre' : freeCount + ' livres');
        availBadgeHtml = '<span class="cal-db-avail' + cls + '">' + txt + '</span>';
      }

      var top = document.createElement('div');
      top.className = 'cal-db-top';
      top.innerHTML = '<span class="cal-db-num">' + p[2] + '</span>' + availBadgeHtml;
      block.appendChild(top);

      var evWrap = document.createElement('div');
      evWrap.className = 'cal-db-events';

      var maxVisible = isSingleSuite ? 2 : 3;
      dayBookings.slice(0, maxVisible).forEach(function (b) {
        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var rm = getRoomById(b.placeId);
        var rmLabel = rm ? shortRoomName(rm) : '';
        var pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'cal-ev-pill ' + meta.cls;
        pill.innerHTML =
          (!isSingleSuite && rmLabel ? '<span class="cal-ev-suite">' + escHtml(rmLabel) + '</span>' : '') +
          '<span class="cal-ev-name">' + escHtml(b.guestName) + '</span>';
        pill.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openDetailDrawer(b);
        });
        evWrap.appendChild(pill);
      });

      if (dayBookings.length > maxVisible) {
        var more = document.createElement('div');
        more.className = 'cal-ev-more';
        more.textContent = '+' + (dayBookings.length - maxVisible) + ' reserva(s)';
        evWrap.appendChild(more);
      }

      block.appendChild(evWrap);
      block.addEventListener('click', (function (dayIso, bookingsForDay) {
        return function () { openDayDrawer(dayIso, bookingsForDay); };
      })(iso, dayBookings));

      grid.appendChild(block);
    }

    stage.appendChild(grid);
  }

  // ── VIEW B: POR SUÍTE (BLOCO FIXO DE 14 DIAS — LIMPO E SEM SCROLL COMPLEXO) ──
  function renderSuite14Grid(stage) {
    var today = todayIso();
    var days = [];
    for (var i = 0; i < 14; i++) {
      var iso = addDaysIso(state.suitesStart, i);
      var p = iso.split('-').map(Number);
      var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
      var dow = d.getUTCDay();
      days.push({
        iso: iso,
        day: p[2],
        month: MON_SHORT[p[1] - 1],
        dow: DOW_PT[dow],
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === today,
      });
    }

    var targetRooms = state.selectedPlaceId === 'all'
      ? state.rooms
      : state.rooms.filter(function (r) { return String(r.id) === String(state.selectedPlaceId); });

    stage.innerHTML = '<div class="cal-sgrid-wrap"><div class="cal-matrix cal-sgrid" id="cal-sgrid-matrix"></div></div>';
    var matrix = $('cal-sgrid-matrix');

    var headRow = document.createElement('div');
    headRow.className = 'cal-row cal-row-head';
    headRow.style.top = '0';
    var corner = document.createElement('div');
    corner.className = 'cal-corner';
    corner.innerHTML = '<strong>Suítes (' + targetRooms.length + ')</strong><span>14 dias</span>';
    headRow.appendChild(corner);

    days.forEach(function (day) {
      var busy = 0;
      targetRooms.forEach(function (r) {
        if (state.bookings.some(function (b) {
          return String(b.placeId) === String(r.id) && b.status !== 'canceled' && b.checkIn <= day.iso && b.checkOut > day.iso;
        })) busy++;
      });
      var free = Math.max(0, targetRooms.length - busy);
      var freeCls = free === 0 ? ' zero' : (free <= 2 ? ' low' : '');
      var inHl = state.highlightWindow && day.iso >= state.highlightWindow.checkIn && day.iso < state.highlightWindow.checkOut;

      var hd = document.createElement('div');
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inHl ? ' in-search' : '');
      hd.innerHTML =
        '<span class="cal-day-dow">' + day.dow + '</span>' +
        '<span class="cal-day-num">' + String(day.day).padStart(2, '0') + '</span>' +
        '<span class="cal-day-free' + freeCls + '">' + free + '</span>';
      headRow.appendChild(hd);
    });
    matrix.appendChild(headRow);

    var windowStart = days[0].iso;
    var windowEnd = addDaysIso(days[days.length - 1].iso, 1);

    targetRooms.forEach(function (room) {
      var row = document.createElement('div');
      row.className = 'cal-row cal-room-row';

      var thumb = room.imageUrl
        ? '<img src="' + escHtml(room.imageUrl) + '" alt="" class="cal-room-thumb" loading="lazy">'
        : '<span class="cal-room-num">' + String(room.code || '').padStart(2, '0') + '</span>';

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-row-inner">' +
          thumb +
          '<div class="cal-room-info">' +
            '<div class="cal-room-top"><span class="cal-room-title">' + escHtml(shortRoomName(room)) + '</span></div>' +
            '<div class="cal-room-meta"><span>até ' + (room.capacity || 2) + ' pax</span></div>' +
          '</div>' +
        '</div>';
      row.appendChild(roomCell);

      days.forEach(function (day) {
        var cell = document.createElement('div');
        var inHl = state.highlightWindow && day.iso >= state.highlightWindow.checkIn && day.iso < state.highlightWindow.checkOut;
        cell.className = 'cal-cell' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inHl ? ' in-search' : '');
        row.appendChild(cell);
      });

      var barsLayer = document.createElement('div');
      barsLayer.className = 'cal-bars-layer';

      state.bookings.filter(function (b) {
        return String(b.placeId) === String(room.id) && b.status !== 'canceled' && b.checkOut > windowStart && b.checkIn < windowEnd;
      }).forEach(function (b) {
        var clippedStart = b.checkIn < windowStart;
        var clippedEnd = b.checkOut > windowEnd;
        var effStart = clippedStart ? windowStart : b.checkIn;
        var effEnd = clippedEnd ? windowEnd : b.checkOut;
        var leftUnits = clippedStart ? 0 : (diffDaysIso(windowStart, effStart) + 0.34);
        var rightUnits = clippedEnd ? 14 : (diffDaysIso(windowStart, effEnd) + 0.26);
        var widthUnits = Math.max(0.58, rightUnits - leftUnits);

        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'cal-bar ' + meta.cls + (clippedStart ? ' clip-l' : '') + (clippedEnd ? ' clip-r' : '');
        bar.style.left = ((leftUnits / 14) * 100).toFixed(4) + '%';
        bar.style.width = ((widthUnits / 14) * 100).toFixed(4) + '%';
        bar.innerHTML =
          '<span class="cal-bar-label">' + escHtml(b.guestName) + '</span>' +
          '<span class="cal-bar-nights">' + b.nights + 'n</span>';
        bar.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openDetailDrawer(b);
        });
        barsLayer.appendChild(bar);
      });

      row.appendChild(barsLayer);
      matrix.appendChild(row);
    });
  }

  // ── DAY SUMMARY DRAWER (CLICKING ANY DAY BLOCK) ──
  function openDayDrawer(dayIso, dayBookings) {
    var backdrop = $('cal-detail-modal');
    if (!backdrop) return;

    var p = dayIso.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    var dowName = DOW_PT[dt.getUTCDay()];
    var busyByRoom = {};
    dayBookings.forEach(function (b) { busyByRoom[String(b.placeId)] = b; });

    var freeRooms = state.rooms.filter(function (r) { return !busyByRoom[String(r.id)]; });
    var busyRooms = state.rooms.filter(function (r) { return Boolean(busyByRoom[String(r.id)]); });

    $('cd-badge').className = freeRooms.length > 0 ? 'pill pill-ok' : 'pill pill-danger';
    $('cd-badge').textContent = freeRooms.length > 0 ? (freeRooms.length + ' livres') : 'Lotado';
    $('cd-code').textContent = '';
    $('cd-title').textContent = dowName + ', ' + p[2] + ' de ' + MON_FULL[p[1] - 1];
    $('cd-sub').textContent = freeRooms.length + ' suíte(s) disponível(is) · ' + busyRooms.length + ' ocupada(s)';

    var bodyHtml = '';

    if (freeRooms.length) {
      bodyHtml += '<div class="cal-section-block"><div class="cal-detail-lbl">Suítes livres nesta noite (' + freeRooms.length + ')</div><div class="cal-day-suite-list">';
      freeRooms.forEach(function (r) {
        var thumb = r.imageUrl
          ? '<img src="' + escHtml(r.imageUrl) + '" alt="" class="cal-room-thumb">'
          : '<span class="cal-room-num">' + String(r.code || '').padStart(2, '0') + '</span>';
        bodyHtml +=
          '<div class="cal-day-suite-row free">' +
            thumb +
            '<div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13.5px">Suíte ' + escHtml(shortRoomName(r)) + '</div><div style="font-size:11.5px;color:var(--ink-3)">até ' + (r.capacity || 2) + ' pessoas</div></div>' +
            '<span class="cal-room-tag ok">Livre</span>' +
          '</div>';
      });
      bodyHtml += '</div></div>';
    }

    if (busyRooms.length) {
      bodyHtml += '<div class="cal-section-block"><div class="cal-detail-lbl">Reservas &amp; Bloqueios (' + busyRooms.length + ')</div><div class="cal-day-suite-list">';
      busyRooms.forEach(function (r) {
        var b = busyByRoom[String(r.id)];
        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var thumb = r.imageUrl
          ? '<img src="' + escHtml(r.imageUrl) + '" alt="" class="cal-room-thumb">'
          : '<span class="cal-room-num">' + String(r.code || '').padStart(2, '0') + '</span>';
        bodyHtml +=
          '<div class="cal-day-suite-row busy" data-open-booking="' + escHtml(b.id) + '">' +
            thumb +
            '<div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px">' + escHtml(b.guestName) + '</div>' +
            '<div style="font-size:11.5px;color:var(--ink-3)">Suíte ' + escHtml(shortRoomName(r)) + ' · ' + formatDateBR(b.checkIn).slice(0, 5) + ' → ' + formatDateBR(b.checkOut).slice(0, 5) + '</div></div>' +
            '<span class="pill ' + meta.pill + '" style="font-size:10.5px">' + meta.label + '</span>' +
          '</div>';
      });
      bodyHtml += '</div></div>';
    }

    $('cd-body').innerHTML = bodyHtml;
    $('cd-body').querySelectorAll('[data-open-booking]').forEach(function (el) {
      el.addEventListener('click', function () {
        var b = dayBookings.find(function (x) { return String(x.id) === el.dataset.openBooking; });
        if (b) openDetailDrawer(b);
      });
    });

    $('cd-foot').innerHTML =
      '<button type="button" class="btn btn-brand btn-sm" id="cd-sim-from-day"><svg class="ico ico-sm"><use href="#i-sparkles"/></svg> Simular cotação a partir deste dia</button>';

    if ($('cd-sim-from-day')) {
      $('cd-sim-from-day').addEventListener('click', function () {
        closeDrawer();
        initSimulator();
        if ($('sim-in')) $('sim-in').value = dayIso;
        if ($('sim-out')) $('sim-out').value = addDaysIso(dayIso, 2);
        updateSimNightsBadge();
        bridge().showScreen('simulator');
        runSimulator();
      });
    }

    backdrop.classList.add('active');
  }

  // ── RESERVATION DETAIL DRAWER ──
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

  // =========================================================================
  // 2. SIMULADOR & COTAÇÃO (DEDICATED INTERACTIVE SCREEN + PANORAMA DA ÉPOCA)
  // =========================================================================
  // ── VISUAL CLICK-START → CLICK-END DATE RANGE PICKER (SIMULADOR) ──
  var picker = {
    open: false,
    year: nowDate.getFullYear(),
    month: nowDate.getMonth(),
    tempStart: null,
    hoverIso: null,
  };

  function syncRangeButtonUI() {
    var cIn = $('sim-in')?.value;
    var cOut = $('sim-out')?.value;
    if ($('sim-rb-in')) $('sim-rb-in').textContent = cIn ? formatDateBR(cIn) : 'Check-in';
    if ($('sim-rb-out')) $('sim-rb-out').textContent = cOut ? formatDateBR(cOut) : 'Check-out';
    if ($('sim-rb-hint')) {
      if (cIn && cOut && cOut > cIn) {
        var n = diffDaysIso(cIn, cOut);
        $('sim-rb-hint').textContent = n + (n === 1 ? ' noite' : ' noites');
      } else {
        $('sim-rb-hint').textContent = 'Escolher';
      }
    }
    updateSimNightsBadge();
  }

  function updateRangePickerClasses() {
    var grid = $('srp-grid');
    if (!grid) return;
    var curIn = picker.tempStart || $('sim-in')?.value || '';
    var curOut = picker.tempStart
      ? (picker.hoverIso && picker.hoverIso > picker.tempStart ? picker.hoverIso : '')
      : ($('sim-out')?.value || '');

    grid.querySelectorAll('.srp-day').forEach(function (btn) {
      var iso = btn.dataset.iso;
      btn.classList.toggle('is-start', iso === curIn);
      btn.classList.toggle('is-end', Boolean(curOut && iso === curOut));
      btn.classList.toggle('in-range', Boolean(curIn && curOut && iso > curIn && iso < curOut));
    });
  }

  function renderRangePickerGrid() {
    var grid = $('srp-grid');
    var lbl = $('srp-month-lbl');
    var hint = $('srp-step-hint');
    if (!grid || !lbl) return;

    lbl.textContent = MON_FULL[picker.month] + ' ' + picker.year;
    if (hint) {
      hint.textContent = picker.tempStart
        ? ('2. Agora clique na data de Check-out (após ' + formatDateBR(picker.tempStart) + ')')
        : '1. Clique na data de Check-in';
    }

    var first = new Date(Date.UTC(picker.year, picker.month, 1));
    var daysInMonth = new Date(Date.UTC(picker.year, picker.month + 1, 0)).getUTCDate();
    var startPad = first.getUTCDay();
    var today = todayIso();

    grid.innerHTML = '';
    for (var s = 0; s < startPad; s++) {
      var empty = document.createElement('span');
      empty.className = 'srp-empty';
      grid.appendChild(empty);
    }

    for (var d = 1; d <= daysInMonth; d++) {
      var iso = picker.year + '-' + String(picker.month + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      var isPast = iso < today;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'srp-day' + (iso === today ? ' is-today' : '');
      btn.dataset.iso = iso;
      btn.textContent = String(d);
      btn.disabled = isPast;

      btn.addEventListener('mouseenter', (function (targetIso) {
        return function () {
          if (picker.tempStart && targetIso > picker.tempStart && picker.hoverIso !== targetIso) {
            picker.hoverIso = targetIso;
            updateRangePickerClasses();
          }
        };
      })(iso));

      btn.addEventListener('click', (function (targetIso) {
        return function (ev) {
          ev.stopPropagation();
          if (!picker.tempStart || targetIso <= picker.tempStart) {
            picker.tempStart = targetIso;
            picker.hoverIso = null;
            if (hint) hint.textContent = '2. Agora clique na data de Check-out (após ' + formatDateBR(picker.tempStart) + ')';
            updateRangePickerClasses();
          } else {
            if ($('sim-in')) $('sim-in').value = picker.tempStart;
            if ($('sim-out')) $('sim-out').value = targetIso;
            picker.tempStart = null;
            picker.hoverIso = null;
            syncRangeButtonUI();
            closeRangePicker();
          }
        };
      })(iso));

      grid.appendChild(btn);
    }

    updateRangePickerClasses();
  }

  function openRangePicker() {
    var pop = $('sim-range-pop');
    if (!pop) return;
    var cIn = $('sim-in')?.value;
    if (cIn && cIn.length >= 10) {
      var p = cIn.split('-').map(Number);
      picker.year = p[0];
      picker.month = p[1] - 1;
    }
    picker.tempStart = null;
    picker.hoverIso = null;
    picker.open = true;
    pop.style.display = 'block';
    if ($('sim-range-btn')) $('sim-range-btn').setAttribute('aria-expanded', 'true');
    renderRangePickerGrid();
  }

  function closeRangePicker() {
    var pop = $('sim-range-pop');
    if (pop) pop.style.display = 'none';
    picker.open = false;
    picker.tempStart = null;
    picker.hoverIso = null;
    if ($('sim-range-btn')) $('sim-range-btn').setAttribute('aria-expanded', 'false');
  }

  function updateSimNightsBadge() {
    var badge = $('sim-nights-badge');
    if (!badge) return;
    var cIn = $('sim-in')?.value;
    var cOut = $('sim-out')?.value;
    if (cIn && cOut && cOut > cIn) {
      var n = diffDaysIso(cIn, cOut);
      badge.textContent = n + (n === 1 ? ' noite' : ' noites');
    } else {
      badge.textContent = 'Datas inválidas';
    }
  }

  function applySimPreset(preset) {
    var today = todayIso();
    var now = new Date();
    var dow = now.getDay();
    var cIn, cOut;

    if (preset === 'this-wknd') {
      cIn = addDaysIso(today, (5 - dow + 7) % 7);
      cOut = addDaysIso(cIn, 2);
    } else if (preset === 'next-wknd') {
      cIn = addDaysIso(today, ((5 - dow + 7) % 7) + 7);
      cOut = addDaysIso(cIn, 2);
    } else if (preset === '3-nights') {
      cIn = addDaysIso(today, 1);
      cOut = addDaysIso(cIn, 3);
    } else if (preset === '7-nights') {
      cIn = addDaysIso(today, 1);
      cOut = addDaysIso(cIn, 7);
    }

    if (cIn && cOut) {
      if ($('sim-in')) $('sim-in').value = cIn;
      if ($('sim-out')) $('sim-out').value = cOut;
      syncRangeButtonUI();
    }
  }

  function renderSimChildAges() {
    var wrap = $('sim-children-ages-wrap');
    if (!wrap) return;
    if (sim.children <= 0) {
      wrap.style.display = 'none';
      wrap.innerHTML = '';
      return;
    }
    while (sim.childAges.length < sim.children) sim.childAges.push(6);
    while (sim.childAges.length > sim.children) sim.childAges.pop();

    wrap.style.display = 'flex';
    wrap.innerHTML = '';

    var lbl = document.createElement('span');
    lbl.className = 'sim-presets-lbl';
    lbl.textContent = 'Faixa etária:';
    wrap.appendChild(lbl);

    var opts = [
      { age: 1, label: '0–2 (isento)' },
      { age: 6, label: '3–10 (+R$ 90)' },
      { age: 12, label: '11+ (+R$ 120)' },
    ];

    sim.childAges.forEach(function (ageVal, idx) {
      var chip = document.createElement('div');
      chip.className = 'sim-age-chip';
      chip.innerHTML = '<span>Criança ' + (idx + 1) + '</span>';
      var seg = document.createElement('div');
      seg.className = 'sim-age-seg';

      opts.forEach(function (o) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'sim-age-opt' + (ageVal === o.age ? ' active' : '');
        b.textContent = o.label;
        b.addEventListener('click', function () {
          sim.childAges[idx] = o.age;
          renderSimChildAges();
        });
        seg.appendChild(b);
      });

      chip.appendChild(seg);
      wrap.appendChild(chip);
    });
  }

  function buildSimWhatsAppMessage(rec, suite) {
    if (!rec || !suite) return '';
    var parts = [];
    if (sim.includeGreeting) {
      var greet = rec.guestName ? ('Olá, ' + rec.guestName + '! Tudo bem? 😊') : 'Olá! Tudo bem? 😊';
      parts.push(greet);
      parts.push('Temos disponibilidade para as datas solicitadas! A melhor opção para o seu grupo é a *Suíte ' + suite.name + '*:');
      parts.push('');
    }
    if (suite.baseQuoteText) {
      parts.push(suite.baseQuoteText);
    } else {
      parts.push('📅 Check-in: ' + rec.checkInBR + ' (a partir das 14h)');
      parts.push('📅 Check-out: ' + rec.checkOutBR + ' (até as 12h)');
      parts.push('✨ Suíte: ' + suite.name + ' (até ' + suite.capacity + ' pessoas)');
      parts.push('⚠️ Período fora da tabela automática — confirmar valor com a recepção.');
    }
    if (sim.includeLink && suite.link) {
      parts.push('');
      parts.push('📸 Ver fotos e detalhes da Suíte ' + suite.name + ':');
      parts.push(suite.link);
    }
    if (sim.includeGreeting) {
      parts.push('');
      parts.push('Ficou alguma dúvida ou podemos garantir essa reserva para você? 🏡✨');
    }
    return parts.join('\n');
  }

  function runSimulator() {
    var checkIn = $('sim-in')?.value;
    var checkOut = $('sim-out')?.value;
    var guestName = ($('sim-name')?.value || '').trim();

    if (!checkIn || !checkOut || checkOut <= checkIn) {
      bridge().showToast('Informe check-in e check-out válidos', 'error');
      return;
    }

    var btn = $('sim-go-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Consultando Hospedin...'; }

    var resBox = $('sim-results');
    if (resBox) {
      resBox.innerHTML = '<div class="cal-skeleton-wrap"><div class="cal-skel-row head"></div><div class="cal-skel-row"></div><div class="cal-skel-row"></div></div>';
    }

    var nights = Math.max(1, diffDaysIso(checkIn, checkOut));
    var ctxStart = addDaysIso(checkIn, -4);
    var ctxDays = Math.max(14, Math.min(21, nights + 10));
    var ctxEnd = addDaysIso(ctxStart, ctxDays);

    Promise.all([
      bridge().api('/admin/calendar/recommend', {
        method: 'POST',
        body: {
          checkIn: checkIn,
          checkOut: checkOut,
          adults: sim.adults,
          childrenAges: sim.childAges.slice(0, sim.children),
          guestName: guestName,
        },
      }),
      bridge().api('/admin/calendar?start=' + encodeURIComponent(ctxStart) + '&end=' + encodeURIComponent(ctxEnd))
        .catch(function () { return null; }),
    ]).then(function (results) {
      var d = results[0];
      var calD = results[1];
      if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="ico ico-sm"><use href="#i-sparkles"/></svg> Consultar &amp; Cotar'; }
      if (!d || !d.ok) {
        bridge().showToast((d && d.error) || 'Não foi possível consultar o Hospedin', 'error');
        return;
      }
      sim.rec = d;
      sim.calData = (calD && calD.ok) ? { startDate: ctxStart, daysCount: ctxDays, rooms: calD.rooms || [], bookings: calD.bookings || [] } : null;
      sim.selectedSuiteName = d.bestSuite ? d.bestSuite.name : null;
      renderSimResults();
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="ico ico-sm"><use href="#i-sparkles"/></svg> Consultar &amp; Cotar'; }
      bridge().showToast('Erro de conexão ao consultar vagas', 'error');
    });
  }

  function renderSimContextCalendar(container, rec, activeSuiteName) {
    if (!container || !sim.calData || !sim.calData.rooms.length) return;
    var cd = sim.calData;
    var today = todayIso();
    var days = [];
    for (var i = 0; i < cd.daysCount; i++) {
      var iso = addDaysIso(cd.startDate, i);
      var p = iso.split('-').map(Number);
      var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
      var dow = d.getUTCDay();
      days.push({
        iso: iso,
        day: p[2],
        dow: DOW_PT[dow],
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === today,
      });
    }

    var totalSlots = cd.rooms.length * days.length;
    var busySlots = 0;
    cd.rooms.forEach(function (r) {
      days.forEach(function (day) {
        if (cd.bookings.some(function (b) {
          return String(b.placeId) === String(r.id) && b.status !== 'canceled' && b.checkIn <= day.iso && b.checkOut > day.iso;
        })) busySlots++;
      });
    });
    var occPct = totalSlots > 0 ? Math.round((busySlots / totalSlots) * 100) : 0;

    var card = document.createElement('section');
    card.className = 'sim-cal-card';
    card.innerHTML =
      '<div class="sim-cal-head">' +
        '<div>' +
          '<div class="sim-cal-title">' +
            '<svg class="ico ico-sm"><use href="#i-calendar"/></svg>' +
            'Panorama da época (' + formatDateBR(days[0].iso).slice(0, 5) + ' a ' + formatDateBR(days[days.length - 1].iso).slice(0, 5) + ')' +
            '<span class="cal-ikpi" style="margin-left:4px">Ocupação <strong>' + occPct + '%</strong></span>' +
          '</div>' +
          '<div class="sim-cal-sub">Datas consultadas em verde (' + rec.checkInBR + ' → ' + rec.checkOutBR + ').</div>' +
        '</div>' +
        '<button type="button" class="btn btn-ghost btn-sm" id="sim-cal-open-full"><svg class="ico ico-sm"><use href="#i-external"/></svg> Ver mês no Calendário</button>' +
      '</div>' +
      '<div class="sim-cal-scroll"><div class="cal-matrix sim-cal-matrix" id="sim-cal-matrix"></div></div>';

    container.appendChild(card);

    var openFullBtn = card.querySelector('#sim-cal-open-full');
    if (openFullBtn) {
      openFullBtn.addEventListener('click', function () {
        jumpToCalendarDates(rec.checkIn, rec.checkOut, activeSuiteName || null);
      });
    }

    var matrix = card.querySelector('#sim-cal-matrix');
    matrix.style.setProperty('--sim-days', String(days.length));

    var headRow = document.createElement('div');
    headRow.className = 'cal-row cal-row-head';
    headRow.style.top = '0';
    var corner = document.createElement('div');
    corner.className = 'cal-corner';
    corner.innerHTML = '<strong>Suítes (' + cd.rooms.length + ')</strong><span>Livres por dia</span>';
    headRow.appendChild(corner);

    days.forEach(function (day) {
      var busyCount = 0;
      cd.rooms.forEach(function (room) {
        if (cd.bookings.some(function (b) {
          return String(b.placeId) === String(room.id) && b.status !== 'canceled' && b.checkIn <= day.iso && b.checkOut > day.iso;
        })) busyCount++;
      });
      var freeCount = Math.max(0, cd.rooms.length - busyCount);
      var inSearch = day.iso >= rec.checkIn && day.iso < rec.checkOut;

      var hd = document.createElement('div');
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
      var freeCls = freeCount === 0 ? ' zero' : (freeCount <= 2 ? ' low' : '');
      hd.innerHTML =
        '<span class="cal-day-dow">' + day.dow + '</span>' +
        '<span class="cal-day-num">' + String(day.day).padStart(2, '0') + '</span>' +
        '<span class="cal-day-free' + freeCls + '">' + freeCount + '</span>';
      headRow.appendChild(hd);
    });
    matrix.appendChild(headRow);

    var windowStart = days[0].iso;
    var windowEnd = addDaysIso(days[days.length - 1].iso, 1);
    var availSet = new Set();
    (rec.recommended || []).concat(rec.oversized || []).forEach(function (s) { availSet.add(normName(s.name)); });
    var activeNorm = activeSuiteName ? normName(activeSuiteName) : '';

    cd.rooms.forEach(function (room) {
      var cleanName = shortRoomName(room);
      var rNorm = normName(cleanName);
      var isSel = activeNorm && rNorm === activeNorm;
      var isAvail = availSet.has(rNorm);

      var row = document.createElement('div');
      row.className = 'cal-row cal-room-row' + (isSel ? ' match-best' : (isAvail ? ' match-avail' : ' match-unavail'));

      var sThumb = room.imageUrl
        ? '<img src="' + escHtml(room.imageUrl) + '" alt="" class="cal-room-thumb sm" loading="lazy">'
        : '<span class="cal-room-num">' + String(room.code || '').padStart(2, '0') + '</span>';

      var tag = isSel
        ? '<span class="cal-room-tag best">★</span>'
        : (isAvail ? '<span class="cal-room-tag ok">Livre</span>' : '<span class="cal-room-tag muted">Ocup.</span>');

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-row-inner">' +
          sThumb +
          '<div class="cal-room-info">' +
            '<div class="cal-room-top"><span class="cal-room-title">' + escHtml(cleanName) + '</span>' + tag + '</div>' +
            '<div class="cal-room-meta"><span>até ' + (room.capacity || 2) + ' pax</span></div>' +
          '</div>' +
        '</div>';
      row.appendChild(roomCell);

      days.forEach(function (day) {
        var cell = document.createElement('div');
        var inSearch = day.iso >= rec.checkIn && day.iso < rec.checkOut;
        cell.className = 'cal-cell' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
        row.appendChild(cell);
      });

      var barsLayer = document.createElement('div');
      barsLayer.className = 'cal-bars-layer';

      cd.bookings.filter(function (b) {
        return String(b.placeId) === String(room.id) && b.status !== 'canceled' && b.checkOut > windowStart && b.checkIn < windowEnd;
      }).forEach(function (b) {
        var clippedStart = b.checkIn < windowStart;
        var clippedEnd = b.checkOut > windowEnd;
        var effStart = clippedStart ? windowStart : b.checkIn;
        var effEnd = clippedEnd ? windowEnd : b.checkOut;
        var leftUnits = clippedStart ? 0 : (diffDaysIso(windowStart, effStart) + 0.34);
        var rightUnits = clippedEnd ? days.length : (diffDaysIso(windowStart, effEnd) + 0.26);
        var widthUnits = Math.max(0.58, rightUnits - leftUnits);

        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'cal-bar ' + meta.cls + (clippedStart ? ' clip-l' : '') + (clippedEnd ? ' clip-r' : '');
        bar.style.left = ((leftUnits / days.length) * 100).toFixed(4) + '%';
        bar.style.width = ((widthUnits / days.length) * 100).toFixed(4) + '%';
        bar.innerHTML =
          '<span class="cal-bar-label">' + escHtml(b.guestName) + '</span>' +
          '<span class="cal-bar-nights">' + b.nights + 'n</span>';
        bar.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openDetailDrawer(b);
        });
        barsLayer.appendChild(bar);
      });

      row.appendChild(barsLayer);
      matrix.appendChild(row);
    });
  }

  function renderSimResults() {
    var box = $('sim-results');
    if (!box || !sim.rec) return;

    var rec = sim.rec;
    var allAvail = (rec.recommended || []).concat(rec.oversized || []);

    if (!rec.available || allAvail.length === 0) {
      box.innerHTML =
        '<div class="cal-qs-empty" style="padding:18px 20px">' +
          '<div>' +
            '<strong style="font-size:15px">Nenhuma suíte disponível para ' + rec.checkInBR + ' → ' + rec.checkOutBR + '</strong>' +
            '<div class="cal-qs-sub" style="margin-top:4px">' + rec.nights + ' ' + (rec.nights === 1 ? 'noite' : 'noites') + ' · ' + rec.totalGuests + ' ' + (rec.totalGuests === 1 ? 'pessoa' : 'pessoas') + '</div>' +
          '</div>' +
          '<button type="button" class="btn btn-brand btn-sm" id="sim-view-map-empty">Ver mês no Calendário</button>' +
        '</div>';

      if ($('sim-view-map-empty')) {
        $('sim-view-map-empty').addEventListener('click', function () {
          jumpToCalendarDates(rec.checkIn, rec.checkOut, null);
        });
      }
      renderSimContextCalendar(box, rec, null);
      return;
    }

    var activeSuite = allAvail.find(function (s) { return s.name === sim.selectedSuiteName; }) || rec.bestSuite || allAvail[0];
    var isBest = rec.bestSuite && activeSuite.name === rec.bestSuite.name;
    var msgText = buildSimWhatsAppMessage(rec, activeSuite);

    var thumbHtml = activeSuite.imageUrl
      ? '<img src="' + escHtml(activeSuite.imageUrl) + '" alt="Suíte ' + escHtml(activeSuite.name) + '" class="cal-qs-thumb">'
      : '<div class="cal-qs-thumb-ph">' + escHtml(activeSuite.name.slice(0, 2).toUpperCase()) + '</div>';

    var heroPrice = (activeSuite.quote && activeSuite.quote.ok)
      ? '<div class="cal-qs-price"><strong>' + formatBRL(activeSuite.quote.total) + '</strong><span>' + formatBRL(activeSuite.quote.averageNightly) + '/noite · ' + rec.nights + 'n</span></div>'
      : '<div class="cal-qs-price"><strong>Sob consulta</strong><span>Fora da tabela</span></div>';

    var cardsHtml = (rec.recommended || []).map(function (s) {
      var sel = s.name === activeSuite.name;
      var best = rec.bestSuite && s.name === rec.bestSuite.name;
      var pTxt = (s.quote && s.quote.ok) ? formatBRL(s.quote.total) : 'Sob consulta';
      var t = s.imageUrl
        ? '<img src="' + escHtml(s.imageUrl) + '" alt="" class="cal-qs-thumb" style="width:42px;height:42px">'
        : '<div class="cal-qs-thumb-ph" style="width:42px;height:42px;font-size:13px">' + escHtml(s.name.slice(0, 2).toUpperCase()) + '</div>';
      return '<button type="button" class="sim-suite-card' + (best ? ' best' : '') + (sel ? ' active' : '') + '" data-suite="' + escHtml(s.name) + '">' +
        t +
        '<div class="sim-sc-info">' +
          '<div class="sim-sc-name">Suíte ' + escHtml(s.name) + (best ? ' <span class="cal-qs-best-badge" style="font-size:9.5px;padding:1px 6px">★ Melhor</span>' : '') + '</div>' +
          '<div class="sim-sc-meta">até ' + s.capacity + ' pax · ' + escHtml(s.fitReason) + '</div>' +
        '</div>' +
        '<span class="sim-sc-price">' + pTxt + '</span>' +
      '</button>';
    }).join('');

    var overHtml = (rec.oversized || []).length
      ? '<div class="cal-detail-lbl" style="margin-top:4px">Suítes maiores disponíveis (upgrade)</div>' +
        '<div class="sim-suites-cards">' +
        rec.oversized.map(function (s) {
          var sel = s.name === activeSuite.name;
          var pTxt = (s.quote && s.quote.ok) ? formatBRL(s.quote.total) : 'Sob consulta';
          var t = s.imageUrl
            ? '<img src="' + escHtml(s.imageUrl) + '" alt="" class="cal-qs-thumb" style="width:38px;height:38px">'
            : '<div class="cal-qs-thumb-ph" style="width:38px;height:38px;font-size:12px">' + escHtml(s.name.slice(0, 2).toUpperCase()) + '</div>';
          return '<button type="button" class="sim-suite-card over' + (sel ? ' active' : '') + '" data-suite="' + escHtml(s.name) + '">' +
            t +
            '<div class="sim-sc-info">' +
              '<div class="sim-sc-name">Suíte ' + escHtml(s.name) + '</div>' +
              '<div class="sim-sc-meta">até ' + s.capacity + ' pax · upgrade</div>' +
            '</div>' +
            '<span class="sim-sc-price">' + pTxt + '</span>' +
          '</button>';
        }).join('') + '</div>'
      : '';

    box.innerHTML =
      '<div class="sim-results-grid">' +
        '<div class="sim-suites-col">' +
          '<div class="cal-qs-hero" style="padding:16px 18px">' +
            thumbHtml +
            '<div class="cal-qs-hero-info">' +
              '<div class="cal-qs-badges">' +
                (isBest ? '<span class="cal-qs-best-badge">★ Melhor opção para este grupo</span>' : '<span class="cal-qs-alt-badge">Suíte selecionada</span>') +
                '<span class="cal-qs-fit">' + escHtml(activeSuite.fitReason) + '</span>' +
              '</div>' +
              '<div class="cal-qs-name" style="font-size:18px">Suíte ' + escHtml(activeSuite.name) + ' <small>até ' + activeSuite.capacity + ' pessoas</small></div>' +
              '<div class="cal-qs-dates">' + rec.checkInBR + ' → ' + rec.checkOutBR + ' · ' + rec.nights + ' ' + (rec.nights === 1 ? 'noite' : 'noites') + ' · ' + rec.totalGuests + ' ' + (rec.totalGuests === 1 ? 'pessoa' : 'pessoas') + '</div>' +
            '</div>' +
            heroPrice +
          '</div>' +

          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
            '<div class="cal-detail-lbl">Suítes ideais disponíveis (' + (rec.recommended || []).length + ') — clique para alternar</div>' +
            '<button type="button" class="btn btn-ghost btn-sm" id="sim-view-map"><svg class="ico ico-sm"><use href="#i-calendar"/></svg> Ver mês no Calendário</button>' +
          '</div>' +
          '<div class="sim-suites-cards">' + cardsHtml + '</div>' +
          overHtml +
        '</div>' +

        '<div class="sim-msg-card">' +
          '<div class="cal-qs-msg-head">' +
            '<span class="cal-qs-msg-title">Mensagem de cotação pronta (WhatsApp)</span>' +
            '<div class="cal-qs-toggles">' +
              '<label class="cal-qs-chk"><input type="checkbox" id="sim-chk-link"' + (sim.includeLink ? ' checked' : '') + '> Link fotos</label>' +
              '<label class="cal-qs-chk"><input type="checkbox" id="sim-chk-greet"' + (sim.includeGreeting ? ' checked' : '') + '> Saudação</label>' +
            '</div>' +
          '</div>' +
          '<div class="sim-wa-box">' +
            '<textarea id="sim-wa-textarea" class="sim-wa-textarea" spellcheck="false">' + escHtml(msgText) + '</textarea>' +
          '</div>' +
          '<div class="cal-qs-msg-foot">' +
            (activeSuite.link ? '<a href="' + escHtml(activeSuite.link) + '" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">Abrir catálogo ↗</a>' : '<span></span>') +
            '<button type="button" class="btn btn-brand" id="sim-copy-btn"><svg class="ico ico-sm"><use href="#i-copy"/></svg> Copiar mensagem pronta</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    box.querySelectorAll('.sim-suite-card').forEach(function (card) {
      card.addEventListener('click', function () {
        sim.selectedSuiteName = card.dataset.suite;
        renderSimResults();
      });
    });

    if ($('sim-view-map')) {
      $('sim-view-map').addEventListener('click', function () {
        jumpToCalendarDates(rec.checkIn, rec.checkOut, activeSuite.name);
      });
    }

    if ($('sim-chk-link')) {
      $('sim-chk-link').addEventListener('change', function () {
        sim.includeLink = this.checked;
        if ($('sim-wa-textarea')) $('sim-wa-textarea').value = buildSimWhatsAppMessage(rec, activeSuite);
      });
    }
    if ($('sim-chk-greet')) {
      $('sim-chk-greet').addEventListener('change', function () {
        sim.includeGreeting = this.checked;
        if ($('sim-wa-textarea')) $('sim-wa-textarea').value = buildSimWhatsAppMessage(rec, activeSuite);
      });
    }
    if ($('sim-copy-btn')) {
      $('sim-copy-btn').addEventListener('click', function () {
        var txt = $('sim-wa-textarea') ? $('sim-wa-textarea').value : msgText;
        navigator.clipboard.writeText(txt).then(function () {
          var b = $('sim-copy-btn');
          if (b) {
            b.innerHTML = '<svg class="ico ico-sm"><use href="#i-check"/></svg> Copiada!';
            setTimeout(function () {
              if ($('sim-copy-btn')) $('sim-copy-btn').innerHTML = '<svg class="ico ico-sm"><use href="#i-copy"/></svg> Copiar mensagem pronta';
            }, 1800);
          }
          bridge().showToast('Mensagem de cotação copiada!', 'ok');
        }).catch(function () {
          bridge().showToast('Não foi possível copiar', 'error');
        });
      });
    }

    renderSimContextCalendar(box, rec, activeSuite.name);
  }

  function jumpToCalendarDates(checkIn, checkOut, bestName) {
    var p = checkIn.split('-').map(Number);
    state.year = p[0];
    state.month = p[1] - 1;
    state.suitesStart = addDaysIso(checkIn, -2);
    state.highlightWindow = { checkIn: checkIn, checkOut: checkOut, bestName: bestName };
    bridge().showScreen('calendar');
    load(false);
  }

  function initSimulator() {
    if (sim.initialized) { syncRangeButtonUI(); return; }
    sim.initialized = true;
    if ($('sim-in') && !$('sim-in').value) {
      $('sim-in').value = addDaysIso(todayIso(), 1);
      $('sim-out').value = addDaysIso(todayIso(), 3);
    }
    syncRangeButtonUI();
  }

  // =========================================================================
  // 3. BIND EVENTS
  // =========================================================================
  function bindEvents() {
    if ($('cal-prev')) $('cal-prev').addEventListener('click', function () {
      if (state.mode === 'month') {
        state.month -= 1;
        if (state.month < 0) { state.month = 11; state.year -= 1; }
      } else {
        state.suitesStart = addDaysIso(state.suitesStart, -14);
      }
      load(false);
    });

    if ($('cal-next')) $('cal-next').addEventListener('click', function () {
      if (state.mode === 'month') {
        state.month += 1;
        if (state.month > 11) { state.month = 0; state.year += 1; }
      } else {
        state.suitesStart = addDaysIso(state.suitesStart, 14);
      }
      load(false);
    });

    if ($('cal-today')) $('cal-today').addEventListener('click', function () {
      var n = new Date();
      state.year = n.getFullYear();
      state.month = n.getMonth();
      state.suitesStart = addDaysIso(todayIso(), -1);
      state.highlightWindow = null;
      load(false);
    });

    var modeSeg = $('cal-mode-seg');
    if (modeSeg) {
      modeSeg.querySelectorAll('.cal-seg-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.mode = btn.dataset.mode || 'month';
          load(false);
        });
      });
    }

    if ($('cal-btn-refresh')) $('cal-btn-refresh').addEventListener('click', function () { load(true); });

    if ($('cd-close')) $('cd-close').addEventListener('click', closeDrawer);
    if ($('cal-detail-modal')) {
      $('cal-detail-modal').addEventListener('click', function (ev) {
        if (ev.target === $('cal-detail-modal')) closeDrawer();
      });
    }

    // Simulator events
    if ($('sim-open-calendar')) $('sim-open-calendar').addEventListener('click', function () { bridge().showScreen('calendar'); });
    if ($('sim-range-btn')) $('sim-range-btn').addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (picker.open) closeRangePicker();
      else openRangePicker();
    });
    if ($('srp-prev')) $('srp-prev').addEventListener('click', function (ev) {
      ev.stopPropagation();
      picker.month -= 1;
      if (picker.month < 0) { picker.month = 11; picker.year -= 1; }
      renderRangePickerGrid();
    });
    if ($('srp-next')) $('srp-next').addEventListener('click', function (ev) {
      ev.stopPropagation();
      picker.month += 1;
      if (picker.month > 11) { picker.month = 0; picker.year += 1; }
      renderRangePickerGrid();
    });
    if ($('sim-range-pop')) $('sim-range-pop').addEventListener('click', function (ev) { ev.stopPropagation(); });
    document.addEventListener('click', function () { if (picker.open) closeRangePicker(); });

    document.querySelectorAll('.sim-preset-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('.sim-preset-btn').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        applySimPreset(btn.dataset.preset);
      });
    });

    if ($('sim-ad-minus')) $('sim-ad-minus').addEventListener('click', function () {
      sim.adults = Math.max(1, sim.adults - 1);
      $('sim-ad-val').textContent = String(sim.adults);
    });
    if ($('sim-ad-plus')) $('sim-ad-plus').addEventListener('click', function () {
      sim.adults = Math.min(10, sim.adults + 1);
      $('sim-ad-val').textContent = String(sim.adults);
    });
    if ($('sim-ch-minus')) $('sim-ch-minus').addEventListener('click', function () {
      sim.children = Math.max(0, sim.children - 1);
      $('sim-ch-val').textContent = String(sim.children);
      renderSimChildAges();
    });
    if ($('sim-ch-plus')) $('sim-ch-plus').addEventListener('click', function () {
      sim.children = Math.min(8, sim.children + 1);
      $('sim-ch-val').textContent = String(sim.children);
      renderSimChildAges();
    });
    if ($('sim-go-btn')) $('sim-go-btn').addEventListener('click', runSimulator);

    document.addEventListener('keydown', function (ev) {
      var view = $('view-calendar');
      if (!view || !view.classList.contains('active')) return;
      var tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === 'Escape') closeDrawer();
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); $('cal-prev')?.click(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); $('cal-next')?.click(); }
      else if (ev.key === 'h' || ev.key === 'H') $('cal-today')?.click();
    });
  }

  bindEvents();

  window.HospedinCalendar = {
    load: load,
    initSimulator: initSimulator,
  };

  if ($('view-calendar') && $('view-calendar').classList.contains('active') && localStorage.getItem('admin_token')) {
    load(false);
  }
  if ($('view-simulator') && $('view-simulator').classList.contains('active') && localStorage.getItem('admin_token')) {
    initSimulator();
  }
})();
