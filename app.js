/* =========================================================================
   AI 비서실 프런트엔드
   - 구글 로그인 → 세션 토큰을 sessionStorage 에만 보관
   - 탭 1 비서실 지시 : 25초 폴링, 화면에 뜨면 즉시 ack
   - 탭 2 에이전트 채팅방 : 28초 피드 동기화, 말풍선 대화
   - 비밀값 없음. 공용 키는 서버(Render 환경변수)에만 있습니다.
   ========================================================================= */
(function () {
  'use strict';

  var CFG = Object.assign(
    {
      GOOGLE_CLIENT_ID: '',
      RELAY_URL: '',
      OFFICE_POLL_MS: 25000,
      ROOM_POLL_MS: 28000,
      DEFAULT_MEETING_TURNS: 4,
      MEETING_TURN_OPTIONS: [4, 6, 8]
    },
    window.AI_OFFICE_CONFIG || {}
  );

  var KEYS = {
    session: 'aiOffice.session',
    turns: 'aiOffice.meetingTurns',
    tab: 'aiOffice.tab'
  };
  var HEADER_RE = /^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제:\s*/;

  var state = {
    session: null,
    tab: 'office',
    source: 'web',
    mode: 'single',
    turns: 4,
    officeItems: [],
    feed: [],
    acked: {},
    rendered: {},
    tidy: false,
    preview: false,
    officeTimer: null,
    roomTimer: null,
    officeBusy: false,
    roomBusy: false,
    sending: false
  };

  // ------------------------------------------------------------------ DOM
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // -------------------------------------------------------------- helpers
  function configReady() {
    return (
      !!CFG.GOOGLE_CLIENT_ID &&
      CFG.GOOGLE_CLIENT_ID.indexOf('YOUR_GOOGLE_CLIENT_ID') === -1 &&
      !!CFG.RELAY_URL &&
      CFG.RELAY_URL.indexOf('YOUR-RELAY') === -1
    );
  }

  function speaker(source) {
    if (source === 'pickle') return { key: 'pickle', name: '피클 AI', initial: '피' };
    return { key: 'muse', name: '메타 뮤즈', initial: '뮤' };
  }

  function parseBody(text) {
    var raw = String(text == null ? '' : text);
    var match = HEADER_RE.exec(raw);
    if (!match) return { turn: null, max: null, topic: '', body: raw, isTurn: false };
    var rest = raw.slice(match[0].length);
    var lines = rest.split('\n');
    var topic = (lines.shift() || '').trim();
    var extra = lines.join('\n').trim();
    return {
      turn: parseInt(match[1], 10),
      max: parseInt(match[2], 10),
      topic: topic,
      body: extra ? topic + '\n' + extra : topic,
      isTurn: true
    };
  }

  function displayMessage(item) {
    var parsed = parseBody(item.message);
    return parsed.isTurn && item.turn_index >= 2 ? '' : parsed.body;
  }

  function displayReply(item) {
    if (!item.reply) return '';
    if (item.reply_display) return String(item.reply_display);
    return parseBody(item.reply).body;
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    var hh = String(date.getHours()).padStart(2, '0');
    var mm = String(date.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  // ------------------------------------------------------------- storage
  function loadSession() {
    try {
      var raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !data.token) return null;
      if (data.exp && data.exp * 1000 <= Date.now()) {
        sessionStorage.removeItem(KEYS.session);
        return null;
      }
      return data;
    } catch (err) {
      return null;
    }
  }

  function saveSession(session) {
    try {
      sessionStorage.setItem(KEYS.session, JSON.stringify(session));
    } catch (err) {
      /* 저장 실패는 무시: 새로고침하면 다시 로그인 */
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(KEYS.session);
    } catch (err) {
      /* noop */
    }
    state.session = null;
  }

  function loadTurns() {
    var options = CFG.MEETING_TURN_OPTIONS || [4, 6, 8];
    var saved = 0;
    try {
      saved = parseInt(sessionStorage.getItem(KEYS.turns) || '0', 10);
    } catch (err) {
      saved = 0;
    }
    if (options.indexOf(saved) === -1) saved = CFG.DEFAULT_MEETING_TURNS || 4;
    if (options.indexOf(saved) === -1) saved = options[0];
    return saved;
  }

  function saveTurns(value) {
    try {
      sessionStorage.setItem(KEYS.turns, String(value));
    } catch (err) {
      /* noop */
    }
  }

  // ----------------------------------------------------------------- API
  function ApiError(message, status) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function api(path, options) {
    options = options || {};
    var url = String(CFG.RELAY_URL).replace(/\/+$/, '') + path;
    var headers = { 'Content-Type': 'application/json' };
    if (state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    return fetch(url, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    })
      .catch(function () {
        throw new ApiError('릴레이에 연결하지 못했어요. 네트워크와 RELAY_URL 을 확인해 주세요.');
      })
      .then(function (res) {
        if (res.status === 401) {
          forceSignOut('세션이 만료됐어요. 다시 로그인해 주세요.');
          throw new ApiError('로그인이 필요합니다.', 401);
        }
        var retry = res.headers.get('Retry-After');
        return res.text().then(function (text) {
          var data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (err) {
              data = null;
            }
          }
          if (res.status === 429) {
            throw new ApiError(
              '너무 자주 보냈어요. ' + (retry ? retry + '초' : '잠시') + ' 뒤에 다시 시도해 주세요.',
              429
            );
          }
          if (!res.ok) {
            var detail = (data && (data.detail || data.message)) || text || '요청이 실패했어요.';
            if (typeof detail !== 'string') detail = JSON.stringify(detail);
            throw new ApiError(detail + ' (' + res.status + ')', res.status);
          }
          return data || {};
        });
      });
  }

  // -------------------------------------------------------------- screens
  function showLogin(note, ok) {
    stopTimers();
    $('app-screen').hidden = true;
    $('login-screen').hidden = false;
    var noteEl = $('login-note');
    noteEl.textContent = note || '';
    noteEl.className = 'note' + (ok ? ' ok' : '');
    var setup = $('setup-notice');
    setup.hidden = configReady() || state.preview;
    if (state.preview) return;
    if (!configReady()) return;
    // 세션이 만료돼 돌아온 경우에도 버튼이 뜨도록 매번 초기화한다.
    if (window.google && google.accounts && google.accounts.id) {
      setupGoogle();
    } else {
      waitForGoogle();
    }
  }

  function showApp() {
    $('login-screen').hidden = true;
    $('app-screen').hidden = false;
    $('me-email').textContent = state.session ? state.session.email || '' : '';
    switchTab(state.tab, true);
  }

  function forceSignOut(note) {
    clearSession();
    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* noop */
      }
    }
    showLogin(note || '');
  }

  // ----------------------------------------------------------- google auth
  function buttonOptions() {
    return {
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: 'signin_with',
      logo_alignment: 'left',
      locale: 'ko',
      width: 300
    };
  }

  function waitForGoogle(attempt) {
    attempt = attempt || 0;
    if (window.google && google.accounts && google.accounts.id) {
      setupGoogle();
      return;
    }
    if (attempt > 80) {
      $('login-note').textContent = '구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.';
      return;
    }
    setTimeout(function () {
      waitForGoogle(attempt + 1);
    }, 250);
  }

  function mountGoogleButton() {
    var host = $('gsi-button');
    if (!host) return;
    host.innerHTML = '';
    try {
      google.accounts.id.renderButton(host, buttonOptions());
    } catch (err) {
      /* 렌더 실패는 무시하고 다음 시도에 맡긴다 */
    }
  }

  function setupGoogle() {
    if (!configReady()) {
      $('setup-notice').hidden = false;
      return;
    }
    try {
      google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true
      });
    } catch (err) {
      /* 이미 초기화된 경우는 그대로 진행 */
    }
    mountGoogleButton();
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      $('login-note').textContent = '로그인이 취소됐어요.';
      return;
    }
    $('login-note').textContent = '확인 중…';
    api('/api/auth/google', {
      method: 'POST',
      body: { credential: response.credential }
    })
      .then(function (data) {
        var exp = data.expires_at ? Math.floor(Date.parse(data.expires_at) / 1000) : 0;
        state.session = {
          token: data.session_token,
          email: data.email,
          name: data.name || '',
          picture: data.picture || '',
          exp: exp
        };
        saveSession(state.session);
        $('login-note').textContent = '';
        showApp();
      })
      .catch(function (err) {
        $('login-note').textContent = err.message || '로그인하지 못했어요.';
      });
  }

  // ----------------------------------------------------------------- tabs
  function switchTab(tab, force) {
    if (!force && state.tab === tab) return;
    state.tab = tab === 'room' ? 'room' : 'office';
    try {
      sessionStorage.setItem(KEYS.tab, state.tab);
    } catch (err) {
      /* noop */
    }

    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i += 1) {
      var active = tabs[i].getAttribute('data-tab') === state.tab;
      tabs[i].classList.toggle('is-active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    $('tab-office').hidden = state.tab !== 'office';
    $('tab-room').hidden = state.tab !== 'room';

    stopTimers();
    if (state.tab === 'office') {
      startOffice();
    } else {
      startRoom();
    }
  }

  function stopTimers() {
    if (state.officeTimer) {
     clearInterval(state.officeTimer);
      state.officeTimer = null;
    }
    if (state.roomTimer) {
      clearInterval(state.roomTimer);
      state.roomTimer = null;
    }
  }

  function startOffice() {
    syncOffice();
    state.officeTimer = setInterval(syncOffice, CFG.OFFICE_POLL_MS || 25000);
  }

  function startRoom() {
    syncRoom();
    state.roomTimer = setInterval(syncRoom, CFG.ROOM_POLL_MS || 28000);
  }

  // ------------------------------------------------------- 탭 1: 비서실 지시
  function syncOffice() {
    if (state.officeBusy || state.preview) return Promise.resolve();
    state.officeBusy = true;
    return api('/api/muse-chat/signal')
      .then(function (signal) {
        var jobs = [api('/api/muse-chat/replies?limit=60')];
        if (signal && signal.counts && signal.counts.total > 0) {
          jobs.push(api('/api/muse-chat/pending?limit=60'));
        }
        return Promise.all(jobs);
      })
      .then(function (results) {
        var replies = (results[0] && results[0].items) || [];
        var pendingItems = (results[1] && results[1].items) || [];
        var merged = {};
        pendingItems.concat(replies).forEach(function (item) {
          if (!item || !item.id) return;
          if (!merged[item.id]) merged[item.id] = item;
          else if (item.status === 'done') merged[item.id] = item;
        });
        state.officeItems = Object.keys(merged)
          .map(function (key) {
            return merged[key];
          })
          .sort(function (a, b) {
            return String(a.created_at).localeCompare(String(b.created_at));
          });
        renderOffice();
        ackShown();
      })
      .catch(function (err) {
        var box = $('office-feedback');
        if (err && err.status !== 401) {
          box.textContent = err.message;
          box.className = 'feedback error';
        }
      })
      .then(function () {
        state.officeBusy = false;
      });
  }

  function ackShown() {
    var fresh = state.officeItems
      .filter(function (item) {
        return !state.acked[item.id];
      })
      .map(function (item) {
        return item.id;
      });
    if (!fresh.length) return;
    var ids = fresh.slice(0, 50);
    ids.forEach(function (id) {
      state.acked[id] = true;
    });
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } }).catch(function () {
      /* ack 실패는 다음 폴링에서 다시 시도한다 */
      ids.forEach(function (id) {
        delete state.acked[id];
      });
    });
  }

  function renderOffice() {
    var list = $('office-list');
    var empty = $('office-empty');
    if (!state.officeItems.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    var html = state.officeItems
      .slice()
      .reverse()
      .map(function (item) {
        var who = speaker(item.source);
        var parsed = parseBody(item.message);
        var meeting = !!item.meeting_id;
        var body = meeting && item.turn_index >= 2 ? '' : parsed.body;
        var parts = [];
        parts.push('<li class="office-item">');
        parts.push('<div class="office-meta">');
        parts.push('<span class="pill-badge ' + who.key + '">' + esc(who.name) + '</span>');
        if (meeting) {
          parts.push(
            '<span class="pill-badge turn">회의 ' +
              esc(item.turn_index || 1) +
              '/' +
              esc(item.max_turns || 1) +
              '</span>'
          );
        }
        parts.push('<span class="office-time">' + esc(timeLabel(item.created_at)) + '</span>');
        parts.push(
          '<span class="office-state ' +
            (item.status === 'done' ? 'done' : 'pending') +
            '">' +
            (item.status === 'done' ? '답변 완료' : '답변 대기') +
            '</span>'
        );
        parts.push('</div>');
        parts.push('<p class="office-msg">' + esc(body || parsed.topic || '(내용 없음)') + '</p>');
        var reply = displayReply(item);
        if (reply) {
          parts.push(
            '<blockquote class="office-reply ' + who.key + '">' + esc(reply) + '</blockquote>'
          );
        }
        parts.push('</li>');
        return parts.join('');
      })
      .join('');

    list.innerHTML = html;
  }

  function sendOffice() {
    var input = $('office-input');
    var text = input.value.trim();
    var feedback = $('office-feedback');
    if (!text) {
      feedback.textContent = '보낼 내용을 먼저 적어 주세요.';
      feedback.className = 'feedback error';
      input.focus();
      return;
    }
    if (state.preview) {
      feedback.textContent = '미리보기에서는 전송되지 않아요.';
      feedback.className = 'feedback error';
      return;
    }
    if (state.sending) return;
    state.sending = true;
    $('office-send').disabled = true;
    feedback.textContent = '보내는 중…';
    feedback.className = 'feedback';

    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, source: state.source, meeting_turns: 1 }
    })
      .then(function () {
        input.value = '';
        feedback.textContent =
          state.source === 'pickle'
            ? '보냈어요. 피클 AI가 5분 안에 확인해요.'
            : '보냈어요. 25초 안에 답변이 붙어요.';
        return syncOffice();
      })
      .catch(function (err) {
        feedback.textContent = err.message;
        feedback.className = 'feedback error';
      })
      .then(function () {
        state.sending = false;
        $('office-send').disabled = false;
      });
  }

  // --------------------------------------------------- 탭 2: 에이전트 채팅방
  function syncRoom() {
    if (state.roomBusy || state.preview) return Promise.resolve();
    state.roomBusy = true;
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        var items = (data && data.items) || [];
        items.sort(function (a, b) {
          return String(a.created_at).localeCompare(String(b.created_at));
        });
        state.feed = items;
        renderChat();
        renderRoomStatus();
      })
      .catch(function (err) {
        if (err && err.status !== 401) {
          var status = $('room-status');
          status.textContent = err.message;
          status.className = 'status-line';
          status.hidden = false;
        }
      })
      .then(function () {
        state.roomBusy = false;
      });
  }

  function nearBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  }

  function renderChat() {
    var chat = $('chat');
    if (state.tidy) {
      chat.innerHTML =
        '<p class="chat-empty">화면을 정리했어요.<br><strong>되돌리기</strong>를 누르면 그대로 돌아옵니다.</p>';
      return;
    }
    if (!state.feed.length) {
      chat.innerHTML =
        '<p class="chat-empty">아직 대화가 없어요.<br>아래에서 1회 질문을 보내거나 🎭 자동 회의를 켜 보세요.</p>';
      return;
    }

    var stick = nearBottom(chat);
    var frag = document.createDocumentFragment();

    state.feed.forEach(function (item) {
      var meeting = !!item.meeting_id;
      var turn = item.turn_index || 1;
      var max = item.max_turns || 1;
      if (meeting && turn >= 2) {
        frag.appendChild(relayNode(item, turn, max));
      } else {
        var body = displayMessage(item) || parseBody(item.message).topic;
        if (body) frag.appendChild(myBubble(item, body, meeting ? turn : null, meeting ? max : null));
      }
      var reply = displayReply(item);
      if (reply) {
        frag.appendChild(botBubble(item, reply, meeting ? turn : null, meeting ? max : null));
      }
    });

    chat.replaceChildren(frag);
    if (stick) chat.scrollTop = chat.scrollHeight;
  }

  function myBubble(item, text, turn, max) {
    var wrap = el('div', 'msg me');
    var body = el('div', 'msg-body');
    var name = el('p', 'msg-name', '나');
    if (turn) name.appendChild(el('span', 'turn-badge', '회의 ' + turn + '/' + max));
    var bubble = el('div', 'bubble', text);
    var time = el('p', 'msg-time', timeLabel(item.created_at));
    body.appendChild(name);
    body.appendChild(bubble);
    body.appendChild(time);
    wrap.appendChild(body);
    return wrap;
  }

  function botBubble(item, text, turn, max) {
    var who = speaker(item.source);
    var wrap = el('div', 'msg ' + who.key);
    var avatar = el('span', 'avatar ' + who.key, who.initial);
    var body = el('div', 'msg-body');
    var name = el('p', 'msg-name', who.name);
    if (turn) name.appendChild(el('span', 'turn-badge', '회의 ' + turn + '/' + max));
    var bubble = el('div', 'bubble', text);
    var time = el('p', 'msg-time', timeLabel(item.replied_at || item.created_at));
    body.appendChild(name);
    body.appendChild(bubble);
    body.appendChild(time);
    wrap.appendChild(avatar);
    wrap.appendChild(body);
    return wrap;
  }

  function relayNode(item, turn, max) {
    var who = speaker(item.source);
    var done = item.status === 'done';
    var node = el(
      'div',
      'relay' + (done ? ' sent' : ''),
      '🤝 회의 ' + turn + '/' + max + ' · ' + who.name + (done ? '에게 전달됨' : '에게 전달 중')
    );
    return node;
  }

  function renderRoomStatus() {
    var status = $('room-status');
    var pending = state.feed.filter(function (item) {
      return item.status === 'pending';
    });
    if (pending.length) {
      var next = pending[0];
      var who = speaker(next.source);
      status.textContent =
        '다음 답변을 기다려요 · ' +
        who.name +
        (next.meeting_id ? ' (회의 ' + (next.turn_index || 1) + '/' + (next.max_turns || 1) + ')' : '');
      status.className = 'status-line waiting';
      status.hidden = false;
      return;
    }
    var last = state.feed[state.feed.length - 1];
    if (last && last.meeting_id && last.status === 'done' && (last.turns_left || 0) === 0) {
      status.textContent =
        '회의가 끝났어요 · ' + (last.turn_index || 1) + '/' + (last.max_turns || 1) + '턴';
      status.className = 'status-line done';
      status.hidden = false;
      return;
    }
    status.hidden = true;
  }

  function sendRoom() {
    var input = $('room-input');
    var text = input.value.trim();
    var hint = $('room-hint');
    if (!text) {
      hint.textContent = '보낼 내용을 먼저 적어 주세요.';
      input.focus();
      return;
    }
    if (state.preview) {
      hint.textContent = '미리보기에서는 전송되지 않아요.';
      return;
    }
    if (state.sending) return;
    state.sending = true;
    $('room-send').disabled = true;

    var meeting = state.mode === 'meeting';
    var payload = {
      message: text,
      source: state.source,
      meeting_turns: meeting ? state.turns : 1
    };
    if (meeting) payload.topic = text;

    hint.textContent = meeting ? '회의를 시작했어요. 첫 답변을 기다리는 중…' : '보내는 중…';

    api('/api/muse-chat/send', { method: 'POST', body: payload })
      .then(function () {
        input.value = '';
        hint.textContent = meeting
          ? '회의 ' + state.turns + '턴을 시작했어요. ' + state.turns + '턴이 끝나면 마지막 턴에서 마무리돼요.'
          : '보냈어요. 답변은 최대 25초 안에 도착해요.';
        return syncRoom();
      })
      .catch(function (err) {
        hint.textContent = err.message;
      })
      .then(function () {
        state.sending = false;
        $('room-send').disabled = false;
      });
  }

  // ---------------------------------------------------------- UI bindings
  function bindTargets(container) {
    if (!container) return;
    var buttons = container.querySelectorAll('.target');
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener('click', function () {
        state.source = button.getAttribute('data-source') === 'pickle' ? 'pickle' : 'web';
        Array.prototype.forEach.call(buttons, function (other) {
          other.classList.toggle(
            'is-active',
            other.getAttribute('data-source') === state.source
          );
        });
        updatePlaceholders();
      });
    });
  }

  function updatePlaceholders() {
    var who = speaker(state.source).name;
    var officeInput = $('office-input');
    if (officeInput) {
      officeInput.placeholder = who + '에게 한 번만 물어볼 내용을 적어 주세요.';
    }
    var roomInput = $('room-input');
    if (roomInput) {
      roomInput.placeholder =
        state.mode === 'meeting'
          ? '회의 주제를 적어 주세요. ' + state.turns + '턴 동안 ' + who + ' → 피클 AI → … 로 이어져요.'
          : who + '에게 한 번 질문할 내용을 적어 주세요.';
    }
    var hint = $('room-hint');
    if (hint && !state.preview) {
      if (state.mode === 'meeting') {
        hint.textContent =
          '회의를 켜면 1턴은 메타 뮤즈가 먼저 답하고, 답이 올 때마다 다음 AI에게 자동으로 넘어가요.';
      } else {
        hint.textContent = '답변은 최대 25초 안에 도착해요. 회의는 🎭 자동 회의로 켤 수 있어요.';
      }
    }
  }

  function setMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    var modes = document.querySelectorAll('.mode');
    Array.prototype.forEach.call(modes, function (button) {
      button.classList.toggle(
        'is-active',
        button.getAttribute('data-mode') === state.mode
      );
    });
    $('turn-pills').hidden = state.mode !== 'meeting';
    updatePlaceholders();
  }

  function setTurns(value) {
    var options = CFG.MEETING_TURN_OPTIONS || [4, 6, 8];
    state.turns = options.indexOf(value) === -1 ? options[0] : value;
    saveTurns(state.turns);
    var pills = document.querySelectorAll('.pill');
    Array.prototype.forEach.call(pills, function (pill) {
      pill.classList.toggle(
        'is-active',
        parseInt(pill.getAttribute('data-turns'), 10) === state.turns
      );
    });
    updatePlaceholders();
  }

  function bindEvents() {
    $('signout').addEventListener('click', function () {
      forceSignOut('로그아웃했어요.');
    });

    var tabs = document.querySelectorAll('.tab');
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.addEventListener('click', function () {
        switchTab(tab.getAttribute('data-tab'));
      });
    });

    bindTargets($('office-targets'));
    bindTargets($('room-targets'));

    $('office-send').addEventListener('click', sendOffice);
    $('office-input').addEventListener('keydown', function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        sendOffice();
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll('.mode'), function (button) {
      button.addEventListener('click', function () {
        setMode(button.getAttribute('data-mode'));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('.pill'), function (pill) {
      pill.addEventListener('click', function () {
        setTurns(parseInt(pill.getAttribute('data-turns'), 10));
      });
    });

    $('room-send').addEventListener('click', sendRoom);
    $('room-input').addEventListener('keydown', function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        sendRoom();
      }
    });
    $('room-input').addEventListener('input', function () {
      var input = $('room-input');
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 140) + 'px';
    });

    $('tidy').addEventListener('click', function () {
      state.tidy = !state.tidy;
      $('tidy').textContent = state.tidy ? '되돌리기' : '정리';
      renderChat();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopTimers();
        return;
      }
      if (!state.session || state.preview) return;
      if (state.tab === 'office') startOffice();
      else startRoom();
    });
  }

  // -------------------------------------------------------------- preview
  function previewData() {
    var now = Date.now();
    function iso(offsetSec) {
      return new Date(now + offsetSec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
    return [
      {
        id: 'p1',
        source: 'web',
        status: 'done',
        message: '이번 주 쇼츠 소재 세 개만 추려 줘.',
        reply: '바로 쓸 수 있는 세 개로 추렸어요. ① 수납장 문짝 정리 ② 전자레인지 김 제거 ③ 신발 냄새.',
        created_at: iso(-3600),
        replied_at: iso(-3550),
        acked: true,
        meeting_id: null,
        topic: '',
        turn_index: 1,
        max_turns: 1,
        turns_left: 0
      },
      {
        id: 'p2',
        source: 'agent-room',
        status: 'done',
        message: '[자동 회의 1/4] 주제: 다음 영상 기획\n\n쇼츠 4편으로 나눌지, 1편으로 몰지 정하자.',
        reply: '4편으로 나누면 조회수 분산이 되니, 한 편에 훅을 세 번 넣는 구성이 좋아 보여요.',
        created_at: iso(-600),
        replied_at: iso(-560),
        acked: true,
        meeting_id: 'm-demo',
        topic: '다음 영상 기획',
        turn_index: 1,
        max_turns: 4,
        turns_left: 3
      },
      {
        id: 'p3',
        source: 'pickle',
        status: 'done',
        message:
          '[자동 회의 2/4] 주제: 다음 영상 기획\n\n직전 발언(메타 뮤즈):\n"4편으로 나누면 조회수 분산이 되니, 한 편에 훅을 세 번 넣는 구성이 좋아 보여요."',
        reply: '한 편에 훅 세 번이면 이탈 지점이 생겨요. 25초 안에 훅 두 번, 마지막에 반전 하나로 정리하죠.',
        created_at: iso(-420),
        replied_at: iso(-380),
        acked: true,
        meeting_id: 'm-demo',
        topic: '다음 영상 기획',
        turn_index: 2,
        max_turns: 4,
        turns_left: 2
      },
      {
        id: 'p4',
        source: 'agent-room',
        status: 'pending',
        message:
          '[자동 회의 3/4] 주제: 다음 영상 기획\n\n직전 발언(피클AI):\n"한 편에 훅 세 번이면 이탈 지점이 생겨요."',
        reply: null,
        created_at: iso(-60),
        replied_at: null,
        acked: false,
        meeting_id: 'm-demo',
        topic: '다음 영상 기획',
        turn_index: 3,
        max_turns: 4,
        turns_left: 1
      }
    ];
  }

  function startPreview() {
    state.preview = true;
    state.session = { email: 'preview@example.com', name: '미리보기' };
    state.feed = previewData();
    state.officeItems = previewData().filter(function (item) {
      return item.status === 'done';
    });
    $('preview-banner').hidden = false;
    $('me-email').textContent = '미리보기 모드';
    $('login-screen').hidden = true;
    $('app-screen').hidden = false;
    renderOffice();
    renderChat();
    renderRoomStatus();
    switchTab(state.tab, true);
  }

  // ------------------------------------------------------------------ init
  function init() {
    state.preview = /(\?|&)preview=1(&|$)/.test(location.search);
    state.turns = loadTurns();
    try {
      var savedTab = sessionStorage.getItem(KEYS.tab);
      if (savedTab === 'room' || savedTab === 'office') state.tab = savedTab;
    } catch (err) {
      state.tab = 'office';
    }

    setTurns(state.turns);
    setMode('single');
    bindEvents();
    updatePlaceholders();

    if (state.preview) {
      startPreview();
      return;
    }

    state.session = loadSession();
    if (state.session) {
      showApp();
    } else {
      showLogin('');  // showLogin 이 구글 버튼 초기화까지 맡는다
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
