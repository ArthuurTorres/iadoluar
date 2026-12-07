(function () {
  'use strict';

  var state = {
    config: null,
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
      showToast: function (msg) { console.log('[pricing]', msg); },
    };
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function load() {
    bridge().api('/admin/pricing').then(function (d) {
      if (!d || !d.ok || !d.config) return;
      state.config = d.config;
      renderForm(d.config, d.knowledgePreview || '');
    }).catch(function () {
      bridge().showToast('Erro ao carregar tarifário', 'error');
    });
  }

  function renderForm(cfg, kbPreview) {
    if ($('pr-base-guests')) $('pr-base-guests').value = String(cfg.baseGuests || 2);
    if ($('pr-ex-02')) $('pr-ex-02').value = String(cfg.extraRates?.childUpTo2 ?? 0);
    if ($('pr-ex-310')) $('pr-ex-310').value = String(cfg.extraRates?.child3to10 ?? 90);
    if ($('pr-ex-over10')) $('pr-ex-over10').value = String(cfg.extraRates?.over10 ?? 120);

    var pol = cfg.policies || {};
    if ($('pr-checkin')) $('pr-checkin').value = pol.checkInTime || '14h';
    if ($('pr-checkout')) $('pr-checkout').value = pol.checkOutTime || '12h';
    if ($('pr-deposit')) $('pr-deposit').value = String(pol.depositPercent ?? 50);
    if ($('pr-breakfast-inc')) $('pr-breakfast-inc').checked = Boolean(pol.includesBreakfast);
    if ($('pr-breakfast-note')) $('pr-breakfast-note').value = pol.breakfastNote || '';
    if ($('pr-payment-note')) $('pr-payment-note').value = pol.paymentNote || '';
    if ($('pr-extra-notes')) $('pr-extra-notes').value = pol.extraNotes || '';

    var pix = cfg.pix || {};
    if ($('pr-pix-type')) $('pr-pix-type').value = pix.keyType || 'cnpj';
    if ($('pr-pix-key')) $('pr-pix-key').value = pix.key || '';
    if ($('pr-pix-holder')) $('pr-pix-holder').value = pix.holder || 'Casarão do Luar';
    if ($('pr-pix-bank')) $('pr-pix-bank').value = pix.bank || '';
    window.__pricingConfig = cfg;

    var pill = $('pr-updated-pill');
    if (pill) {
      pill.textContent = cfg.updatedAt
        ? ('Salvo em ' + new Date(cfg.updatedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
        : 'Usando padrão inicial';
    }

    if ($('pr-kb-preview')) $('pr-kb-preview').textContent = kbPreview || '';
    renderSeasonsList(cfg.seasons || []);
  }

  function renderSeasonsList(seasons) {
    var box = $('pr-seasons-list');
    if (!box) return;
    box.innerHTML = '';

    seasons.forEach(function (s, idx) {
      var row = document.createElement('div');
      row.className = 'pr-season-row';
      row.dataset.id = s.id || ('s_' + idx);
      row.innerHTML =
        '<input type="text" class="input pr-s-label" value="' + escHtml(s.label) + '" placeholder="Ex.: Carnaval 2027">' +
        '<div class="pr-s-date-mount" style="grid-column:span 2;position:relative"></div>' +
        '<input type="date" class="input pr-s-from drp-native-hidden" value="' + escHtml(s.from) + '">' +
        '<input type="date" class="input pr-s-to drp-native-hidden" value="' + escHtml(s.to) + '">' +
        '<input type="number" class="input pr-s-price" min="1" step="0.01" value="' + escHtml(s.price) + '">' +
        '<input type="number" class="input pr-s-min" min="1" max="30" value="' + escHtml(s.minNights || 1) + '">' +
        '<button type="button" class="btn btn-ghost btn-sm btn-icon pr-s-del" title="Remover período" aria-label="Remover">✕</button>';

      row.querySelector('.pr-s-del').addEventListener('click', function () {
        if (box.querySelectorAll('.pr-season-row').length <= 1) {
          bridge().showToast('Mantenha ao menos 1 período cadastrado', 'error');
          return;
        }
        row.remove();
      });
      box.appendChild(row);
      if (window.DateRangePicker) {
        window.DateRangePicker.attachPair(row.querySelector('.pr-s-from'), row.querySelector('.pr-s-to'), {
          mountTarget: row.querySelector('.pr-s-date-mount'),
          placeholder: 'Escolher período',
          fullWidth: true,
          showYear: true,
          showNights: false,
          clearable: false
        });
      }
    });
  }

  function addEmptySeasonRow() {
    var box = $('pr-seasons-list');
    if (!box) return;
    var today = new Date().toISOString().slice(0, 10);
    var row = document.createElement('div');
    row.className = 'pr-season-row';
    row.dataset.id = 's_' + Date.now();
    row.innerHTML =
      '<input type="text" class="input pr-s-label" value="" placeholder="Ex.: Feriado Tiradentes">' +
      '<div class="pr-s-date-mount" style="grid-column:span 2;position:relative"></div>' +
      '<input type="date" class="input pr-s-from drp-native-hidden" value="' + today + '">' +
      '<input type="date" class="input pr-s-to drp-native-hidden" value="' + today + '">' +
      '<input type="number" class="input pr-s-price" min="1" step="0.01" value="349.90">' +
      '<input type="number" class="input pr-s-min" min="1" max="30" value="2">' +
      '<button type="button" class="btn btn-ghost btn-sm btn-icon pr-s-del" title="Remover período" aria-label="Remover">✕</button>';
    row.querySelector('.pr-s-del').addEventListener('click', function () { row.remove(); });
    box.appendChild(row);
    if (window.DateRangePicker) {
      window.DateRangePicker.attachPair(row.querySelector('.pr-s-from'), row.querySelector('.pr-s-to'), {
        mountTarget: row.querySelector('.pr-s-date-mount'),
        placeholder: 'Escolher período',
        fullWidth: true,
        showYear: true,
        showNights: false,
        clearable: false
      });
    }
    row.querySelector('.pr-s-label').focus();
  }

  function savePricing() {
    var rows = Array.from(document.querySelectorAll('#pr-seasons-list .pr-season-row'));
    var seasons = rows.map(function (r) {
      return {
        id: r.dataset.id,
        label: r.querySelector('.pr-s-label').value.trim(),
        from: r.querySelector('.pr-s-from').value,
        to: r.querySelector('.pr-s-to').value,
        price: parseFloat(r.querySelector('.pr-s-price').value),
        minNights: parseInt(r.querySelector('.pr-s-min').value, 10) || 1,
      };
    });

    var payload = {
      baseGuests: parseInt($('pr-base-guests').value, 10) || 2,
      extraRates: {
        childUpTo2: parseFloat($('pr-ex-02').value) || 0,
        child3to10: parseFloat($('pr-ex-310').value) || 0,
        over10: parseFloat($('pr-ex-over10').value) || 0,
      },
      policies: {
        checkInTime: $('pr-checkin').value.trim() || '14h',
        checkOutTime: $('pr-checkout').value.trim() || '12h',
        depositPercent: parseInt($('pr-deposit').value, 10) || 0,
        includesBreakfast: $('pr-breakfast-inc').checked,
        breakfastNote: $('pr-breakfast-note').value.trim(),
        paymentNote: $('pr-payment-note').value.trim(),
        extraNotes: $('pr-extra-notes').value.trim(),
      },
      pix: {
        keyType: $('pr-pix-type') ? $('pr-pix-type').value : 'cnpj',
        key: $('pr-pix-key') ? $('pr-pix-key').value.trim() : '',
        holder: $('pr-pix-holder') ? $('pr-pix-holder').value.trim() : 'Casarão do Luar',
        bank: $('pr-pix-bank') ? $('pr-pix-bank').value.trim() : '',
      },
      seasons: seasons,
    };

    var btn = $('pr-btn-save');
    if (btn) { btn.disabled = true; btn.textContent = 'Salvando...'; }

    bridge().api('/admin/pricing', { method: 'PUT', body: payload }).then(function (d) {
      if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="ico ico-sm"><use href="#i-save"/></svg> Salvar Tarifário'; }
      if (d && d.ok && d.config) {
        state.config = d.config;
        renderForm(d.config, d.knowledgePreview || '');
        bridge().showToast('Tarifário salvo e base da IA atualizada!', 'ok');
      } else {
        bridge().showToast((d && d.error) || 'Erro ao salvar tarifário', 'error');
      }
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="ico ico-sm"><use href="#i-save"/></svg> Salvar Tarifário'; }
      bridge().showToast('Erro de conexão ao salvar', 'error');
    });
  }

  function bindEvents() {
    if ($('pr-btn-add-season')) $('pr-btn-add-season').addEventListener('click', addEmptySeasonRow);
    if ($('pr-btn-save')) $('pr-btn-save').addEventListener('click', savePricing);
    if ($('pr-breakfast-inc')) $('pr-breakfast-inc').addEventListener('change', function () {
      var note = $('pr-breakfast-note');
      if (!note) return;
      if (this.checked && note.value.toLowerCase().includes('não inclui')) {
        note.value = 'Inclui café da manhã.';
      } else if (!this.checked && note.value.toLowerCase().includes('inclui café')) {
        note.value = 'Não inclui café da manhã — mas temos uma padaria a apenas 300 metros da pousada, bem pertinho para ir a pé!';
      }
    });
  }

  bindEvents();

  window.AdminPricing = { load: load };

  if ($('view-pricing') && $('view-pricing').classList.contains('active') && localStorage.getItem('admin_token')) {
    load();
  }
})();
