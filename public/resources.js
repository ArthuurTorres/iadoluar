(function () {
  'use strict';

  var state = {
    folders: [],
    items: [],
    activeFolder: 'all', // 'all' | 'none' | folder.id
    kindFilter: 'all', // 'all' | 'text' | 'audio'
    search: '',
    chatFolder: 'all',
    chatSearch: '',
    loaded: false,
    // Audio recording / upload inside resource modal
    pendingAudioB64: null,
    pendingAudioMime: null,
    pendingAudioDuration: null,
    recorder: null,
    recChunks: [],
    recStartAt: 0,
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
      showToast: function (msg) { console.log('[resources]', msg); },
      showScreen: function () {},
      getCurrentConversation: function () { return ''; },
      insertIntoReply: function () {},
      refreshActiveChat: function () {},
    };
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function folderNameById(fid) {
    if (!fid) return 'Sem pasta';
    var f = state.folders.find(function (x) { return x.id === fid; });
    return f ? f.name : 'Sem pasta';
  }

  function load(cb) {
    bridge().api('/admin/resources').then(function (d) {
      if (!d || !d.ok) return;
      state.folders = d.folders || [];
      state.items = d.items || [];
      state.loaded = true;
      renderScreen();
      renderChatPanel();
      if (cb) cb();
    }).catch(function () {});
  }

  // =========================================================================
  // 1. DEDICATED RECURSOS & RESPOSTAS MANAGEMENT SCREEN
  // =========================================================================
  function renderScreen() {
    renderFoldersList();
    renderItemsGrid();
  }

  function renderFoldersList() {
    var box = $('res-folders-list');
    if (!box) return;
    box.innerHTML = '';

    var makeRow = function (id, label, count, removable) {
      var row = document.createElement('div');
      row.className = 'res-folder-row' + (state.activeFolder === id ? ' active' : '');
      row.innerHTML =
        '<button type="button" class="res-folder-btn">' +
          '<svg class="ico ico-sm"><use href="#i-folder"/></svg>' +
          '<span class="res-folder-name">' + escHtml(label) + '</span>' +
          '<span class="res-folder-cnt">' + count + '</span>' +
        '</button>' +
        (removable
          ? '<button type="button" class="res-folder-del" title="Excluir pasta">✕</button>'
          : '');
      row.querySelector('.res-folder-btn').addEventListener('click', function () {
        state.activeFolder = id;
        renderScreen();
      });
      if (removable) {
        row.querySelector('.res-folder-del').addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (!confirm('Excluir a pasta "' + label + '"? Os itens serão mantidos em "Sem pasta".')) return;
          bridge().api('/admin/resources/folders/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (d) {
            if (d && d.ok) {
              if (state.activeFolder === id) state.activeFolder = 'all';
              bridge().showToast('Pasta excluída', 'ok');
              load();
            }
          });
        });
      }
      box.appendChild(row);
    };

    makeRow('all', 'Todos os recursos', state.items.length, false);
    state.folders.forEach(function (f) {
      var cnt = state.items.filter(function (it) { return it.folderId === f.id; }).length;
      makeRow(f.id, f.name, cnt, true);
    });
    var unfiledCnt = state.items.filter(function (it) { return !it.folderId; }).length;
    if (unfiledCnt > 0) makeRow('none', 'Sem pasta', unfiledCnt, false);
  }

  function renderItemsGrid() {
    var grid = $('res-items-grid');
    if (!grid) return;

    var q = state.search.trim().toLowerCase();
    var filtered = state.items.filter(function (it) {
      if (state.activeFolder === 'none' && it.folderId) return false;
      if (state.activeFolder !== 'all' && state.activeFolder !== 'none' && it.folderId !== state.activeFolder) return false;
      if (state.kindFilter !== 'all' && it.kind !== state.kindFilter) return false;
      if (q && !(it.title || '').toLowerCase().includes(q) && !(it.content || '').toLowerCase().includes(q)) return false;
      return true;
    });

    if (!filtered.length) {
      grid.innerHTML = '<div class="empty-note" style="grid-column:1/-1;padding:36px 20px">Nenhum recurso encontrado nesta pasta. Clique em <strong>+ Nova mensagem</strong> ou <strong>🎤 Novo áudio</strong> para cadastrar.</div>';
      return;
    }

    grid.innerHTML = '';
    filtered.forEach(function (it) {
      var card = document.createElement('article');
      card.className = 'res-card';
      var isAudio = it.kind === 'audio';
      card.innerHTML =
        '<div class="res-card-head">' +
          '<span class="pill ' + (isAudio ? 'pill-info' : 'pill-neutral') + '">' + (isAudio ? '🎤 Áudio' : '💬 Mensagem') + '</span>' +
          '<span class="res-card-folder">' + escHtml(folderNameById(it.folderId)) + '</span>' +
        '</div>' +
        '<h3 class="res-card-title">' + escHtml(it.title) + '</h3>' +
        (isAudio
          ? (it.audioUrl ? '<audio controls class="res-audio-player" src="' + escHtml(it.audioUrl) + '"></audio>' : '<div class="res-card-body">Áudio indisponível</div>')
          : '<div class="res-card-body">' + escHtml(it.content) + '</div>') +
        '<div class="res-card-foot">' +
          (!isAudio ? '<button type="button" class="btn btn-ghost btn-sm" data-act="copy"><svg class="ico ico-sm"><use href="#i-copy"/></svg> Copiar</button>' : '<span></span>') +
          '<div style="display:flex;gap:6px">' +
            '<button type="button" class="btn btn-ghost btn-sm" data-act="edit">Editar</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-act="del" style="color:var(--danger)">Excluir</button>' +
          '</div>' +
        '</div>';

      var copyBtn = card.querySelector('[data-act="copy"]');
      if (copyBtn) {
        copyBtn.addEventListener('click', function () {
          navigator.clipboard.writeText(it.content || '').then(function () {
            bridge().showToast('Mensagem copiada!', 'ok');
          });
        });
      }
      card.querySelector('[data-act="edit"]').addEventListener('click', function () {
        openItemModal(it.kind, it);
      });
      card.querySelector('[data-act="del"]').addEventListener('click', function () {
        if (!confirm('Excluir "' + it.title + '"?')) return;
        bridge().api('/admin/resources/items/' + encodeURIComponent(it.id), { method: 'DELETE' }).then(function (d) {
          if (d && d.ok) {
            bridge().showToast('Recurso excluído', 'ok');
            load();
          }
        });
      });

      grid.appendChild(card);
    });
  }

  // ── MODAL CREATE / EDIT RESOURCE ──
  function openItemModal(kind, existing) {
    var modal = $('res-item-modal');
    if (!modal) return;
    var isAudio = (existing ? existing.kind : kind) === 'audio';

    state.pendingAudioB64 = null;
    state.pendingAudioMime = null;
    state.pendingAudioDuration = null;

    $('rim-id').value = existing ? existing.id : '';
    $('rim-kind').value = isAudio ? 'audio' : 'text';
    $('rim-title').textContent = existing
      ? (isAudio ? 'Editar Áudio Pré-definido' : 'Editar Mensagem Pré-definida')
      : (isAudio ? 'Novo Áudio Pré-definido' : 'Nova Mensagem Pré-definida');
    $('rim-name').value = existing ? existing.title : '';
    $('rim-content').value = existing ? (existing.content || '') : '';

    var sel = $('rim-folder');
    sel.innerHTML = '<option value="">Sem pasta</option>';
    state.folders.forEach(function (f) {
      var opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.name;
      sel.appendChild(opt);
    });
    if (existing && existing.folderId) sel.value = existing.folderId;
    else if (state.activeFolder && state.activeFolder !== 'all' && state.activeFolder !== 'none') sel.value = state.activeFolder;

    $('rim-text-wrap').style.display = isAudio ? 'none' : 'block';
    $('rim-audio-wrap').style.display = isAudio ? 'block' : 'none';
    $('rim-rec-status').textContent = '';

    var prev = $('rim-audio-preview');
    if (isAudio && existing && existing.audioUrl) {
      prev.src = existing.audioUrl;
      prev.style.display = 'block';
    } else {
      prev.removeAttribute('src');
      prev.style.display = 'none';
    }

    modal.classList.add('active');
    setTimeout(function () { $('rim-name').focus(); }, 60);
  }

  function closeItemModal() {
    stopMicIfActive();
    var m = $('res-item-modal');
    if (m) m.classList.remove('active');
  }

  function stopMicIfActive() {
    if (state.recorder && state.recorder.state === 'recording') {
      try { state.recorder.stop(); } catch (e) {}
    }
    state.recorder = null;
  }

  // =========================================================================
  // 2. DETAILED RESOURCES PICKER INSIDE CONVERSATIONS
  // =========================================================================
  function toggleChatPanel(forceOpen) {
    var panel = $('chat-res-panel');
    if (!panel) return;
    var show = forceOpen !== undefined ? forceOpen : (panel.style.display === 'none' || !panel.style.display);
    panel.style.display = show ? 'flex' : 'none';
    if (show) {
      if (!state.loaded) load();
      else renderChatPanel();
    }
  }

  function renderChatPanel() {
    var tabsBox = $('chat-res-folders');
    var listBox = $('chat-res-list');
    if (!tabsBox || !listBox) return;

    tabsBox.innerHTML = '';
    var addTab = function (id, label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chat-res-tab' + (state.chatFolder === id ? ' active' : '');
      b.textContent = label;
      b.addEventListener('click', function () {
        state.chatFolder = id;
        renderChatPanel();
      });
      tabsBox.appendChild(b);
    };

    addTab('all', 'Todos (' + state.items.length + ')');
    state.folders.forEach(function (f) {
      var cnt = state.items.filter(function (it) { return it.folderId === f.id; }).length;
      if (cnt > 0) addTab(f.id, f.name + ' (' + cnt + ')');
    });

    var q = state.chatSearch.trim().toLowerCase();
    var items = state.items.filter(function (it) {
      if (state.chatFolder !== 'all' && it.folderId !== state.chatFolder) return false;
      if (q && !(it.title || '').toLowerCase().includes(q) && !(it.content || '').toLowerCase().includes(q)) return false;
      return true;
    });

    if (!items.length) {
      listBox.innerHTML = '<div class="empty-note" style="padding:18px">Nenhum recurso encontrado. Clique em <strong>Gerenciar</strong> para cadastrar mensagens ou áudios.</div>';
      return;
    }

    listBox.innerHTML = '';
    items.forEach(function (it) {
      var isAudio = it.kind === 'audio';
      var row = document.createElement('div');
      row.className = 'chat-res-item';
      row.innerHTML =
        '<div class="chat-res-item-top">' +
          '<div class="chat-res-item-title">' +
            '<span class="pill ' + (isAudio ? 'pill-info' : 'pill-neutral') + '" style="font-size:10px;height:19px">' + (isAudio ? '🎤 Áudio' : '💬 Texto') + '</span>' +
            '<strong>' + escHtml(it.title) + '</strong>' +
            '<span class="chat-res-folder-tag">' + escHtml(folderNameById(it.folderId)) + '</span>' +
          '</div>' +
          '<div class="chat-res-item-acts">' +
            (!isAudio ? '<button type="button" class="btn btn-ghost btn-sm" data-act="insert">Inserir</button>' : '') +
            '<button type="button" class="btn btn-brand btn-sm" data-act="send">Enviar agora</button>' +
          '</div>' +
        '</div>' +
        (isAudio
          ? (it.audioUrl ? '<audio controls class="res-audio-player sm" src="' + escHtml(it.audioUrl) + '"></audio>' : '')
          : '<div class="chat-res-item-preview">' + escHtml(it.content) + '</div>');

      var insBtn = row.querySelector('[data-act="insert"]');
      if (insBtn) {
        insBtn.addEventListener('click', function () {
          bridge().insertIntoReply(it.content || '');
          toggleChatPanel(false);
        });
      }

      var sendBtn = row.querySelector('[data-act="send"]');
      sendBtn.addEventListener('click', function () {
        var phone = bridge().getCurrentConversation();
        if (!phone) {
          bridge().showToast('Selecione uma conversa primeiro', 'error');
          return;
        }
        sendBtn.disabled = true;
        sendBtn.textContent = 'Enviando...';
        bridge().api('/admin/conversations/' + encodeURIComponent(phone) + '/resource', {
          method: 'POST',
          body: { resourceId: it.id },
        }).then(function (d) {
          sendBtn.disabled = false;
          sendBtn.textContent = 'Enviar agora';
          if (d && d.ok) {
            bridge().showToast(isAudio ? 'Áudio enviado ao hóspede!' : 'Mensagem enviada ao hóspede!', 'ok');
            toggleChatPanel(false);
            bridge().refreshActiveChat();
          } else {
            bridge().showToast((d && d.error) || 'Erro ao enviar recurso', 'error');
          }
        }).catch(function () {
          sendBtn.disabled = false;
          sendBtn.textContent = 'Enviar agora';
          bridge().showToast('Erro de conexão ao enviar', 'error');
        });
      });

      listBox.appendChild(row);
    });
  }

  // =========================================================================
  // 3. BIND EVENTS
  // =========================================================================
  function bindEvents() {
    if ($('res-btn-new-folder')) $('res-btn-new-folder').addEventListener('click', function () {
      var name = prompt('Nome da nova pasta (ex.: Pós-reserva, Passeios, Regras):');
      if (!name || !name.trim()) return;
      bridge().api('/admin/resources/folders', {
        method: 'POST',
        body: { name: name.trim() },
      }).then(function (d) {
        if (d && d.ok) {
          bridge().showToast('Pasta criada!', 'ok');
          load();
        } else {
          bridge().showToast((d && d.error) || 'Erro ao criar pasta', 'error');
        }
      });
    });

    if ($('res-btn-new-text')) $('res-btn-new-text').addEventListener('click', function () { openItemModal('text', null); });
    if ($('res-btn-new-audio')) $('res-btn-new-audio').addEventListener('click', function () { openItemModal('audio', null); });

    if ($('res-search')) $('res-search').addEventListener('input', function () {
      state.search = this.value;
      renderItemsGrid();
    });

    var kf = $('res-kind-filters');
    if (kf) {
      kf.querySelectorAll('.cal-chip').forEach(function (c) {
        c.addEventListener('click', function () {
          kf.querySelectorAll('.cal-chip').forEach(function (x) { x.classList.remove('active'); });
          c.classList.add('active');
          state.kindFilter = c.dataset.rk || 'all';
          renderItemsGrid();
        });
      });
    }

    // Modal controls
    if ($('rim-close')) $('rim-close').addEventListener('click', closeItemModal);
    if ($('rim-cancel')) $('rim-cancel').addEventListener('click', closeItemModal);
    if ($('res-item-modal')) $('res-item-modal').addEventListener('click', function (ev) {
      if (ev.target === $('res-item-modal')) closeItemModal();
    });

    if ($('rim-upload-btn')) $('rim-upload-btn').addEventListener('click', function () {
      $('rim-audio-file').click();
    });

    if ($('rim-audio-file')) $('rim-audio-file').addEventListener('change', function () {
      var file = this.files && this.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        state.pendingAudioB64 = String(reader.result || '');
        state.pendingAudioMime = file.type || 'audio/mpeg';
        $('rim-rec-status').textContent = 'Arquivo pronto: ' + file.name;
        var prev = $('rim-audio-preview');
        prev.src = state.pendingAudioB64;
        prev.style.display = 'block';
      };
      reader.readAsDataURL(file);
    });

    if ($('rim-rec-btn')) $('rim-rec-btn').addEventListener('click', function () {
      if (state.recorder && state.recorder.state === 'recording') {
        state.recorder.stop();
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        bridge().showToast('Microfone requer HTTPS — use "Escolher arquivo de áudio"', 'error');
        return;
      }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var mime = MediaRecorder.isTypeSupported('audio/ogg;codecs=opus') ? 'audio/ogg;codecs=opus' : 'audio/webm';
        var mr = new MediaRecorder(stream, { mimeType: mime });
        state.recorder = mr;
        state.recChunks = [];
        state.recStartAt = Date.now();
        $('rim-rec-btn').textContent = '⏹ Parar gravação';
        $('rim-rec-status').textContent = 'Gravando...';

        mr.ondataavailable = function (e) { if (e.data && e.data.size > 0) state.recChunks.push(e.data); };
        mr.onstop = function () {
          stream.getTracks().forEach(function (t) { t.stop(); });
          var blob = new Blob(state.recChunks, { type: mime });
          state.pendingAudioDuration = Math.max(1, Math.round((Date.now() - state.recStartAt) / 1000));
          var reader = new FileReader();
          reader.onload = function () {
            state.pendingAudioB64 = String(reader.result || '');
            state.pendingAudioMime = mime;
            $('rim-rec-btn').textContent = '🎤 Gravar novamente';
            $('rim-rec-status').textContent = 'Áudio gravado (' + state.pendingAudioDuration + 's)';
            var prev = $('rim-audio-preview');
            prev.src = state.pendingAudioB64;
            prev.style.display = 'block';
          };
          reader.readAsDataURL(blob);
        };
        mr.start();
      }).catch(function () {
        bridge().showToast('Permissão de microfone negada', 'error');
      });
    });

    if ($('rim-form')) $('rim-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var id = $('rim-id').value;
      var kind = $('rim-kind').value;
      var title = $('rim-name').value.trim();
      var folderId = $('rim-folder').value || null;
      var content = $('rim-content').value.trim();

      var payload = { kind: kind, title: title, folderId: folderId, content: content };
      if (kind === 'audio') {
        if (!id && !state.pendingAudioB64) {
          bridge().showToast('Grave ou selecione um arquivo de áudio', 'error');
          return;
        }
        if (state.pendingAudioB64) {
          payload.audioBase64 = state.pendingAudioB64;
          payload.mimetype = state.pendingAudioMime;
          payload.durationSec = state.pendingAudioDuration;
        }
      }

      var req = id
        ? bridge().api('/admin/resources/items/' + encodeURIComponent(id), { method: 'PUT', body: payload })
        : bridge().api('/admin/resources/items', { method: 'POST', body: payload });

      req.then(function (d) {
        if (d && d.ok) {
          closeItemModal();
          bridge().showToast(id ? 'Recurso atualizado!' : 'Recurso salvo!', 'ok');
          load();
        } else {
          bridge().showToast((d && d.error) || 'Erro ao salvar recurso', 'error');
        }
      });
    });

    // Chat picker triggers
    if ($('btn-chat-resources')) $('btn-chat-resources').addEventListener('click', function () { toggleChatPanel(); });
    if ($('btn-open-resources-tool')) $('btn-open-resources-tool').addEventListener('click', function () { toggleChatPanel(); });
    if ($('chat-res-close')) $('chat-res-close').addEventListener('click', function () { toggleChatPanel(false); });
    if ($('chat-res-manage')) $('chat-res-manage').addEventListener('click', function () {
      toggleChatPanel(false);
      bridge().showScreen('resources');
    });
    if ($('chat-res-search')) $('chat-res-search').addEventListener('input', function () {
      state.chatSearch = this.value;
      renderChatPanel();
    });
  }

  bindEvents();

  window.AdminResources = {
    load: load,
    toggleChatPanel: toggleChatPanel,
  };

  if ($('view-resources') && $('view-resources').classList.contains('active') && localStorage.getItem('admin_token')) {
    load();
  }
})();
