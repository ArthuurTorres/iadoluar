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
    highlightWindow: null, // { checkIn, checkOut, bestName } when jumping from Simulator to Map
    fullscreen: false,
    pan: {
      active: false,
      moved: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      scrollLeft: 0,
      scrollTop: 0,
      shiftDays: 0,
    },
  };

  var sim = {
    adults: 2,
    children: 0,
    childAges: [], // representative age per child: 1 (0-2), 6 (3-10), 12 (11+)
    rec: null,
    calData: null, // context calendar window around consulted dates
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

  // =========================================================================
  // 1. MAPA DE RESERVAS (CALENDÁRIO HOSPEDINN)
  // =========================================================================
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
        if (syncTxt) syncTxt.textContent = 'Erro';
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
        syncTxt.textContent = 'Ao vivo' + (hhmm ? ' · ' + hhmm : '');
      } else {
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
    if ($('cal-kpi-free')) $('cal-kpi-free').textContent = String(freeSlots);
    if ($('cal-kpi-in-today')) $('cal-kpi-in-today').textContent = String(checkInsToday.length);
    if ($('cal-kpi-out-today')) $('cal-kpi-out-today').textContent = String(checkOutsToday.length);
    if ($('cal-kpi-in-pill')) {
      $('cal-kpi-in-pill').title = checkInsToday.length ? ('Chegadas hoje: ' + checkInsToday.join(', ')) : 'Nenhuma chegada hoje';
    }
    if ($('cal-kpi-out-pill')) {
      $('cal-kpi-out-pill').title = checkOutsToday.length ? ('Saídas hoje: ' + checkOutsToday.join(', ')) : 'Nenhuma saída hoje';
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
      var inHl = state.highlightWindow && day.iso >= state.highlightWindow.checkIn && day.iso < state.highlightWindow.checkOut;
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inHl ? ' in-search' : '');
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
      var cleanName = room.typeTitle || room.title.replace(/^Suite\s*\d+\s*-\s*/i, '').trim();
      var isBestHl = state.highlightWindow && state.highlightWindow.bestName && normName(cleanName) === normName(state.highlightWindow.bestName);
      var row = document.createElement('div');
      row.className = 'cal-row cal-room-row' + (isBestHl ? ' match-best' : '');
      row.dataset.placeId = String(room.id);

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

      var thumbHtml = room.imageUrl
        ? '<img src="' + escHtml(room.imageUrl) + '" alt="" class="cal-room-thumb" loading="lazy">'
        : '<span class="cal-room-num">' + escHtml(suiteNum) + '</span>';

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-row-inner">' +
          thumbHtml +
          '<div class="cal-room-info">' +
            '<div class="cal-room-top">' +
              '<span class="cal-room-title" title="' + escHtml(room.title) + '">' + escHtml(cleanName) + '</span>' +
              (isBestHl ? '<span class="cal-room-tag best">★ Melhor</span>' : '') +
            '</div>' +
            '<div class="cal-room-meta">' +
              '<span>#' + escHtml(suiteNum) + ' · até ' + (room.capacity || 2) + ' pax</span>' +
              '<span class="cal-room-occ" title="Ocupação no período: ' + roomOccPct + '%">' +
                '<span class="cal-room-occ-bar"><span style="width:' + roomOccPct + '%"></span></span>' +
                roomOccPct + '%' +
              '</span>' +
            '</div>' +
          '</div>' +
        '</div>';
      row.appendChild(roomCell);

      days.forEach(function (day, dayIdx) {
        var cell = document.createElement('div');
        var inHl = state.highlightWindow && day.iso >= state.highlightWindow.checkIn && day.iso < state.highlightWindow.checkOut;
        cell.className = 'cal-cell' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inHl ? ' in-search' : '');
        cell.dataset.dayIdx = String(dayIdx);
        cell.addEventListener('mouseenter', function () { if (!state.pan.active) highlightColumn(dayIdx); });
        row.appendChild(cell);
      });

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
        bar.draggable = false;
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
          if (state.pan.moved) { ev.preventDefault(); return; }
          ev.stopPropagation();
          hideTooltip();
          openDetailDrawer(b);
        });

        bar.addEventListener('mouseenter', function (ev) { if (!state.pan.active) showTooltip(b, ev); });
        bar.addEventListener('mousemove', function (ev) { if (!state.pan.active) moveTooltip(ev); });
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

  // ── UNIVERSAL CLICK-AND-HOLD GRAB-TO-PAN (SCROLL + EDGE DATE-SHIFT) ──
  function initGrabToPan() {
    var scroller = $('cal-matrix-scroll');
    var panPill = $('cal-pan-pill');
    if (!scroller) return;

    scroller.addEventListener('dragstart', function (ev) { ev.preventDefault(); });

    scroller.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      state.pan.active = true;
      state.pan.moved = false;
      state.pan.pointerId = ev.pointerId;
      state.pan.startX = ev.clientX;
      state.pan.startY = ev.clientY;
      state.pan.scrollLeft = scroller.scrollLeft;
      state.pan.scrollTop = scroller.scrollTop;
      state.pan.shiftDays = 0;
      scroller.classList.add('is-grabbing');
      hideTooltip();
    });

    window.addEventListener('pointermove', function (ev) {
      if (!state.pan.active) return;
      var dx = ev.clientX - state.pan.startX;
      var dy = ev.clientY - state.pan.startY;
      if (!state.pan.moved && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
        state.pan.moved = true;
        try { scroller.setPointerCapture(state.pan.pointerId); } catch (e) {}
      }
      if (!state.pan.moved) return;

      ev.preventDefault();
      var maxScrollX = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
      var desiredX = state.pan.scrollLeft - dx;
      scroller.scrollLeft = Math.max(0, Math.min(maxScrollX, desiredX));
      scroller.scrollTop = state.pan.scrollTop - dy;

      // If dragging beyond scroll bounds (or on ultra-wide screen with no overflow), shift dates!
      var overshoot = 0;
      if (desiredX < -36) overshoot = desiredX; // negative = go earlier
      else if (desiredX > maxScrollX + 36) overshoot = desiredX - maxScrollX; // positive = go later

      var daysShift = overshoot !== 0 ? Math.round(overshoot / 52) : 0;
      state.pan.shiftDays = daysShift;

      if (panPill) {
        if (daysShift !== 0) {
          panPill.textContent = daysShift < 0
            ? ('← Solte para voltar ' + Math.abs(daysShift) + (Math.abs(daysShift) === 1 ? ' dia' : ' dias'))
            : ('Solte para avançar ' + daysShift + (daysShift === 1 ? ' dia' : ' dias') + ' →');
          panPill.classList.add('show');
        } else {
          panPill.classList.remove('show');
        }
      }
    }, { passive: false });

    function finishPan() {
      if (!state.pan.active) return;
      var shift = state.pan.shiftDays;
      var wasMoved = state.pan.moved;
      state.pan.active = false;
      state.pan.shiftDays = 0;
      scroller.classList.remove('is-grabbing');
      if (panPill) panPill.classList.remove('show');
      try {
        if (state.pan.pointerId != null) scroller.releasePointerCapture(state.pan.pointerId);
      } catch (e) {}
      state.pan.pointerId = null;

      if (shift !== 0) {
        state.startDate = addDaysIso(state.startDate, shift);
        syncControls();
        load(false);
      }

      if (wasMoved) {
        setTimeout(function () { state.pan.moved = false; }, 60);
      } else {
        state.pan.moved = false;
      }
    }

    window.addEventListener('pointerup', finishPan);
    window.addEventListener('pointercancel', finishPan);
  }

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

  function toggleFullscreen() {
    state.fullscreen = !state.fullscreen;
    var wrap = $('cal-wrap');
    if (wrap) wrap.classList.toggle('is-fullscreen', state.fullscreen);
    var btn = $('cal-btn-fullscreen');
    if (btn) btn.classList.toggle('active', state.fullscreen);
  }

  // =========================================================================
  // 2. SIMULADOR & COTAÇÃO (DEDICATED INTERACTIVE SCREEN)
  // =========================================================================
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
    var dow = now.getDay(); // 0=Sun..6=Sat
    var cIn, cOut;

    if (preset === 'this-wknd') {
      var daysToFri = (5 - dow + 7) % 7;
      cIn = addDaysIso(today, daysToFri);
      cOut = addDaysIso(cIn, 2);
    } else if (preset === 'next-wknd') {
      var daysToNextFri = ((5 - dow + 7) % 7) + 7;
      cIn = addDaysIso(today, daysToNextFri);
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
      updateSimNightsBadge();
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

    // Fetch live recommendation + surrounding 15-day calendar context in parallel
    var nights = Math.max(1, diffDaysIso(checkIn, checkOut));
    var ctxStart = addDaysIso(checkIn, -4);
    var ctxDays = Math.max(15, Math.min(28, nights + 11));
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
        year: p[0],
        monthIdx: p[1] - 1,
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
          '<div class="sim-cal-sub">Datas consultadas em verde (' + rec.checkInBR + ' → ' + rec.checkOutBR + '). Clique em qualquer reserva para ver detalhes.</div>' +
        '</div>' +
        '<button type="button" class="btn btn-ghost btn-sm" id="sim-cal-open-full"><svg class="ico ico-sm"><use href="#i-external"/></svg> Abrir no Mapa Completo</button>' +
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

    // Month band
    var monthRow = document.createElement('div');
    monthRow.className = 'cal-row cal-month-band';
    var mCorner = document.createElement('div');
    mCorner.className = 'cal-corner cal-corner-month';
    mCorner.innerHTML = '<span>Época</span>';
    monthRow.appendChild(mCorner);

    var runs = [];
    days.forEach(function (d) {
      var key = d.year + '-' + d.monthIdx;
      var last = runs[runs.length - 1];
      if (last && last.key === key) last.count++;
      else runs.push({ key: key, label: MON_FULL[d.monthIdx] + ' ' + d.year, count: 1 });
    });
    runs.forEach(function (run) {
      var sp = document.createElement('div');
      sp.className = 'cal-month-span';
      sp.style.gridColumn = 'span ' + run.count;
      sp.textContent = run.label;
      monthRow.appendChild(sp);
    });
    matrix.appendChild(monthRow);

    // Day headers
    var headRow = document.createElement('div');
    headRow.className = 'cal-row cal-row-head';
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
      var occRatio = cd.rooms.length > 0 ? Math.round((busyCount / cd.rooms.length) * 100) : 0;
      var inSearch = day.iso >= rec.checkIn && day.iso < rec.checkOut;

      var hd = document.createElement('div');
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
      var freeCls = freeCount === 0 ? ' zero' : (freeCount <= 2 ? ' low' : '');
      var barCls = occRatio >= 88 ? ' full' : (occRatio >= 50 ? ' mid' : '');
      hd.innerHTML =
        '<span class="cal-day-dow">' + day.dow + '</span>' +
        '<span class="cal-day-num">' + String(day.day).padStart(2, '0') + '</span>' +
        '<span class="cal-day-free' + freeCls + '">' + freeCount + '</span>' +
        '<span class="cal-day-meter"><span class="cal-day-meter-fill' + barCls + '" style="width:' + occRatio + '%"></span></span>';
      headRow.appendChild(hd);
    });
    matrix.appendChild(headRow);

    // Suite rows
    var windowStart = days[0].iso;
    var windowEnd = addDaysIso(days[days.length - 1].iso, 1);
    var availSet = new Set();
    (rec.recommended || []).concat(rec.oversized || []).forEach(function (s) { availSet.add(normName(s.name)); });
    var activeNorm = activeSuiteName ? normName(activeSuiteName) : '';

    cd.rooms.forEach(function (room) {
      var cleanName = room.typeTitle || room.title.replace(/^Suite\s*\d+\s*-\s*/i, '').trim();
      var rNorm = normName(cleanName);
      var isSel = activeNorm && rNorm === activeNorm;
      var isAvail = availSet.has(rNorm);

      var row = document.createElement('div');
      row.className = 'cal-row cal-room-row' + (isSel ? ' match-best' : (isAvail ? ' match-avail' : ' match-unavail'));

      var suiteNum = String(room.code || '').padStart(2, '0');
      var tag = isSel
        ? '<span class="cal-room-tag best">★</span>'
        : (isAvail ? '<span class="cal-room-tag ok">Livre</span>' : '<span class="cal-room-tag muted">Ocup.</span>');

      var sThumb = room.imageUrl
        ? '<img src="' + escHtml(room.imageUrl) + '" alt="" class="cal-room-thumb sm" loading="lazy">'
        : '<span class="cal-room-num">' + escHtml(suiteNum) + '</span>';

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-row-inner">' +
          sThumb +
          '<div class="cal-room-info">' +
            '<div class="cal-room-top">' +
              '<span class="cal-room-title">' + escHtml(cleanName) + '</span>' +
              tag +
            '</div>' +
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
        return String(b.placeId) === String(room.id) && b.checkOut > windowStart && b.checkIn < windowEnd;
      }).forEach(function (b) {
        var clippedStart = b.checkIn < windowStart;
        var clippedEnd = b.checkOut > windowEnd;
        var effStart = clippedStart ? windowStart : b.checkIn;
        var effEnd = clippedEnd ? windowEnd : b.checkOut;
        var leftUnits = clippedStart ? 0 : (diffDaysIso(windowStart, effStart) + 0.34);
        var rightUnits = clippedEnd ? days.length : (diffDaysIso(windowStart, effEnd) + 0.26);
        var widthUnits = Math.max(0.58, rightUnits - leftUnits);

        var meta = STATUS_META[b.status] || STATUS_META.reservation;
        var isBlocked = b.status === 'blocked';
        var bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'cal-bar ' + meta.cls + (clippedStart ? ' clip-l' : '') + (clippedEnd ? ' clip-r' : '');
        bar.style.left = ((leftUnits / days.length) * 100).toFixed(4) + '%';
        bar.style.width = ((widthUnits / days.length) * 100).toFixed(4) + '%';
        bar.innerHTML =
          (isBlocked ? '<span class="cal-bar-ico">⊘</span>' : '<span class="cal-bar-av">' + escHtml(initials(b.guestName)) + '</span>') +
          '<span class="cal-bar-label">' + escHtml(b.guestName) + '</span>' +
          '<span class="cal-bar-nights">' + b.nights + 'n</span>';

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
          '<button type="button" class="btn btn-brand btn-sm" id="sim-view-map-empty">Ver datas no Mapa</button>' +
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
          return '<button type="button" class="sim-suite-card over' + (sel ? ' active' : '') + '" data-suite="' + escHtml(s.name) + '">' +
            '<div class="cal-qs-thumb-ph" style="width:38px;height:38px;font-size:12px">' + escHtml(s.name.slice(0, 2).toUpperCase()) + '</div>' +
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
            '<button type="button" class="btn btn-ghost btn-sm" id="sim-view-map"><svg class="ico ico-sm"><use href="#i-calendar"/></svg> Ver datas no Mapa</button>' +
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
    state.highlightWindow = { checkIn: checkIn, checkOut: checkOut, bestName: bestName };
    state.startDate = addDaysIso(checkIn, -2);
    bridge().showScreen('calendar');
    syncControls();
    load(false);
  }

  function initSimulator() {
    if (sim.initialized) return;
    sim.initialized = true;
    if ($('sim-in') && !$('sim-in').value) {
      $('sim-in').value = addDaysIso(todayIso(), 1);
      $('sim-out').value = addDaysIso(todayIso(), 3);
    }
    updateSimNightsBadge();
  }

  // =========================================================================
  // 3. BIND EVENTS
  // =========================================================================
  function bindEvents() {
    // Calendar navigation
    if ($('cal-prev')) $('cal-prev').addEventListener('click', function () {
      state.startDate = addDaysIso(state.startDate, -Math.max(7, Math.floor(state.daysCount / 2)));
      syncControls();
      load(false);
    });
    if ($('cal-next')) $('cal-next').addEventListener('click', function () {
      state.startDate = addDaysIso(state.startDate, Math.max(7, Math.floor(state.daysCount / 2)));
      syncControls();
      load(false);
    });
    if ($('cal-today')) $('cal-today').addEventListener('click', function () {
      state.startDate = addDaysIso(todayIso(), -2);
      state.highlightWindow = null;
      syncControls();
      load(false);
    });
    if ($('cal-start-input')) $('cal-start-input').addEventListener('change', function () {
      if (this.value) { state.startDate = this.value; syncControls(); load(false); }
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
    if ($('cal-btn-open-sim')) $('cal-btn-open-sim').addEventListener('click', function () { bridge().showScreen('simulator'); });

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

    if ($('cal-guest-filter')) {
      $('cal-guest-filter').addEventListener('input', function () {
        state.guestQuery = this.value.trim();
        renderAll();
      });
    }

    if ($('cd-close')) $('cd-close').addEventListener('click', closeDrawer);
    if ($('cal-detail-modal')) {
      $('cal-detail-modal').addEventListener('click', function (ev) {
        if (ev.target === $('cal-detail-modal')) closeDrawer();
      });
    }

    // Simulator events
    if ($('sim-open-calendar')) $('sim-open-calendar').addEventListener('click', function () { bridge().showScreen('calendar'); });
    if ($('sim-in')) $('sim-in').addEventListener('change', updateSimNightsBadge);
    if ($('sim-out')) $('sim-out').addEventListener('change', updateSimNightsBadge);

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

    // Keyboard shortcuts on calendar
    document.addEventListener('keydown', function (ev) {
      var view = $('view-calendar');
      if (!view || !view.classList.contains('active')) return;
      var tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (ev.key === 'Escape') {
        if ($('cal-detail-modal')?.classList.contains('active')) closeDrawer();
        else if (state.fullscreen) toggleFullscreen();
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

    initGrabToPan();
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
