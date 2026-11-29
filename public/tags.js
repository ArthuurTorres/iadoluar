(function () {
  var PALETTE = [
    '#d97706', '#dc2626', '#db2777', '#7c3aed', '#2563eb',
    '#0284c7', '#0f766e', '#15803d', '#a8522d', '#64748b'
  ];
  var CATEGORY_LABELS = {
    geral: 'Geral',
    origem: 'Origem',
    perfil: 'Perfil',
    status: 'Status',
    perda: 'Motivo de perda'
  };

  var state = {
    tags: [],
    loaded: false,
    inboxFilterId: null,
    kanbanFilterId: null,
    editingId: null,
    selectedColor: PALETTE[0],
    openPopover: null
  };

  function bridge() { return window.__adminBridge || {}; }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }

  function tagStyle(color) {
    var hex = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#6366f1';
    return 'background:' + hex + '18;color:' + hex + ';border-color:' + hex + '42';
  }

  function renderPillsHtml(tags, maxShow) {
    if (!Array.isArray(tags) || !tags.length) return '';
    var limit = maxShow || 3;
    var visible = tags.slice(0, limit);
    var extra = tags.length - visible.length;
    var html = visible.map(function (t) {
      return '<span class="lead-tag-pill" style="' + tagStyle(t.color) + '">' +
        '<span class="lead-tag-dot" style="background:' + esc(t.color) + '"></span>' +
        esc(t.name) + '</span>';
    }).join('');
    if (extra > 0) {
      html += '<span class="lead-tag-pill lead-tag-more">+' + extra + '</span>';
    }
    return html;
  }

  function closePopover() {
    if (state.openPopover) {
      state.openPopover.remove();
      state.openPopover = null;
    }
  }

  document.addEventListener('click', function (e) {
    if (!state.openPopover) return;
    if (state.openPopover.contains(e.target)) return;
    if (e.target && e.target.closest && (e.target.closest('.tag-add-btn') || e.target.closest('.inbox-tag-trigger'))) return;
    closePopover();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePopover();
  });

  function syncPhoneTagBoxes(phone, updatedTags) {
    if (!phone) return;
    ['folio-tags-box', 'lm-tags-box'].forEach(function (boxId) {
      var el = $(boxId);
      if (el && el.dataset.phone === phone) {
        renderLeadTags(el, phone, updatedTags);
      }
    });
  }

  function openInboxFilterPopover(anchorBtn) {
    closePopover();
    var pop = document.createElement('div');
    pop.className = 'tag-popover';
    pop.addEventListener('click', function (e) { e.stopPropagation(); });

    function renderList(query) {
      var q = String(query || '').trim().toLowerCase();
      var list = state.tags.filter(function (t) {
        return !q || t.name.toLowerCase().indexOf(q) !== -1 || (CATEGORY_LABELS[t.category] || '').toLowerCase().indexOf(q) !== -1;
      });
      var html = '';
      if (!q) {
        var allOn = !state.inboxFilterId;
        html += '<button type="button" class="tag-pop-opt' + (allOn ? ' is-on' : '') + '" data-fid="">' +
          '<span class="tag-pop-name">Todas as tags</span>' +
          '<span class="tag-pop-chk">' + (allOn ? '✓' : '') + '</span>' +
        '</button>';
      }
      html += list.map(function (t) {
        var on = state.inboxFilterId === t.id;
        return '<button type="button" class="tag-pop-opt' + (on ? ' is-on' : '') + '" data-fid="' + t.id + '">' +
          '<span class="lead-tag-dot" style="background:' + esc(t.color) + '"></span>' +
          '<span class="tag-pop-name">' + esc(t.name) + '</span>' +
          '<span class="tag-pop-cat">' + (t.usageCount || 0) + '</span>' +
          '<span class="tag-pop-chk">' + (on ? '✓' : '') + '</span>' +
        '</button>';
      }).join('');
      if (!list.length && q) {
        html = '<div class="tag-pop-empty">Nenhuma tag encontrada.</div>';
      }
      var listEl = pop.querySelector('.tag-pop-list');
      if (listEl) {
        listEl.innerHTML = html;
        listEl.querySelectorAll('.tag-pop-opt').forEach(function (btn) {
          btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var raw = btn.dataset.fid;
            state.inboxFilterId = raw ? Number(raw) : null;
            closePopover();
            renderInboxFilterBar();
            if (bridge().renderConvList) bridge().renderConvList();
          });
        });
      }
    }

    pop.innerHTML =
      '<div class="tag-pop-head">' +
        '<input type="text" class="tag-pop-search" placeholder="Filtrar tag...">' +
        '<button type="button" class="tag-pop-mgr" title="Gerenciar tags">⚙</button>' +
      '</div>' +
      '<div class="tag-pop-list"></div>';

    document.body.appendChild(pop);
    state.openPopover = pop;

    var rect = anchorBtn.getBoundingClientRect();
    var popW = Math.max(240, Math.min(280, rect.width + 36));
    pop.style.width = popW + 'px';
    pop.style.left = Math.min(window.innerWidth - popW - 12, Math.max(12, rect.left)) + 'px';
    pop.style.top = (rect.bottom + 6) + 'px';

    var searchInp = pop.querySelector('.tag-pop-search');
    searchInp.addEventListener('input', function () { renderList(searchInp.value); });
    pop.querySelector('.tag-pop-mgr').addEventListener('click', function (e) {
      e.stopPropagation();
      closePopover();
      openManagerModal();
    });
    renderList('');
    setTimeout(function () { try { searchInp.focus(); } catch (e) {} }, 10);
  }

  function renderInboxFilterBar() {
    var bar = $('inbox-tag-filter-bar');
    if (!bar) return;
    var activeTag = state.inboxFilterId ? state.tags.find(function (t) { return t.id === state.inboxFilterId; }) : null;
    if (activeTag) {
      bar.innerHTML =
        '<button type="button" class="inbox-tag-trigger is-active" id="btn-inbox-tag-drop" style="' + tagStyle(activeTag.color) + '">' +
          '<span class="lead-tag-dot" style="background:' + esc(activeTag.color) + '"></span>' +
          '<span class="inbox-tag-trig-txt">' + esc(activeTag.name) + '</span>' +
          '<span class="inbox-tag-clear" id="btn-inbox-tag-clear" title="Limpar filtro">×</span>' +
        '</button>' +
        '<button type="button" class="inbox-tag-mgr-btn" id="btn-open-tag-mgr" title="Gerenciar tags">⚙</button>';
      var clr = $('btn-inbox-tag-clear');
      if (clr) {
        clr.addEventListener('click', function (e) {
          e.stopPropagation();
          state.inboxFilterId = null;
          renderInboxFilterBar();
          if (bridge().renderConvList) bridge().renderConvList();
        });
      }
    } else {
      var cntTxt = state.tags.length ? ' (' + state.tags.length + ')' : '';
      bar.innerHTML =
        '<button type="button" class="inbox-tag-trigger" id="btn-inbox-tag-drop">' +
          '<span class="inbox-tag-trig-ico">🏷️</span>' +
          '<span class="inbox-tag-trig-txt">Filtrar por tag' + cntTxt + '</span>' +
          '<span class="inbox-tag-chev">▾</span>' +
        '</button>' +
        '<button type="button" class="inbox-tag-mgr-btn" id="btn-open-tag-mgr" title="Gerenciar tags">⚙</button>';
    }
    var dropBtn = $('btn-inbox-tag-drop');
    if (dropBtn) {
      dropBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (state.openPopover) { closePopover(); return; }
        openInboxFilterPopover(dropBtn);
      });
    }
    var mgrBtn = $('btn-open-tag-mgr');
    if (mgrBtn) mgrBtn.addEventListener('click', openManagerModal);
  }

  function renderKanbanFilterSelect() {
    var sel = $('kanban-tag-filter');
    if (!sel) return;
    var cur = state.kanbanFilterId ? String(state.kanbanFilterId) : '';
    var opts = '<option value="">Todas as tags</option>';
    state.tags.forEach(function (t) {
      opts += '<option value="' + t.id + '">' + esc(t.name) + ' (' + (t.usageCount || 0) + ')</option>';
    });
    sel.innerHTML = opts;
    sel.value = cur;
    if (!sel.dataset.bound) {
      sel.dataset.bound = '1';
      sel.addEventListener('change', function () {
        state.kanbanFilterId = sel.value ? Number(sel.value) : null;
        if (bridge().renderKanbanBoard) bridge().renderKanbanBoard();
      });
    }
  }

  function toggleTagOnPhone(phone, tagId, isAttached, onDone) {
    var api = bridge().api;
    if (!api || !phone) return;
    var req = isAttached
      ? api('/admin/conversations/' + encodeURIComponent(phone) + '/tags/' + encodeURIComponent(tagId), { method: 'DELETE' })
      : api('/admin/conversations/' + encodeURIComponent(phone) + '/tags', { method: 'POST', body: { tagId: tagId } });
    req.then(function (r) {
      if (r && r.ok) {
        var nextTags = r.tags || [];
        syncPhoneTagBoxes(phone, nextTags);
        if (onDone) onDone(nextTags);
        load();
        if (bridge().loadConversations) bridge().loadConversations();
        if (bridge().loadKanban) bridge().loadKanban();
      } else {
        if (bridge().showToast) bridge().showToast((r && r.error) || 'Erro ao atualizar tag', 'error');
      }
    }).catch(function () {
      if (bridge().showToast) bridge().showToast('Erro ao atualizar tag', 'error');
    });
  }

  function openTagPopover(anchorBtn, phone, currentTags) {
    closePopover();
    var attachedSet = new Set((currentTags || []).map(function (t) { return Number(t.id); }));
    var pop = document.createElement('div');
    pop.className = 'tag-popover';
    pop.addEventListener('click', function (e) { e.stopPropagation(); });

    function renderPopBody(query) {
      var q = String(query || '').trim().toLowerCase();
      var list = state.tags.filter(function (t) {
        return !q || t.name.toLowerCase().indexOf(q) !== -1 || (CATEGORY_LABELS[t.category] || '').toLowerCase().indexOf(q) !== -1;
      });
      var exact = state.tags.some(function (t) { return t.name.toLowerCase() === q; });

      var rowsHtml = list.map(function (t) {
        var on = attachedSet.has(Number(t.id));
        return '<button type="button" class="tag-pop-opt' + (on ? ' is-on' : '') + '" data-tid="' + t.id + '">' +
          '<span class="lead-tag-dot" style="background:' + esc(t.color) + '"></span>' +
          '<span class="tag-pop-name">' + esc(t.name) + '</span>' +
          '<span class="tag-pop-cat">' + esc(CATEGORY_LABELS[t.category] || t.category) + '</span>' +
          '<span class="tag-pop-chk">' + (on ? '✓' : '') + '</span>' +
          '</button>';
      }).join('');

      if (!rowsHtml && !q) {
        rowsHtml = '<div class="tag-pop-empty">' + (state.loaded ? 'Nenhuma tag cadastrada ainda.' : 'Carregando tags...') + '</div>';
      }
      if (q && !exact) {
        var randColor = PALETTE[state.tags.length % PALETTE.length];
        rowsHtml += '<button type="button" class="tag-pop-create" data-create="' + esc(query.trim()) + '" data-color="' + randColor + '">' +
          '+ Criar tag "<strong>' + esc(query.trim()) + '</strong>"</button>';
      }
      var listEl = pop.querySelector('.tag-pop-list');
      if (listEl) {
        listEl.innerHTML = rowsHtml;
        listEl.querySelectorAll('.tag-pop-opt').forEach(function (btn) {
          btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var tid = Number(btn.dataset.tid);
            var wasOn = attachedSet.has(tid);
            btn.disabled = true;
            toggleTagOnPhone(phone, tid, wasOn, function (updatedTags) {
              attachedSet = new Set(updatedTags.map(function (t) { return Number(t.id); }));
              var inp = pop.querySelector('.tag-pop-search');
              renderPopBody(inp ? inp.value : '');
            });
          });
        });
        var createBtn = listEl.querySelector('.tag-pop-create');
        if (createBtn) {
          createBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var newName = createBtn.dataset.create;
            var newColor = createBtn.dataset.color || PALETTE[0];
            createBtn.disabled = true;
            bridge().api('/admin/tags', { method: 'POST', body: { name: newName, color: newColor, category: 'geral' } }).then(function (r) {
              if (r && r.ok && r.tag) {
                state.tags = r.tags || state.tags.concat([r.tag]);
                state.loaded = true;
                toggleTagOnPhone(phone, r.tag.id, false, function (updatedTags) {
                  attachedSet = new Set(updatedTags.map(function (t) { return Number(t.id); }));
                  var inp = pop.querySelector('.tag-pop-search');
                  if (inp) inp.value = '';
                  renderPopBody('');
                  if (bridge().showToast) bridge().showToast('Tag "' + r.tag.name + '" criada e aplicada', 'ok');
                });
              } else {
                createBtn.disabled = false;
                if (bridge().showToast) bridge().showToast((r && r.error) || 'Falha ao criar tag', 'error');
              }
            });
          });
        }
      }
    }

    pop.innerHTML =
      '<div class="tag-pop-head">' +
        '<input type="text" class="tag-pop-search" placeholder="Buscar ou criar tag...">' +
        '<button type="button" class="tag-pop-mgr" title="Gerenciar tags">⚙</button>' +
      '</div>' +
      '<div class="tag-pop-list"></div>';

    document.body.appendChild(pop);
    state.openPopover = pop;

    var rect = anchorBtn.getBoundingClientRect();
    var popW = 256;
    var left = Math.min(window.innerWidth - popW - 12, Math.max(12, rect.left));
    var top = rect.bottom + 6;
    if (top + 270 > window.innerHeight) {
      top = Math.max(12, rect.top - 276);
    }
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';

    var searchInp = pop.querySelector('.tag-pop-search');
    searchInp.addEventListener('input', function () { renderPopBody(searchInp.value); });
    pop.querySelector('.tag-pop-mgr').addEventListener('click', function (e) {
      e.stopPropagation();
      closePopover();
      openManagerModal();
    });

    if (!state.loaded) {
      renderPopBody('');
      load().then(function () { renderPopBody(searchInp.value); });
    } else {
      renderPopBody('');
    }
    setTimeout(function () { try { searchInp.focus(); } catch (e) {} }, 10);
  }

  function renderLeadTags(containerEl, phone, tags) {
    if (!containerEl) return;
    containerEl.dataset.phone = phone || '';
    var list = Array.isArray(tags) ? tags : [];
    var html = '';
    list.forEach(function (t) {
      html += '<span class="lead-tag-pill is-removable" style="' + tagStyle(t.color) + '">' +
        '<span class="lead-tag-dot" style="background:' + esc(t.color) + '"></span>' +
        esc(t.name) +
        '<button type="button" class="lead-tag-x" data-tid="' + t.id + '" title="Remover tag">×</button>' +
        '</span>';
    });
    if (phone) {
      html += '<button type="button" class="tag-add-btn" title="Adicionar ou remover tags">+ Tag</button>';
    } else if (!list.length) {
      html = '<span style="font-size:12px;color:var(--ink-3)">Selecione um hóspede</span>';
    }
    containerEl.innerHTML = html;

    containerEl.querySelectorAll('.lead-tag-x').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleTagOnPhone(phone, Number(btn.dataset.tid), true);
      });
    });
    var addBtn = containerEl.querySelector('.tag-add-btn');
    if (addBtn) {
      addBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        openTagPopover(addBtn, phone, list);
      });
    }
  }

  // ── MODAL GERENCIAR TAGS ──
  function renderManagerList() {
    var box = $('tag-mgr-list');
    if (!box) return;
    if (!state.tags.length) {
      box.innerHTML = '<div class="empty-note" style="padding:18px">Nenhuma tag cadastrada ainda. Crie a primeira acima!</div>';
      return;
    }
    box.innerHTML = state.tags.map(function (t) {
      return '<div class="tag-mgr-row">' +
        '<span class="lead-tag-pill" style="' + tagStyle(t.color) + '">' +
          '<span class="lead-tag-dot" style="background:' + esc(t.color) + '"></span>' + esc(t.name) +
        '</span>' +
        '<span class="tag-mgr-meta">' + esc(CATEGORY_LABELS[t.category] || t.category) + ' · ' + (t.usageCount || 0) + ' ' + (t.usageCount === 1 ? 'lead' : 'leads') + '</span>' +
        '<div class="tag-mgr-acts">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-edit="' + t.id + '">Editar</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-del="' + t.id + '" style="color:var(--danger)">Excluir</button>' +
        '</div>' +
      '</div>';
    }).join('');

    box.querySelectorAll('[data-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var t = state.tags.find(function (x) { return x.id === Number(btn.dataset.edit); });
        if (!t) return;
        state.editingId = t.id;
        state.selectedColor = t.color;
        $('tag-mgr-name').value = t.name;
        $('tag-mgr-cat').value = t.category || 'geral';
        $('tag-mgr-submit').textContent = 'Salvar alterações';
        $('tag-mgr-cancel-edit').style.display = '';
        renderSwatches();
        $('tag-mgr-name').focus();
      });
    });

    box.querySelectorAll('[data-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var t = state.tags.find(function (x) { return x.id === Number(btn.dataset.del); });
        if (!t) return;
        var ask = typeof window.confirmModal === 'function'
          ? window.confirmModal({
              title: 'Excluir tag "' + t.name + '"?',
              message: 'A tag será removida de todos os ' + (t.usageCount || 0) + ' leads vinculados. Os leads e conversas não serão apagados.',
              confirmText: 'Sim, excluir tag',
              tone: 'danger',
              icon: '#i-trash'
            })
          : Promise.resolve(confirm('Excluir tag "' + t.name + '"?'));
        ask.then(function (ok) {
          if (!ok) return;
          bridge().api('/admin/tags/' + t.id, { method: 'DELETE' }).then(function (r) {
            if (r && r.ok) {
              if (state.inboxFilterId === t.id) state.inboxFilterId = null;
              if (state.kanbanFilterId === t.id) state.kanbanFilterId = null;
              state.tags = r.tags || [];
              if (state.editingId === t.id) resetManagerForm();
              renderManagerList();
              renderInboxFilterBar();
              renderKanbanFilterSelect();
              if (bridge().showToast) bridge().showToast('Tag excluída', 'ok');
              if (bridge().loadConversations) bridge().loadConversations();
              if (bridge().loadKanban) bridge().loadKanban();
            }
          });
        });
      });
    });
  }

  function renderSwatches() {
    var box = $('tag-mgr-swatches');
    if (!box) return;
    box.innerHTML = PALETTE.map(function (c) {
      var act = state.selectedColor.toLowerCase() === c.toLowerCase() ? ' active' : '';
      return '<button type="button" class="tag-swatch' + act + '" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>';
    }).join('');
    box.querySelectorAll('.tag-swatch').forEach(function (b) {
      b.addEventListener('click', function () {
        state.selectedColor = b.dataset.color;
        renderSwatches();
      });
    });
  }

  function resetManagerForm() {
    state.editingId = null;
    state.selectedColor = PALETTE[state.tags.length % PALETTE.length];
    if ($('tag-mgr-name')) $('tag-mgr-name').value = '';
    if ($('tag-mgr-cat')) $('tag-mgr-cat').value = 'geral';
    if ($('tag-mgr-submit')) $('tag-mgr-submit').textContent = 'Criar tag';
    if ($('tag-mgr-cancel-edit')) $('tag-mgr-cancel-edit').style.display = 'none';
    renderSwatches();
  }

  function openManagerModal() {
    var ov = $('tag-manager-modal');
    if (!ov) return;
    resetManagerForm();
    ov.classList.add('active');
    load().then(renderManagerList);
    if (!ov.dataset.bound) {
      ov.dataset.bound = '1';
      $('tag-mgr-close').addEventListener('click', function () { ov.classList.remove('active'); });
      ov.addEventListener('click', function (e) { if (e.target === ov) ov.classList.remove('active'); });
      $('tag-mgr-cancel-edit').addEventListener('click', resetManagerForm);
      $('tag-mgr-form').addEventListener('submit', function (e) {
        e.preventDefault();
        var name = ($('tag-mgr-name').value || '').trim();
        var category = $('tag-mgr-cat').value || 'geral';
        if (!name) {
          if (bridge().showToast) bridge().showToast('Digite um nome para a tag', 'error');
          return;
        }
        var wasEditing = !!state.editingId;
        var editTargetId = state.editingId;
        var btn = $('tag-mgr-submit');
        btn.disabled = true;
        var req = wasEditing
          ? bridge().api('/admin/tags/' + editTargetId, { method: 'PUT', body: { name: name, color: state.selectedColor, category: category } })
          : bridge().api('/admin/tags', { method: 'POST', body: { name: name, color: state.selectedColor, category: category } });
        req.then(function (r) {
          if (r && r.ok) {
            state.tags = r.tags || state.tags;
            state.loaded = true;
            resetManagerForm();
            renderManagerList();
            renderInboxFilterBar();
            renderKanbanFilterSelect();
            if (bridge().showToast) bridge().showToast(wasEditing ? 'Tag atualizada!' : 'Tag criada!', 'ok');
            if (bridge().loadConversations) bridge().loadConversations();
            if (bridge().loadKanban) bridge().loadKanban();
          } else {
            if (bridge().showToast) bridge().showToast((r && r.error) || 'Erro ao salvar tag', 'error');
          }
        }).finally(function () { btn.disabled = false; });
      });
    }
  }

  function load() {
    var api = bridge().api;
    if (!api) return Promise.resolve([]);
    return api('/admin/tags').then(function (d) {
      if (d && d.ok && Array.isArray(d.tags)) {
        state.tags = d.tags;
        state.loaded = true;
        renderInboxFilterBar();
        renderKanbanFilterSelect();
      }
      return state.tags;
    }).catch(function () { return state.tags; });
  }

  window.AdminTags = {
    load: load,
    getAll: function () { return state.tags; },
    getInboxFilterId: function () { return state.inboxFilterId; },
    getKanbanFilterId: function () { return state.kanbanFilterId; },
    renderPillsHtml: renderPillsHtml,
    renderLeadTags: renderLeadTags,
    openTagPopover: openTagPopover,
    openManagerModal: openManagerModal
  };

  // Carrega automaticamente assim que /tags.js termina de executar (caso o usuário já esteja logado)
  try {
    if (localStorage.getItem('admin_token')) {
      load();
    }
  } catch (e) {}
})();
