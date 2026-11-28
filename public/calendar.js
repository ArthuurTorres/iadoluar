(function () {
  'use strict';

  var DOW_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  var MON_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  var STATUS_META = {
    reservation: { label: 'Reserva confirmada', cls: 'st-reservation', pill: 'pill-brand' },
    check_in: { label: 'Hospedado (Check-in)', cls: 'st-check_in', pill: 'pill-ok' },
    check_out: { label: 'Check-out realizado', cls: 'st-check_out', pill: 'pill-neutral' },
    blocked: { label: 'Bloqueio Hospedin', cls: 'st-blocked', pill: 'pill-warn' },
    canceled: { label: 'Cancelada', cls: 'st-canceled', pill: 'pill-danger' },
    pre_reserva: { label: 'Pré-reserva (Painel)', cls: 'st-hold-pre', pill: 'pill-info' },
    bloqueio: { label: 'Bloqueio (Painel)', cls: 'st-hold-blk', pill: 'pill-warn' },
  };

  var state = {
    startDate: addDaysIso(todayIso(), -2),
    daysCount: 21,
    rooms: [],
    bookings: [],
    availabilities: {},
    holds: [],
    plannedMoves: [],
    hospedinConnected: false,
    canWriteHospedin: false,
    scope: 'read',
    syncedAt: null,
    warning: null,
    loading: false,
    search: null, // { checkIn, checkOut, guests, quote }
    selection: null, // drag-to-select on empty cells
    dragItem: null, // drag-to-move bar
    resizeItem: null, // drag-to-resize local hold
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
    var parts = String(iso).split('-').map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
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
    var val = (Number(cents || 0) / 100);
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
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

  function buildDaysList() {
    var arr = [];
    for (var i = 0; i < state.daysCount; i++) {
      var iso = addDaysIso(state.startDate, i);
      var p = iso.split('-').map(Number);
      var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
      var dow = d.getUTCDay();
      arr.push({
        iso: iso,
        day: p[2],
        month: MON_PT[p[1] - 1],
        dow: DOW_PT[dow],
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === todayIso(),
      });
    }
    return arr;
  }

  function getRoomById(placeId) {
    return state.rooms.find(function (r) { return String(r.id) === String(placeId); }) || null;
  }

  // Merge Hospedin bookings with plannedMoves so moved items display in their new target slot
  function getEffectiveItems() {
    var moveByBooking = {};
    state.plannedMoves.forEach(function (m) { moveByBooking[m.bookingId] = m; });

    var items = [];
    state.bookings.forEach(function (b) {
      var mv = moveByBooking[b.id];
      items.push({
        kind: 'hospedin',
        id: b.id,
        placeId: mv ? String(mv.toPlaceId) : String(b.placeId),
        checkIn: mv ? mv.toCheckIn : b.checkIn,
        checkOut: mv ? mv.toCheckOut : b.checkOut,
        nights: diffDaysIso(mv ? mv.toCheckIn : b.checkIn, mv ? mv.toCheckOut : b.checkOut),
        status: b.status,
        guestName: b.guestName,
        searchableCode: b.searchableCode,
        isMoved: Boolean(mv),
        plannedMove: mv || null,
        raw: b,
      });
    });

    state.holds.forEach(function (h) {
      items.push({
        kind: 'local',
        id: h.id,
        placeId: String(h.placeId),
        checkIn: h.checkIn,
        checkOut: h.checkOut,
        nights: diffDaysIso(h.checkIn, h.checkOut),
        status: h.kind, // pre_reserva | bloqueio
        guestName: h.guestName,
        searchableCode: h.kind === 'bloqueio' ? 'BLQ' : 'PRÉ',
        isMoved: false,
        plannedMove: null,
        raw: h,
      });
    });

    return items;
  }

  function hasConflict(placeId, checkIn, checkOut, ignoreId) {
    var items = getEffectiveItems();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (ignoreId && it.id === ignoreId) continue;
      if (String(it.placeId) !== String(placeId)) continue;
      if (it.status === 'canceled') continue;
      if (it.checkIn < checkOut && it.checkOut > checkIn) {
        return it;
      }
    }
    return null;
  }

  function isRoomAvailableForWindow(room, checkIn, checkOut, guests) {
    if (guests && room.capacity && guests > room.capacity) return false;
    if (hasConflict(room.id, checkIn, checkOut, null)) return false;

    // Also verify against Hospedin /availabilities map when dates fall inside loaded window
    var ptAvail = state.availabilities && state.availabilities[String(room.placeTypeId)];
    if (ptAvail) {
      var nights = diffDaysIso(checkIn, checkOut);
      for (var i = 0; i < nights; i++) {
        var dt = addDaysIso(checkIn, i);
        if (typeof ptAvail[dt] === 'number' && ptAvail[dt] <= 0) {
          return false;
        }
      }
    }
    return true;
  }

  function load(forceRefresh) {
    if (state.loading) return;
    state.loading = true;

    var pill = $('cal-sync-pill');
    if (pill) {
      pill.className = 'pill pill-neutral';
      pill.textContent = 'Sincronizando...';
    }

    var endDate = addDaysIso(state.startDate, state.daysCount);
    var url = '/admin/calendar?start=' + encodeURIComponent(state.startDate) +
      '&end=' + encodeURIComponent(endDate) +
      (forceRefresh ? '&refresh=1' : '');

    bridge().api(url).then(function (d) {
      state.loading = false;
      if (!d || !d.ok) {
        if (pill) { pill.className = 'pill pill-danger'; pill.textContent = 'Erro de conexão'; }
        bridge().showToast((d && d.error) || 'Erro ao carregar calendário', 'error');
        return;
      }

      state.rooms = d.rooms || [];
      state.bookings = d.bookings || [];
      state.availabilities = d.availabilities || {};
      state.holds = d.holds || [];
      state.plannedMoves = d.plannedMoves || [];
      state.hospedinConnected = Boolean(d.hospedinConnected);
      state.canWriteHospedin = Boolean(d.canWriteHospedin);
      state.scope = d.scope || 'read';
      state.syncedAt = d.syncedAt;
      state.warning = d.warning || null;

      syncControls();
      renderAll();
      if (forceRefresh) bridge().showToast('Calendário sincronizado com o Hospedin', 'ok');
    }).catch(function () {
      state.loading = false;
      if (pill) { pill.className = 'pill pill-danger'; pill.textContent = 'Offline'; }
      bridge().showToast('Falha ao conectar com o servidor', 'error');
    });
  }

  function syncControls() {
    var startInp = $('cal-start-input');
    if (startInp) startInp.value = state.startDate;
    var daysSel = $('cal-days-select');
    if (daysSel) daysSel.value = String(state.daysCount);

    var pill = $('cal-sync-pill');
    if (pill) {
      if (state.hospedinConnected) {
        var hhmm = state.syncedAt ? new Date(state.syncedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
        pill.className = 'pill pill-ok';
        pill.textContent = 'Hospedin · Ao vivo' + (hhmm ? ' (' + hhmm + ')' : '');
        pill.title = state.canWriteHospedin
          ? 'API Hospedin com leitura e escrita'
          : 'API Hospedin conectada em modo leitura (scope: read). Pré-reservas locais e remanejamentos funcionam no painel.';
      } else {
        pill.className = 'pill pill-warn';
        pill.textContent = 'Modo local (sem Hospedin)';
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

  function renderMovesBar() {
    var bar = $('cal-moves-bar');
    if (!bar) return;
    var count = state.plannedMoves.length;
    if (count === 0) {
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'flex';
    $('cal-moves-title').textContent = count === 1
      ? '1 remanejamento planejado para aplicar no Hospedin'
      : count + ' remanejamentos planejados para aplicar no Hospedin';
  }

  function renderKpis(days, items) {
    var totalSlots = state.rooms.length * days.length;
    var occupiedSlots = 0;

    state.rooms.forEach(function (room) {
      days.forEach(function (day) {
        var occupied = items.some(function (it) {
          return String(it.placeId) === String(room.id) &&
            it.status !== 'canceled' &&
            it.checkIn <= day.iso && it.checkOut > day.iso;
        });
        if (occupied) occupiedSlots++;
      });
    });

    var occPct = totalSlots > 0 ? Math.round((occupiedSlots / totalSlots) * 100) : 0;
    var freeSlots = Math.max(0, totalSlots - occupiedSlots);

    if ($('cal-kpi-occ')) $('cal-kpi-occ').textContent = occPct + '%';
    if ($('cal-kpi-free')) $('cal-kpi-free').textContent = String(freeSlots);
    if ($('cal-kpi-bookings')) $('cal-kpi-bookings').textContent = String(state.bookings.length);
    if ($('cal-kpi-holds')) $('cal-kpi-holds').textContent = String(state.holds.length);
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
      return isRoomAvailableForWindow(r, s.checkIn, s.checkOut, s.guests);
    });

    box.style.display = 'flex';
    if (availRooms.length === 0) {
      box.className = 'cal-finder-result empty';
      box.innerHTML = '<span>Nenhuma suíte livre para <strong>' + formatDateBR(s.checkIn) + ' → ' + formatDateBR(s.checkOut) +
        '</strong> (' + nights + ' ' + (nights === 1 ? 'noite' : 'noites') + ', ' + s.guests + ' hóspede' + (s.guests > 1 ? 's' : '') + ').</span>';
      return;
    }

    var names = availRooms.map(function (r) { return r.typeTitle || r.title; }).join(', ');
    var quoteTxt = (s.quote && s.quote.ok)
      ? ' · Diária estimada: <strong>' + formatBRL(s.quote.total) + '</strong> (' + s.quote.nights + 'x)'
      : '';

    box.className = 'cal-finder-result';
    box.innerHTML =
      '<div><strong>' + availRooms.length + ' ' + (availRooms.length === 1 ? 'suíte disponível' : 'suítes disponíveis') + '</strong>' +
      ' (' + formatDateBR(s.checkIn) + ' → ' + formatDateBR(s.checkOut) + ')' + quoteTxt +
      '<div style="font-size:12px;margin-top:2px;opacity:.9">' + escHtml(names) + '</div></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-ghost btn-sm" id="cal-copy-avail">Copiar disponibilidade</button>' +
        '<button type="button" class="btn btn-brand btn-sm" id="cal-quick-hold">Pré-reservar 1ª livre</button>' +
      '</div>';

    var copyBtn = $('cal-copy-avail');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var msg = 'Disponibilidade Casarão do Luar (' + formatDateBR(s.checkIn) + ' a ' + formatDateBR(s.checkOut) +
          ', ' + nights + ' ' + (nights === 1 ? 'noite' : 'noites') + ', ' + s.guests + ' hóspede' + (s.guests > 1 ? 's' : '') + '):\n' +
          'Suítes livres: ' + names +
          (s.quote && s.quote.ok ? '\nValor estimado: ' + formatBRL(s.quote.total) : '');
        navigator.clipboard.writeText(msg).then(function () {
          bridge().showToast('Disponibilidade copiada!', 'ok');
        }).catch(function () {
          bridge().showToast('Não foi possível copiar', 'error');
        });
      });
    }

    var holdBtn = $('cal-quick-hold');
    if (holdBtn) {
      holdBtn.addEventListener('click', function () {
        openCreateModal({
          placeId: availRooms[0].id,
          checkIn: s.checkIn,
          checkOut: s.checkOut,
          adults: s.guests,
        });
      });
    }
  }

  function renderAll() {
    var days = buildDaysList();
    var items = getEffectiveItems();

    renderMovesBar();
    renderKpis(days, items);
    renderFinderResult();

    var matrix = $('cal-matrix');
    if (!matrix) return;

    if (!state.rooms.length) {
      matrix.innerHTML = '<div class="empty-note" style="padding:48px 20px">Nenhuma suíte encontrada.</div>';
      return;
    }

    matrix.style.setProperty('--cal-days', String(days.length));
    matrix.innerHTML = '';

    // 1. Header Row
    var headRow = document.createElement('div');
    headRow.className = 'cal-row cal-row-head';

    var corner = document.createElement('div');
    corner.className = 'cal-corner';
    corner.innerHTML = '<strong>Suítes (' + state.rooms.length + ')</strong><span>' +
      formatDateBR(days[0].iso).slice(0, 5) + ' – ' + formatDateBR(days[days.length - 1].iso).slice(0, 5) + '</span>';
    headRow.appendChild(corner);

    days.forEach(function (day) {
      var freeCount = 0;
      state.rooms.forEach(function (room) {
        var busy = items.some(function (it) {
          return String(it.placeId) === String(room.id) &&
            it.status !== 'canceled' &&
            it.checkIn <= day.iso && it.checkOut > day.iso;
        });
        if (!busy) freeCount++;
      });

      var hd = document.createElement('div');
      var inSearch = state.search && day.iso >= state.search.checkIn && day.iso < state.search.checkOut;
      hd.className = 'cal-day-hd' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
      var freeCls = freeCount === 0 ? ' zero' : (freeCount <= 2 ? ' low' : '');
      hd.innerHTML =
        '<span class="cal-day-dow">' + day.dow + '</span>' +
        '<span class="cal-day-num">' + String(day.day).padStart(2, '0') + '</span>' +
        '<span class="cal-day-mon">' + day.month + '</span>' +
        '<span class="cal-day-free' + freeCls + '" title="' + freeCount + ' de ' + state.rooms.length + ' suítes livres">' + freeCount + '</span>';
      headRow.appendChild(hd);
    });
    matrix.appendChild(headRow);

    // 2. Room Rows
    var windowStart = days[0].iso;
    var windowEnd = addDaysIso(days[days.length - 1].iso, 1);

    state.rooms.forEach(function (room) {
      var row = document.createElement('div');
      var matchCls = '';
      var isAvailSearch = false;
      if (state.search) {
        isAvailSearch = isRoomAvailableForWindow(room, state.search.checkIn, state.search.checkOut, state.search.guests);
        matchCls = isAvailSearch ? ' match-avail' : ' match-unavail';
      }
      row.className = 'cal-row cal-room-row' + matchCls;
      row.dataset.placeId = String(room.id);

      var roomCell = document.createElement('div');
      roomCell.className = 'cal-room-cell';
      roomCell.innerHTML =
        '<div class="cal-room-title" title="' + escHtml(room.title) + '">' + escHtml(room.title) + '</div>' +
        '<div class="cal-room-meta">' +
          '<span>até ' + (room.capacity || 2) + ' pax</span>' +
          (isAvailSearch ? '<span class="cal-room-avail-tag">Livre</span>' : '') +
        '</div>';
      row.appendChild(roomCell);

      days.forEach(function (day, dayIdx) {
        var cell = document.createElement('div');
        var inSearch = state.search && day.iso >= state.search.checkIn && day.iso < state.search.checkOut;
        cell.className = 'cal-cell' + (day.isWeekend ? ' wknd' : '') + (day.isToday ? ' today' : '') + (inSearch ? ' in-search' : '');
        cell.dataset.placeId = String(room.id);
        cell.dataset.date = day.iso;
        cell.dataset.dayIdx = String(dayIdx);

        // Drag-to-select empty cells
        cell.addEventListener('mousedown', function (ev) {
          if (ev.button !== 0) return;
          if (ev.target !== cell) return;
          state.selection = {
            placeId: String(room.id),
            startIdx: dayIdx,
            endIdx: dayIdx,
          };
          highlightSelection();
        });

        cell.addEventListener('mouseenter', function () {
          if (state.selection && state.selection.placeId === String(room.id)) {
            state.selection.endIdx = dayIdx;
            highlightSelection();
          }
          if (state.resizeItem && state.resizeItem.placeId === String(room.id)) {
            state.resizeItem.hoverDate = addDaysIso(day.iso, 1);
            highlightResizePreview();
          }
        });

        // Drop target for dragging bars
        cell.addEventListener('dragover', function (ev) {
          if (!state.dragItem) return;
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'move';
          var targetIn = day.iso;
          var targetOut = addDaysIso(targetIn, state.dragItem.nights);
          var conflict = hasConflict(room.id, targetIn, targetOut, state.dragItem.id);
          clearDropHighlights();
          markDropCells(String(room.id), dayIdx, state.dragItem.nights, !conflict);
        });

        cell.addEventListener('drop', function (ev) {
          if (!state.dragItem) return;
          ev.preventDefault();
          clearDropHighlights();
          var dragged = state.dragItem;
          state.dragItem = null;
          var targetIn = day.iso;
          var targetOut = addDaysIso(targetIn, dragged.nights);
          handleDropMove(dragged, String(room.id), targetIn, targetOut);
        });

        row.appendChild(cell);
      });

      // Bars overlay layer for this room
      var barsLayer = document.createElement('div');
      barsLayer.className = 'cal-bars-layer';

      var roomItems = items.filter(function (it) {
        return String(it.placeId) === String(room.id) &&
          it.checkOut > windowStart && it.checkIn < windowEnd;
      });

      roomItems.forEach(function (it) {
        var clippedStart = it.checkIn < windowStart;
        var clippedEnd = it.checkOut > windowEnd;
        var effStart = clippedStart ? windowStart : it.checkIn;
        var effEnd = clippedEnd ? windowEnd : it.checkOut;

        var startCol = diffDaysIso(windowStart, effStart);
        var endCol = diffDaysIso(windowStart, effEnd);

        // PMS half-day visual alignment: check-in starts at +0.35 of day, check-out ends at +0.35 of checkout day
        var leftUnits = clippedStart ? 0 : (startCol + 0.32);
        var rightUnits = clippedEnd ? days.length : (endCol + 0.28);
        var widthUnits = Math.max(0.55, rightUnits - leftUnits);

        var leftPct = (leftUnits / days.length) * 100;
        var widthPct = (widthUnits / days.length) * 100;

        var meta = STATUS_META[it.status] || STATUS_META.reservation;
        var bar = document.createElement('div');
        bar.className = 'cal-bar ' + meta.cls + (it.isMoved ? ' is-moved' : '');
        bar.style.left = leftPct.toFixed(4) + '%';
        bar.style.width = widthPct.toFixed(4) + '%';
        bar.draggable = true;
        bar.title = it.guestName + ' · ' + formatDateBR(it.checkIn) + ' → ' + formatDateBR(it.checkOut) +
          ' (' + it.nights + ' ' + (it.nights === 1 ? 'noite' : 'noites') + ') · ' + meta.label +
          (it.isMoved ? ' · REMANEJADO' : '');

        bar.innerHTML =
          (it.isMoved ? '<span class="cal-bar-moved-dot" title="Remanejado no painel"></span>' : '') +
          '<span class="cal-bar-label">' + escHtml(it.guestName) + '</span>' +
          (it.searchableCode ? '<span class="cal-bar-code">' + escHtml(it.searchableCode) + '</span>' : '');

        bar.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openDetailModal(it);
        });

        bar.addEventListener('dragstart', function (ev) {
          state.dragItem = it;
          bar.classList.add('dragging');
          ev.dataTransfer.effectAllowed = 'move';
          try { ev.dataTransfer.setData('text/plain', it.id); } catch (e) {}
        });

        bar.addEventListener('dragend', function () {
          bar.classList.remove('dragging');
          state.dragItem = null;
          clearDropHighlights();
        });

        // Right-edge resize handle for local holds
        if (it.kind === 'local' && !clippedEnd) {
          var handle = document.createElement('div');
          handle.className = 'cal-resize-handle';
          handle.title = 'Arraste para alterar o check-out';
          handle.addEventListener('mousedown', function (ev) {
            ev.stopPropagation();
            ev.preventDefault();
            bar.draggable = false;
            state.resizeItem = {
              item: it,
              placeId: String(room.id),
              hoverDate: it.checkOut,
            };
          });
          bar.appendChild(handle);
        }

        barsLayer.appendChild(bar);
      });

      row.appendChild(barsLayer);
      matrix.appendChild(row);
    });
  }

  function highlightSelection() {
    document.querySelectorAll('.cal-cell.selecting').forEach(function (c) { c.classList.remove('selecting'); });
    if (!state.selection) return;
    var minIdx = Math.min(state.selection.startIdx, state.selection.endIdx);
    var maxIdx = Math.max(state.selection.startIdx, state.selection.endIdx);
    var row = document.querySelector('.cal-room-row[data-place-id="' + state.selection.placeId + '"]');
    if (!row) return;
    row.querySelectorAll('.cal-cell').forEach(function (c) {
      var idx = Number(c.dataset.dayIdx);
      if (idx >= minIdx && idx <= maxIdx) c.classList.add('selecting');
    });
  }

  function highlightResizePreview() {
    clearDropHighlights();
    if (!state.resizeItem) return;
    var it = state.resizeItem.item;
    var newOut = state.resizeItem.hoverDate;
    if (!newOut || newOut <= it.checkIn) return;
    var conflict = hasConflict(it.placeId, it.checkIn, newOut, it.id);
    var startIdx = Math.max(0, diffDaysIso(state.startDate, it.checkIn));
    var span = diffDaysIso(addDaysIso(state.startDate, startIdx), newOut);
    markDropCells(it.placeId, startIdx, span, !conflict);
  }

  function clearDropHighlights() {
    document.querySelectorAll('.cal-cell.drop-ok, .cal-cell.drop-bad').forEach(function (c) {
      c.classList.remove('drop-ok', 'drop-bad');
    });
  }

  function markDropCells(placeId, startIdx, nights, ok) {
    var row = document.querySelector('.cal-room-row[data-place-id="' + placeId + '"]');
    if (!row) return;
    var cls = ok ? 'drop-ok' : 'drop-bad';
    row.querySelectorAll('.cal-cell').forEach(function (c) {
      var idx = Number(c.dataset.dayIdx);
      if (idx >= startIdx && idx < startIdx + nights) c.classList.add(cls);
    });
  }

  function handleDropMove(dragged, targetPlaceId, targetIn, targetOut) {
    if (String(dragged.placeId) === String(targetPlaceId) && dragged.checkIn === targetIn && dragged.checkOut === targetOut) {
      return;
    }

    var conflict = hasConflict(targetPlaceId, targetIn, targetOut, dragged.id);
    if (conflict) {
      bridge().showToast('Conflito com "' + conflict.guestName + '" (' + formatDateBR(conflict.checkIn) + '→' + formatDateBR(conflict.checkOut) + ')', 'error');
      return;
    }

    var targetRoom = getRoomById(targetPlaceId);
    var targetTitle = targetRoom ? targetRoom.title : ('Suíte #' + targetPlaceId);

    if (dragged.kind === 'local') {
      bridge().api('/admin/calendar/holds/' + encodeURIComponent(dragged.id), {
        method: 'PUT',
        body: { placeId: targetPlaceId, roomTitle: targetTitle, checkIn: targetIn, checkOut: targetOut },
      }).then(function (d) {
        if (d && d.ok && d.hold) {
          state.holds = state.holds.map(function (h) { return h.id === d.hold.id ? d.hold : h; });
          renderAll();
          bridge().showToast('Pré-reserva movida para ' + targetTitle + ' (' + formatDateBR(targetIn) + ')', 'ok');
        } else {
          bridge().showToast((d && d.error) || 'Erro ao mover pré-reserva', 'error');
        }
      });
      return;
    }

    // Hospedin booking -> save planned move
    var orig = dragged.raw;
    bridge().api('/admin/calendar/moves', {
      method: 'POST',
      body: {
        bookingId: orig.id,
        searchableCode: orig.searchableCode,
        guestName: orig.guestName,
        fromPlaceId: orig.placeId,
        fromRoomTitle: orig.roomTitle,
        fromCheckIn: orig.checkIn,
        fromCheckOut: orig.checkOut,
        toPlaceId: targetPlaceId,
        toRoomTitle: targetTitle,
        toCheckIn: targetIn,
        toCheckOut: targetOut,
      },
    }).then(function (d) {
      if (d && d.ok) {
        state.plannedMoves = d.plannedMoves || [];
        renderAll();
        if (d.removed) {
          bridge().showToast('Reserva devolvida à posição original do Hospedin', 'ok');
        } else {
          bridge().showToast('Remanejamento planejado: ' + targetTitle + ' (' + formatDateBR(targetIn) + ')', 'ok');
        }
      } else {
        bridge().showToast((d && d.error) || 'Erro ao registrar remanejamento', 'error');
      }
    });
  }

  // Global mouseup for drag-to-select and drag-to-resize
  document.addEventListener('mouseup', function () {
    if (state.selection) {
      var sel = state.selection;
      state.selection = null;
      document.querySelectorAll('.cal-cell.selecting').forEach(function (c) { c.classList.remove('selecting'); });
      var minIdx = Math.min(sel.startIdx, sel.endIdx);
      var maxIdx = Math.max(sel.startIdx, sel.endIdx);
      var checkIn = addDaysIso(state.startDate, minIdx);
      var checkOut = addDaysIso(state.startDate, maxIdx + 1);
      openCreateModal({ placeId: sel.placeId, checkIn: checkIn, checkOut: checkOut });
    }

    if (state.resizeItem) {
      var rz = state.resizeItem;
      state.resizeItem = null;
      clearDropHighlights();
      var it = rz.item;
      var newOut = rz.hoverDate;
      if (newOut && newOut > it.checkIn && newOut !== it.checkOut) {
        var conflict = hasConflict(it.placeId, it.checkIn, newOut, it.id);
        if (conflict) {
          bridge().showToast('Não foi possível estender: conflito com "' + conflict.guestName + '"', 'error');
          renderAll();
          return;
        }
        bridge().api('/admin/calendar/holds/' + encodeURIComponent(it.id), {
          method: 'PUT',
          body: { checkOut: newOut },
        }).then(function (d) {
          if (d && d.ok && d.hold) {
            state.holds = state.holds.map(function (h) { return h.id === d.hold.id ? d.hold : h; });
            renderAll();
            bridge().showToast('Check-out atualizado para ' + formatDateBR(newOut), 'ok');
          } else {
            renderAll();
          }
        });
      } else {
        renderAll();
      }
    }
  });

  // ── DETAIL MODAL ──
  function openDetailModal(it) {
    var modal = $('cal-detail-modal');
    if (!modal) return;
    var meta = STATUS_META[it.status] || STATUS_META.reservation;
    var room = getRoomById(it.placeId);

    $('cd-title').textContent = it.guestName || 'Reserva';
    $('cd-badge').className = 'pill ' + meta.pill;
    $('cd-badge').textContent = meta.label;
    $('cd-sub').textContent = (it.searchableCode ? it.searchableCode + ' · ' : '') +
      (room ? room.title : ('Suíte #' + it.placeId)) + ' · ' +
      formatDateBR(it.checkIn) + ' → ' + formatDateBR(it.checkOut) + ' (' + it.nights + ' ' + (it.nights === 1 ? 'noite' : 'noites') + ')';

    var bodyHtml = '';
    if (it.isMoved && it.plannedMove) {
      var m = it.plannedMove;
      bodyHtml +=
        '<div class="cal-banner info" style="margin-bottom:14px">' +
          '<div><strong>Remanejamento planejado no painel</strong><div style="font-size:12px;margin-top:2px">' +
          'Original no Hospedin: ' + escHtml(m.fromRoomTitle) + ' (' + formatDateBR(m.fromCheckIn) + ' → ' + formatDateBR(m.fromCheckOut) + ')<br>' +
          'Novo destino: <strong>' + escHtml(m.toRoomTitle) + ' (' + formatDateBR(m.toCheckIn) + ' → ' + formatDateBR(m.toCheckOut) + ')</strong>' +
          '</div></div>' +
        '</div>';
    }

    if (it.kind === 'hospedin') {
      var b = it.raw;
      var guestsList = (b.guests && b.guests.length)
        ? b.guests.map(function (g) { return g.name + (g.email ? ' (' + g.email + ')' : ''); }).join('\n')
        : (b.adults + ' adulto(s)' + (b.children ? ', ' + b.children + ' criança(s)' : ''));

      bodyHtml +=
        '<div class="cal-detail-grid">' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Período</div><div class="cal-detail-val">' + formatDateBR(it.checkIn) + ' → ' + formatDateBR(it.checkOut) + ' (' + it.nights + 'n)</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Ocupação</div><div class="cal-detail-val">' + b.adults + ' adulto(s)' + (b.children ? ' · ' + b.children + ' criança(s)' : '') + '</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Diária / Total</div><div class="cal-detail-val">' + formatCentsBRL(b.dailyCents) + ' / ' + formatCentsBRL(b.totalAmount) + '</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Recebido / A receber</div><div class="cal-detail-val">' + formatCentsBRL(b.totalReceived) + ' / ' + formatCentsBRL(b.totalToReceive) + '</div></div>' +
        '</div>' +
        '<div style="margin-bottom:10px"><div class="cal-detail-lbl">Hóspedes</div><div class="cal-detail-note">' + escHtml(guestsList) + '</div></div>' +
        (b.note ? '<div style="margin-bottom:10px"><div class="cal-detail-lbl">Observações (Hospedin)</div><div class="cal-detail-note">' + escHtml(b.note) + '</div></div>' : '');

      var footHtml = '';
      if (it.isMoved) {
        footHtml += '<button type="button" class="btn btn-ghost btn-sm" id="cd-undo-move">Desfazer remanejamento</button>';
        footHtml += '<button type="button" class="btn btn-ok btn-sm" id="cd-applied-move">Já apliquei no Hospedin</button>';
      }
      if (b.checkInOnlineUrl) {
        footHtml += '<a href="' + escHtml(b.checkInOnlineUrl) + '" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">Link Check-in Online</a>';
      }
      footHtml += '<a href="https://pms.hospedin.com" target="_blank" rel="noopener" class="btn btn-brand btn-sm">Abrir no Hospedin</a>';

      $('cd-body').innerHTML = bodyHtml;
      $('cd-foot').innerHTML = footHtml;

      if ($('cd-undo-move')) {
        $('cd-undo-move').addEventListener('click', function () {
          bridge().api('/admin/calendar/moves/' + encodeURIComponent(b.id), { method: 'DELETE' }).then(function (d) {
            state.plannedMoves = (d && d.plannedMoves) || [];
            closeModal('cal-detail-modal');
            renderAll();
            bridge().showToast('Remanejamento desfeito', 'ok');
          });
        });
      }
      if ($('cd-applied-move')) {
        $('cd-applied-move').addEventListener('click', function () {
          bridge().api('/admin/calendar/moves/' + encodeURIComponent(b.id), { method: 'DELETE' }).then(function () {
            closeModal('cal-detail-modal');
            load(true);
          });
        });
      }
    } else {
      var h = it.raw;
      bodyHtml +=
        '<div class="cal-detail-grid">' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Período</div><div class="cal-detail-val">' + formatDateBR(h.checkIn) + ' → ' + formatDateBR(h.checkOut) + ' (' + h.nights + 'n)</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Hóspedes</div><div class="cal-detail-val">' + h.adults + ' adulto(s)' + (h.children ? ' · ' + h.children + ' criança(s)' : '') + '</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">WhatsApp</div><div class="cal-detail-val">' + escHtml(h.phone || 'Não informado') + '</div></div>' +
          '<div class="cal-detail-box"><div class="cal-detail-lbl">Cotação Estimada</div><div class="cal-detail-val">' + (h.totalEstimate != null ? formatBRL(h.totalEstimate) : '—') + '</div></div>' +
        '</div>' +
        (h.note ? '<div><div class="cal-detail-lbl">Observações</div><div class="cal-detail-note">' + escHtml(h.note) + '</div></div>' : '');

      $('cd-body').innerHTML = bodyHtml;
      $('cd-foot').innerHTML =
        '<button type="button" class="btn btn-ghost btn-sm" id="cd-delete-hold" style="color:var(--danger);margin-right:auto">Excluir</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" id="cd-edit-hold">Editar</button>' +
        '<a href="https://pms.hospedin.com" target="_blank" rel="noopener" class="btn btn-brand btn-sm">Lançar no Hospedin</a>';

      $('cd-delete-hold').addEventListener('click', function () {
        bridge().api('/admin/calendar/holds/' + encodeURIComponent(h.id), { method: 'DELETE' }).then(function (d) {
          if (d && d.ok) {
            state.holds = state.holds.filter(function (x) { return x.id !== h.id; });
            closeModal('cal-detail-modal');
            renderAll();
            bridge().showToast('Removido do mapa', 'ok');
          }
        });
      });

      $('cd-edit-hold').addEventListener('click', function () {
        closeModal('cal-detail-modal');
        openCreateModal(h);
      });
    }

    modal.classList.add('active');
  }

  // ── CREATE / EDIT HOLD MODAL ──
  function openCreateModal(preset) {
    preset = preset || {};
    var modal = $('cal-create-modal');
    if (!modal) return;

    var roomSel = $('cc-room');
    roomSel.innerHTML = '';
    state.rooms.forEach(function (r) {
      var opt = document.createElement('option');
      opt.value = String(r.id);
      opt.textContent = r.title + ' (até ' + (r.capacity || 2) + ' pax)';
      roomSel.appendChild(opt);
    });

    var isEdit = Boolean(preset.id);
    $('cc-title').textContent = isEdit ? 'Editar Pré-reserva / Bloqueio' : 'Nova Pré-reserva no Painel';
    $('cc-id').value = preset.id || '';
    $('cc-kind').value = preset.kind || 'pre_reserva';
    $('cc-room').value = preset.placeId ? String(preset.placeId) : (state.rooms[0] ? String(state.rooms[0].id) : '');
    $('cc-in').value = preset.checkIn || todayIso();
    $('cc-out').value = preset.checkOut || addDaysIso(preset.checkIn || todayIso(), 2);
    $('cc-guest').value = preset.guestName || '';
    $('cc-phone').value = preset.phone || '';
    $('cc-adults').value = String(preset.adults || 2);
    $('cc-children').value = String(preset.children || 0);
    $('cc-note').value = preset.note || '';

    updateCreatePreview();
    modal.classList.add('active');
    setTimeout(function () { $('cc-guest').focus(); }, 60);
  }

  var lastQuoteValue = null;
  function updateCreatePreview() {
    var placeId = $('cc-room').value;
    var checkIn = $('cc-in').value;
    var checkOut = $('cc-out').value;
    var adults = parseInt($('cc-adults').value, 10) || 2;
    var kind = $('cc-kind').value;
    var ignoreId = $('cc-id').value || null;

    var warnEl = $('cc-conflict-warn');
    if (checkIn && checkOut && checkOut > checkIn) {
      var conflict = hasConflict(placeId, checkIn, checkOut, ignoreId);
      if (conflict) {
        warnEl.style.display = 'flex';
        warnEl.textContent = 'Atenção: existe conflito com "' + conflict.guestName + '" (' + formatDateBR(conflict.checkIn) + ' → ' + formatDateBR(conflict.checkOut) + ').';
      } else {
        warnEl.style.display = 'none';
      }
    } else {
      warnEl.style.display = 'none';
    }

    var quoteBox = $('cc-quote-preview');
    lastQuoteValue = null;
    if (kind === 'bloqueio' || !checkIn || !checkOut || checkOut <= checkIn) {
      quoteBox.style.display = 'none';
      return;
    }

    var room = getRoomById(placeId);
    bridge().api('/admin/calendar/quote', {
      method: 'POST',
      body: { checkIn: checkIn, checkOut: checkOut, adults: adults, childrenAges: [], capacity: room ? room.capacity : undefined },
    }).then(function (q) {
      if (q && q.ok) {
        lastQuoteValue = q.total;
        quoteBox.style.display = 'flex';
        quoteBox.innerHTML = '<span>Cotação estimada (' + q.nights + ' ' + (q.nights === 1 ? 'noite' : 'noites') + ', ' + adults + ' adulto' + (adults > 1 ? 's' : '') + ')</span><strong>' + formatBRL(q.total) + '</strong>';
      } else {
        quoteBox.style.display = 'none';
      }
    }).catch(function () { quoteBox.style.display = 'none'; });
  }

  function closeModal(id) {
    var el = $(id);
    if (el) el.classList.remove('active');
  }

  // ── BIND EVENTS ──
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
    if ($('cal-days-select')) $('cal-days-select').addEventListener('change', function () {
      state.daysCount = parseInt(this.value, 10) || 21;
      load(false);
    });
    if ($('cal-btn-refresh')) $('cal-btn-refresh').addEventListener('click', function () { load(true); });
    if ($('cal-btn-new')) $('cal-btn-new').addEventListener('click', function () { openCreateModal(); });

    // Availability Finder
    if ($('cal-find-btn')) $('cal-find-btn').addEventListener('click', function () {
      var checkIn = $('cal-find-in').value;
      var checkOut = $('cal-find-out').value;
      var guests = Math.max(1, parseInt($('cal-find-guests').value, 10) || 2);
      if (!checkIn || !checkOut || checkOut <= checkIn) {
        bridge().showToast('Informe check-in e check-out válidos', 'error');
        return;
      }

      // If search window is outside currently loaded range, jump calendar to show it
      var needReload = checkIn < state.startDate || checkOut > addDaysIso(state.startDate, state.daysCount);
      if (needReload) {
        state.startDate = addDaysIso(checkIn, -2);
      }

      bridge().api('/admin/calendar/quote', {
        method: 'POST',
        body: { checkIn: checkIn, checkOut: checkOut, adults: guests, childrenAges: [] },
      }).then(function (q) {
        state.search = { checkIn: checkIn, checkOut: checkOut, guests: guests, quote: q };
        if (needReload) load(false);
        else renderAll();
      });
    });

    if ($('cal-find-clear')) $('cal-find-clear').addEventListener('click', function () {
      state.search = null;
      renderAll();
    });

    // Pending moves bar actions
    if ($('cal-copy-moves')) $('cal-copy-moves').addEventListener('click', function () {
      var lines = ['Remanejamentos planejados (aplicar no Hospedin):'];
      state.plannedMoves.forEach(function (m, i) {
        lines.push((i + 1) + '. ' + (m.searchableCode ? '[' + m.searchableCode + '] ' : '') + m.guestName +
          ': ' + m.fromRoomTitle + ' (' + formatDateBR(m.fromCheckIn) + '→' + formatDateBR(m.fromCheckOut) + ')' +
          ' ➜ ' + m.toRoomTitle + ' (' + formatDateBR(m.toCheckIn) + '→' + formatDateBR(m.toCheckOut) + ')');
      });
      navigator.clipboard.writeText(lines.join('\n')).then(function () {
        bridge().showToast('Resumo de remanejamentos copiado!', 'ok');
      });
    });

    if ($('cal-clear-moves')) $('cal-clear-moves').addEventListener('click', function () {
      bridge().api('/admin/calendar/moves', { method: 'DELETE' }).then(function () {
        state.plannedMoves = [];
        renderAll();
        bridge().showToast('Remanejamentos limpos', 'ok');
      });
    });

    // Modals close & form submit
    if ($('cd-close')) $('cd-close').addEventListener('click', function () { closeModal('cal-detail-modal'); });
    if ($('cc-close')) $('cc-close').addEventListener('click', function () { closeModal('cal-create-modal'); });
    if ($('cc-cancel')) $('cc-cancel').addEventListener('click', function () { closeModal('cal-create-modal'); });

    ['cal-detail-modal', 'cal-create-modal'].forEach(function (mid) {
      var ov = $(mid);
      if (ov) ov.addEventListener('click', function (ev) { if (ev.target === ov) closeModal(mid); });
    });

    ['cc-kind', 'cc-room', 'cc-in', 'cc-out', 'cc-adults'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('change', updateCreatePreview);
    });

    if ($('cc-form')) $('cc-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var id = $('cc-id').value;
      var placeId = $('cc-room').value;
      var room = getRoomById(placeId);
      var payload = {
        kind: $('cc-kind').value,
        placeId: placeId,
        roomTitle: room ? room.title : '',
        checkIn: $('cc-in').value,
        checkOut: $('cc-out').value,
        guestName: $('cc-guest').value.trim() || ($('cc-kind').value === 'bloqueio' ? 'Bloqueio local' : 'Pré-reserva'),
        phone: $('cc-phone').value.trim(),
        adults: parseInt($('cc-adults').value, 10) || 2,
        children: parseInt($('cc-children').value, 10) || 0,
        totalEstimate: lastQuoteValue,
        note: $('cc-note').value.trim(),
      };

      var req = id
        ? bridge().api('/admin/calendar/holds/' + encodeURIComponent(id), { method: 'PUT', body: payload })
        : bridge().api('/admin/calendar/holds', { method: 'POST', body: payload });

      req.then(function (d) {
        if (d && d.ok && d.hold) {
          if (id) {
            state.holds = state.holds.map(function (h) { return h.id === d.hold.id ? d.hold : h; });
          } else {
            state.holds.push(d.hold);
          }
          closeModal('cal-create-modal');
          renderAll();
          bridge().showToast(id ? 'Pré-reserva atualizada!' : 'Pré-reserva adicionada ao mapa!', 'ok');
        } else {
          bridge().showToast((d && d.error) || 'Erro ao salvar', 'error');
        }
      });
    });

    // Default finder dates (tomorrow -> +2 nights)
    if ($('cal-find-in') && !$('cal-find-in').value) {
      $('cal-find-in').value = addDaysIso(todayIso(), 1);
      $('cal-find-out').value = addDaysIso(todayIso(), 3);
    }
  }

  bindEvents();

  window.HospedinCalendar = {
    load: load,
  };

  // Auto-load if user reloaded while already on the calendar screen
  if ($('view-calendar') && $('view-calendar').classList.contains('active') && localStorage.getItem('admin_token')) {
    load(false);
  }
})();
