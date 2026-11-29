/* ==========================================================================
   Casarão do Luar — Seletor Visual de Período (Início → Fim em 2 cliques)
   Substitui pares de <input type="date"> por um botão limpo + calendário
   flutuante com preview de intervalo no hover e atalhos rápidos.
   ========================================================================== */
(function () {
  var MONTHS_PT = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
  ];
  var WEEKDAYS_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  var instances = [];
  var activePop = null;
  var activeInst = null;

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function toISO(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseISO(iso) {
    if (!iso || typeof iso !== 'string') return null;
    var m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }
  function fmtShort(iso, withYear) {
    var d = parseISO(iso);
    if (!d) return '';
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + (withYear ? '/' + d.getFullYear() : '');
  }
  function diffNights(a, b) {
    var d1 = parseISO(a), d2 = parseISO(b);
    if (!d1 || !d2) return 0;
    return Math.max(0, Math.round((d2.getTime() - d1.getTime()) / 86400000));
  }
  function todayISO() { return toISO(new Date()); }

  function closePopover() {
    if (activePop) {
      activePop.remove();
      activePop = null;
    }
    if (activeInst && activeInst.trigger) {
      activeInst.trigger.classList.remove('is-open');
    }
    activeInst = null;
  }

  document.addEventListener('mousedown', function (e) {
    if (!activePop) return;
    if (activePop.contains(e.target)) return;
    if (activeInst && activeInst.trigger && activeInst.trigger.contains(e.target)) return;
    closePopover();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && activePop) closePopover();
  });

  function dispatchNativeChange(el) {
    if (!el) return;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function updateTriggerLabel(inst) {
    var fromVal = inst.fromEl.value || '';
    var toVal = inst.toEl.value || '';
    var labelEl = inst.trigger.querySelector('.drp-label');
    var clearEl = inst.trigger.querySelector('.drp-clear');
    var hasVal = !!(fromVal || toVal);
    inst.trigger.classList.toggle('has-value', hasVal);
    if (clearEl) clearEl.style.display = (hasVal && inst.opts.clearable !== false) ? 'inline-flex' : 'none';

    if (!fromVal && !toVal) {
      labelEl.textContent = inst.opts.placeholder || 'Selecionar período';
      return;
    }
    var withYear = !!inst.opts.showYear;
    if (fromVal && toVal) {
      var n = diffNights(fromVal, toVal);
      var nightsTxt = (inst.opts.showNights !== false && n > 0)
        ? ' · ' + n + (n === 1 ? ' noite' : ' noites')
        : '';
      labelEl.textContent = fmtShort(fromVal, withYear) + ' a ' + fmtShort(toVal, withYear) + nightsTxt;
    } else if (fromVal) {
      labelEl.textContent = 'A partir de ' + fmtShort(fromVal, withYear);
    } else {
      labelEl.textContent = 'Até ' + fmtShort(toVal, withYear);
    }
  }

  function openPopover(inst) {
    if (activeInst === inst && activePop) {
      closePopover();
      return;
    }
    closePopover();
    activeInst = inst;
    inst.trigger.classList.add('is-open');

    var startISO = inst.fromEl.value || '';
    var endISO = inst.toEl.value || '';
    var pickingEnd = false;
    var hoverISO = '';
    var refDate = parseISO(startISO) || new Date();
    var viewYear = refDate.getFullYear();
    var viewMonth = refDate.getMonth();

    var pop = document.createElement('div');
    pop.className = 'drp-popover';
    document.body.appendChild(pop);
    activePop = pop;

    function applyAndNotify(newStart, newEnd, shouldClose) {
      inst.fromEl.value = newStart || '';
      inst.toEl.value = newEnd || '';
      updateTriggerLabel(inst);
      dispatchNativeChange(inst.fromEl);
      dispatchNativeChange(inst.toEl);
      if (typeof inst.opts.onChange === 'function') {
        inst.opts.onChange(newStart || '', newEnd || '');
      }
      if (shouldClose) closePopover();
    }

    function positionPopover() {
      var rect = inst.trigger.getBoundingClientRect();
      var pw = pop.offsetWidth || 300;
      var ph = pop.offsetHeight || 340;
      var left = rect.left;
      if (left + pw > window.innerWidth - 12) left = window.innerWidth - pw - 12;
      if (left < 12) left = 12;
      var top = rect.bottom + 8;
      if (top + ph > window.innerHeight - 12) {
        top = Math.max(12, rect.top - ph - 8);
      }
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
    }

    function render() {
      var firstDay = new Date(viewYear, viewMonth, 1);
      var startDow = firstDay.getDay();
      var daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
      var today = todayISO();

      var previewStart = startISO;
      var previewEnd = endISO;
      if (pickingEnd && startISO && hoverISO) {
        if (hoverISO < startISO) {
          previewStart = hoverISO;
          previewEnd = startISO;
        } else {
          previewStart = startISO;
          previewEnd = hoverISO;
        }
      }

      var hintTxt = pickingEnd
        ? 'Agora clique na data final'
        : (startISO && endISO
          ? fmtShort(startISO, false) + ' a ' + fmtShort(endISO, false) + (diffNights(startISO, endISO) > 0 ? ' (' + diffNights(startISO, endISO) + (diffNights(startISO, endISO) === 1 ? ' noite' : ' noites') + ')' : '')
          : 'Clique na data de início');

      var presetsHtml = '';
      if (inst.opts.presets) {
        if (inst.opts.presetsMode === 'past') {
          presetsHtml =
            '<div class="drp-presets">' +
              '<button type="button" class="drp-preset" data-preset="today">Hoje</button>' +
              '<button type="button" class="drp-preset" data-preset="last7">Últimos 7 dias</button>' +
              '<button type="button" class="drp-preset" data-preset="month">Este mês</button>' +
              '<button type="button" class="drp-preset" data-preset="last30">Últimos 30 dias</button>' +
            '</div>';
        } else {
          presetsHtml =
            '<div class="drp-presets">' +
              '<button type="button" class="drp-preset" data-preset="weekend">Fim de semana</button>' +
              '<button type="button" class="drp-preset" data-preset="7d">Próx. 7 dias</button>' +
              '<button type="button" class="drp-preset" data-preset="month">Este mês</button>' +
              '<button type="button" class="drp-preset" data-preset="30d">Próx. 30 dias</button>' +
            '</div>';
        }
      }

      var wdHtml = WEEKDAYS_PT.map(function (w) { return '<span class="drp-wd">' + w + '</span>'; }).join('');
      var cellsHtml = '';
      for (var i = 0; i < startDow; i++) {
        cellsHtml += '<span class="drp-day is-empty"></span>';
      }
      for (var d = 1; d <= daysInMonth; d++) {
        var iso = viewYear + '-' + pad(viewMonth + 1) + '-' + pad(d);
        var cls = ['drp-day'];
        if (iso === today) cls.push('is-today');
        if (previewStart && iso === previewStart) cls.push('is-start');
        if (previewEnd && iso === previewEnd) cls.push('is-end');
        if (previewStart && previewEnd && iso > previewStart && iso < previewEnd) cls.push('is-in-range');
        if (pickingEnd && startISO && iso === startISO) cls.push('is-picking');
        cellsHtml += '<button type="button" class="' + cls.join(' ') + '" data-iso="' + iso + '">' + d + '</button>';
      }

      pop.innerHTML =
        '<div class="drp-head">' +
          '<button type="button" class="drp-nav" data-nav="-1" aria-label="Mês anterior">‹</button>' +
          '<span class="drp-month">' + MONTHS_PT[viewMonth] + ' ' + viewYear + '</span>' +
          '<button type="button" class="drp-nav" data-nav="1" aria-label="Próximo mês">›</button>' +
        '</div>' +
        presetsHtml +
        '<div class="drp-weekdays">' + wdHtml + '</div>' +
        '<div class="drp-grid">' + cellsHtml + '</div>' +
        '<div class="drp-foot">' +
          '<span class="drp-hint' + (pickingEnd ? ' is-active' : '') + '">' + hintTxt + '</span>' +
          (inst.opts.clearable !== false
            ? '<button type="button" class="drp-foot-clear">Limpar</button>'
            : '') +
        '</div>';

      pop.querySelectorAll('.drp-nav').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var delta = Number(btn.dataset.nav);
          viewMonth += delta;
          if (viewMonth < 0) { viewMonth = 11; viewYear--; }
          if (viewMonth > 11) { viewMonth = 0; viewYear++; }
          render();
        });
      });

      pop.querySelectorAll('.drp-day[data-iso]').forEach(function (dayBtn) {
        dayBtn.addEventListener('mouseenter', function () {
          if (!pickingEnd) return;
          var iso = dayBtn.dataset.iso;
          if (hoverISO !== iso) {
            hoverISO = iso;
            updateHoverClasses(pop, startISO, hoverISO);
          }
        });
        dayBtn.addEventListener('click', function () {
          var iso = dayBtn.dataset.iso;
          if (!pickingEnd) {
            startISO = iso;
            endISO = '';
            hoverISO = '';
            pickingEnd = true;
            render();
          } else {
            var s = startISO, e = iso;
            if (e < s) { var tmp = s; s = e; e = tmp; }
            startISO = s;
            endISO = e;
            pickingEnd = false;
            hoverISO = '';
            applyAndNotify(s, e, true);
          }
        });
      });

      pop.querySelectorAll('.drp-preset').forEach(function (pBtn) {
        pBtn.addEventListener('click', function () {
          var now = new Date();
          now.setHours(12, 0, 0, 0);
          var s, e;
          var key = pBtn.dataset.preset;
          if (key === 'today') {
            s = toISO(now); e = toISO(now);
          } else if (key === 'last7') {
            s = toISO(new Date(now.getTime() - 6 * 86400000));
            e = toISO(now);
          } else if (key === 'last30') {
            s = toISO(new Date(now.getTime() - 29 * 86400000));
            e = toISO(now);
          } else if (key === 'weekend') {
            var dow = now.getDay();
            var daysToFri = (5 - dow + 7) % 7;
            var fri = new Date(now.getTime() + daysToFri * 86400000);
            var sun = new Date(fri.getTime() + 2 * 86400000);
            s = toISO(fri); e = toISO(sun);
          } else if (key === '7d') {
            s = toISO(now);
            e = toISO(new Date(now.getTime() + 7 * 86400000));
          } else if (key === '30d') {
            s = toISO(now);
            e = toISO(new Date(now.getTime() + 30 * 86400000));
          } else if (key === 'month') {
            s = toISO(new Date(now.getFullYear(), now.getMonth(), 1, 12));
            e = toISO(new Date(now.getFullYear(), now.getMonth() + 1, 0, 12));
          }
          if (s && e) applyAndNotify(s, e, true);
        });
      });

      var clr = pop.querySelector('.drp-foot-clear');
      if (clr) {
        clr.addEventListener('click', function () {
          startISO = ''; endISO = ''; pickingEnd = false; hoverISO = '';
          applyAndNotify('', '', true);
        });
      }

      positionPopover();
      requestAnimationFrame(function () { pop.classList.add('open'); });
    }

    render();
  }

  function updateHoverClasses(pop, startISO, hoverISO) {
    var s = startISO, e = hoverISO;
    if (e < s) { var tmp = s; s = e; e = tmp; }
    pop.querySelectorAll('.drp-day[data-iso]').forEach(function (btn) {
      var iso = btn.dataset.iso;
      btn.classList.toggle('is-start', iso === s);
      btn.classList.toggle('is-end', iso === e);
      btn.classList.toggle('is-in-range', iso > s && iso < e);
    });
  }

  function attachPair(fromEl, toEl, opts) {
    if (!fromEl || !toEl) return null;
    if (fromEl._drpInstance) {
      updateTriggerLabel(fromEl._drpInstance);
      return fromEl._drpInstance;
    }
    opts = opts || {};

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'drp-trigger' + (opts.compact ? ' is-compact' : '') + (opts.fullWidth ? ' is-full' : '');
    trigger.innerHTML =
      '<svg class="drp-ico" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>' +
      '<span class="drp-label"></span>' +
      '<span class="drp-clear" title="Limpar datas" role="button" tabindex="-1">×</span>';

    var inst = { fromEl: fromEl, toEl: toEl, trigger: trigger, opts: opts };
    fromEl._drpInstance = inst;
    toEl._drpInstance = inst;
    instances.push(inst);

    fromEl.classList.add('drp-native-hidden');
    toEl.classList.add('drp-native-hidden');

    if (opts.mountTarget) {
      opts.mountTarget.innerHTML = '';
      opts.mountTarget.appendChild(trigger);
    } else {
      fromEl.parentNode.insertBefore(trigger, fromEl);
    }

    trigger.addEventListener('click', function (e) {
      if (e.target && e.target.closest('.drp-clear')) {
        e.stopPropagation();
        fromEl.value = '';
        toEl.value = '';
        updateTriggerLabel(inst);
        dispatchNativeChange(fromEl);
        dispatchNativeChange(toEl);
        if (typeof opts.onChange === 'function') opts.onChange('', '');
        closePopover();
        return;
      }
      e.stopPropagation();
      openPopover(inst);
    });

    fromEl.addEventListener('change', function () { updateTriggerLabel(inst); });
    toEl.addEventListener('change', function () { updateTriggerLabel(inst); });

    updateTriggerLabel(inst);
    return inst;
  }

  function syncAll() {
    instances.forEach(function (inst) {
      if (document.body.contains(inst.fromEl)) updateTriggerLabel(inst);
    });
  }

  window.DateRangePicker = {
    attachPair: attachPair,
    syncAll: syncAll,
    close: closePopover
  };
})();
