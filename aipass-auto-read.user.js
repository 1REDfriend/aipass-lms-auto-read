// ==UserScript==
// @name         AIPASS LMS Auto-Read
// @namespace    https://de.aipass.net/
// @version      1.4.0
// @description  Auto-advance AIPASS LMS lessons: play videos at the fastest accepted rate, scroll PDFs and images to the end, mark as read, then go to the next step. On a quiz it fills in an answer key you supply, then stops without submitting.
// @author       tongt
// @match        https://de.aipass.net/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_setClipboard
// @grant        GM_notification
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* global GM_setValue, GM_getValue, GM_deleteValue, GM_setClipboard, GM_notification */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------

  var CONFIG = {
    POLL_MS: 500,
    SETTLE_MS: 1200,

    CLICK_JITTER_MIN: 300,
    CLICK_JITTER_MAX: 1200,

    SPEED_LADDER: [16, 8, 4, 3, 2.5, 2, 1.5, 1],
    SPEED_PROBE_MS: 700,
    SPEED_RETRY_MS: 900,
    SPEED_FIGHT_LIMIT: 3,
    SPEED_FIGHT_DEBOUNCE_MS: 1500,

    VIDEO_END_EPS: 0.4,
    VIDEO_STALL_MS: 30000,
    VIDEO_MIN_WAIT_MS: 300000,

    SCROLL_FRACTION: 0.8,
    SCROLL_TICK_MS: 300,
    SCROLL_MAX_TICKS: 400,
    SCROLL_EPS: 4,

    ANSWER_CLICK_JITTER_MIN: 120,
    ANSWER_CLICK_JITTER_MAX: 350,
    ANSWER_VERIFY_MS: 1500,
    ANSWER_RETRIES: 1,
    ANSWER_FORCE_WINDOW_MS: 10000,
    QUIZ_SETTLE_POLLS: 2,

    MARK_READ_TIMEOUT_MS: 45000,
    NEXT_ENABLE_TIMEOUT_MS: 90000,
    STEP_CHANGE_TIMEOUT_MS: 30000,
    READY_TIMEOUT_MS: 20000,

    WATCHDOG_MS: 120000,
    MAX_STEPS: 150,
    RESUME_WINDOW_MS: 60000,

    CHAT_DEBOUNCE_MS: 800,
    CHAT_MAX_ATTEMPTS: 3,
    CHAT_RETRY_COOLDOWN_MS: 30000,
    CHAT_SWEEP_MS: 3000,

    LOG_CAP: 2000,
    LOG_VIEW_LINES: 60,
    LOG_FLUSH_MS: 1000
  };

  var SEL = {
    next: 'button[data-gtm="lesson_content_next-lesson_btn"]',
    prev: 'button[data-gtm="lesson_content_prev-lesson_btn"]',
    quizSlot: '#quiz-submit-slot',
    quizSubmit: '#quiz-submit-slot button[data-gtm="exam_content_submit-answer_btn"]',
    radioGroup: '[role="radiogroup"]',
    radioBtn: 'button[role="radio"]',
    chatClose: 'button[aria-label="Close AI chat"]',
    chatIframe: 'iframe[data-lesson-chat-iframe="true"]',
    contentEnd: 'div[data-lesson-chat-content-end="true"]',
    pdfLayer: 'div.textLayer',
    bigPlay: '.vjs-big-play-button, button.vjs-big-play-button'
  };

  // The site's own label is misspelled ("read" written with a doubled leading vowel).
  // Match a normalized prefix so either spelling keeps working.
  var MARK_READ_TOKEN = 'ทำเครื่องหมายว่าอ่าน';
  var DOUBLE_SARA_E = /เเ/g;
  var SARA_AE = 'แ';

  var NS = 'aipass_auto_read_';

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function Aborted(message) {
    this.name = 'Aborted';
    this.message = message || 'aborted';
  }
  Aborted.prototype = Object.create(Error.prototype);

  function StepError(message, detail) {
    this.name = 'StepError';
    this.message = message;
    this.detail = detail || null;
  }
  StepError.prototype = Object.create(Error.prototype);

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, ms)); });
  }

  function rand(min, max) {
    return Math.floor(min + Math.random() * (max - min));
  }

  function normalizeThai(text) {
    return String(text || '').replace(/\s+/g, '').replace(DOUBLE_SARA_E, SARA_AE);
  }

  // A userscript sandbox hands out a proxied `window` that UIEvent refuses as a `view`
  // ("Failed to convert value to 'Window'"), which killed every synthesised click. Probe
  // once for a view this realm actually accepts, and fall back to omitting it - `view` is
  // optional and React's synthetic events do not read it.
  var EVENT_VIEW = (function () {
    var candidates = [];
    try { candidates.push(document.defaultView); } catch (e) { /* ignore */ }
    try { if (typeof unsafeWindow !== 'undefined') candidates.push(unsafeWindow); } catch (e) { /* ignore */ }
    try { candidates.push(window); } catch (e) { /* ignore */ }
    for (var i = 0; i < candidates.length; i++) {
      if (!candidates[i]) continue;
      try {
        new MouseEvent('mousemove', { view: candidates[i] });
        return candidates[i];
      } catch (e) { /* this realm rejects it - try the next candidate */ }
    }
    return undefined;
  })();

  function pageWindow() {
    try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow; } catch (e) { /* ignore */ }
    return window;
  }

  function isVisible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function isEnabled(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    var dd = el.getAttribute('data-disabled');
    if (dd !== null && dd !== 'false') return false;
    return true;
  }

  function findScrollParent(el) {
    var node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      var oy = '';
      try { oy = getComputedStyle(node).overflowY; } catch (e) { oy = ''; }
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
          node.scrollHeight > node.clientHeight + CONFIG.SCROLL_EPS) {
        return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  // The script is matched against the whole site on purpose. Violentmonkey only tests
  // @match once, at page load, and this LMS is a single-page app - a narrow @match would
  // silently skip injection whenever the lesson was reached by in-page navigation. So we
  // load everywhere on the origin and decide for ourselves, on every route change, whether
  // this is a lesson page.
  var LESSON_PATH = /^\/lms\/lesson\//;

  function isLessonPage() {
    return LESSON_PATH.test(location.pathname);
  }

  function lessonId() {
    var m = location.pathname.match(/\/lms\/lesson\/([^/?#]+)/);
    return m ? m[1] : location.pathname;
  }

  function describeEl(el) {
    if (!el) return null;
    return {
      tag: el.tagName ? el.tagName.toLowerCase() : '?',
      cls: String(el.className || '').slice(0, 60),
      h: el.scrollHeight,
      view: el.clientHeight
    };
  }

  // ---------------------------------------------------------------------------
  // Persistent storage (GM with a localStorage fallback)
  // ---------------------------------------------------------------------------

  var hasGM = (typeof GM_setValue === 'function' && typeof GM_getValue === 'function');

  function storeGet(key, fallback) {
    try {
      var raw = hasGM ? GM_getValue(NS + key, null) : localStorage.getItem(NS + key);
      if (raw === null || raw === undefined) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function storeSet(key, value) {
    try {
      var raw = JSON.stringify(value);
      if (hasGM) GM_setValue(NS + key, raw);
      else localStorage.setItem(NS + key, raw);
    } catch (e) { /* storage full or blocked - logging is best effort */ }
  }

  function storeDel(key) {
    try {
      if (hasGM && typeof GM_deleteValue === 'function') GM_deleteValue(NS + key);
      else localStorage.removeItem(NS + key);
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Alerts
  // ---------------------------------------------------------------------------

  function beep(times) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var count = times || 3;
      var t = ctx.currentTime + 0.05;
      for (var i = 0; i < count; i++) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.25);
        t += 0.35;
      }
      setTimeout(function () { try { ctx.close(); } catch (e) { /* ignore */ } }, count * 400 + 600);
    } catch (e) { /* audio blocked - the banner still shows */ }
  }

  function notify(title, text) {
    try {
      if (typeof GM_notification === 'function') {
        GM_notification({
          title: title,
          text: text,
          timeout: 0,
          onclick: function () { try { window.focus(); } catch (e) { /* ignore */ } }
        });
        return;
      }
    } catch (e) { /* fall through */ }
    try {
      if (window.Notification && Notification.permission === 'granted') {
        new Notification(title, { body: text });
      }
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------------
  // Control panel (Shadow DOM, bottom-left, lifted 50px above the site nav bar)
  // ---------------------------------------------------------------------------

  var PANEL_CSS = [
    ':host { all: initial; }',
    '.wrap {',
    '  position: fixed; left: 16px; bottom: 50px; z-index: 2147483647;',
    '  width: 330px; max-width: calc(100vw - 32px);',
    '  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;',
    '  color: #e8ecf1; background: #131a24; border: 1px solid #2b3947;',
    '  border-radius: 10px; box-shadow: 0 12px 32px rgba(0,0,0,.45);',
    '  overflow: hidden;',
    '}',
    '.hd { display: flex; align-items: center; gap: 8px; padding: 8px 10px;',
    '      background: #1b2532; border-bottom: 1px solid #2b3947; }',
    '.hd b { font-size: 12px; font-weight: 700; letter-spacing: .02em; flex: 1; }',
    '.body { padding: 10px; display: grid; gap: 8px; }',
    '.wrap.collapsed .body { display: none; }',
    '.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }',
    '.badge { padding: 2px 8px; border-radius: 999px; font-weight: 700; font-size: 11px;',
    '         background: #2b3947; color: #cbd5e1; }',
    '.badge.running { background: #14532d; color: #86efac; }',
    '.badge.waiting { background: #422006; color: #fdba74; }',
    '.badge.paused, .badge.needs-you { background: #4c0519; color: #fda4af; }',
    '.badge.stopped { background: #334155; color: #cbd5e1; }',
    '.badge.done { background: #0c4a6e; color: #7dd3fc; }',
    '.muted { color: #94a3b8; }',
    'button.btn { font: inherit; padding: 4px 10px; border-radius: 6px; cursor: pointer;',
    '             border: 1px solid #3a4a5c; background: #22303f; color: #e8ecf1; }',
    'button.btn:hover { background: #2c3d4f; }',
    'button.btn.primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }',
    'button.btn.danger { background: #7f1d1d; border-color: #7f1d1d; color: #fff; }',
    'select { background: #22303f; color: #e8ecf1; border: 1px solid #3a4a5c;',
    '         border-radius: 6px; padding: 3px 6px; font: inherit; }',
    'label.chk { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }',
    '.banner { display: none; padding: 8px; border-radius: 6px; font-weight: 600;',
    '          background: #4c0519; color: #fecdd3; border: 1px solid #881337; }',
    '.banner.show { display: block; }',
    '.banner.info { background: #0c4a6e; color: #bae6fd; border-color: #075985; }',
    '.log { height: 150px; overflow: auto; background: #0c121a; border: 1px solid #24313f;',
    '       border-radius: 6px; padding: 6px; white-space: pre-wrap; word-break: break-word;',
    '       font-size: 11px; line-height: 1.35; }',
    '.log div { color: #cbd5e1; }',
    '.log div.warn { color: #fdba74; }',
    '.log div.error { color: #fda4af; }',
    '.log div .t { color: #64748b; }',
    '.sec { border-top: 1px solid #24313f; padding-top: 8px; }',
    '.sec .hdr { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }',
    '.sec .hdr span { flex: 1; font-weight: 700; color: #cbd5e1; }',
    '.sec .row { margin-top: 6px; }',
    'textarea { width: 100%; box-sizing: border-box; resize: vertical; height: 46px;',
    '           background: #0c121a; color: #e8ecf1; border: 1px solid #3a4a5c;',
    '           border-radius: 6px; padding: 5px 6px; font: inherit; font-size: 11px; }',
    '.ansmsg { margin-top: 4px; font-size: 11px; color: #94a3b8; word-break: break-word; }',
    '.ansmsg.ok { color: #86efac; }',
    '.ansmsg.bad { color: #fda4af; }'
  ].join('\n');

  var PANEL_HTML = [
    '<div class="hd"><b>AIPASS Auto-Read</b>',
    '  <button class="btn" data-act="collapse">&minus;</button>',
    '</div>',
    '<div class="body">',
    '  <div class="row">',
    '    <span class="badge" data-el="state">idle</span>',
    '    <span class="muted" data-el="kind">type: -</span>',
    '    <span class="muted" data-el="step">step 0</span>',
    '  </div>',
    '  <div class="muted" data-el="note">Press Start to begin.</div>',
    '  <div class="row">',
    '    <button class="btn primary" data-act="start">Start</button>',
    '    <button class="btn danger" data-act="stop">Stop</button>',
    '    <button class="btn" data-act="skip">Skip step</button>',
    '  </div>',
    '  <div class="row">',
    '    <span class="muted">Max speed</span>',
    '    <select data-el="speed">',
    '      <option value="auto">auto (fastest)</option>',
    '      <option value="16">16x</option>',
    '      <option value="8">8x</option>',
    '      <option value="4">4x</option>',
    '      <option value="2">2x</option>',
    '      <option value="1">1x</option>',
    '    </select>',
    '    <label class="chk"><input type="checkbox" data-el="mute"> mute video</label>',
    '  </div>',
    '  <div class="sec">',
    '    <div class="hdr"><span>Answer key</span>',
    '      <button class="btn" data-act="capture">Capture</button>',
    '    </div>',
    '    <textarea data-el="answers" rows="3" spellcheck="false"',
    '      placeholder="3,3,2,4,3, ... one option number per question"></textarea>',
    '    <div class="ansmsg" data-el="ansmsg"></div>',
    '    <div class="row">',
    '      <button class="btn primary" data-act="fill">Fill answers</button>',
    '      <button class="btn" data-act="clearkey">Clear key</button>',
    '    </div>',
    '  </div>',
    '  <div class="banner" data-el="tabwarn"></div>',
    '  <div class="banner" data-el="banner"></div>',
    '  <div class="log" data-el="log"></div>',
    '  <div class="row">',
    '    <button class="btn" data-act="copy">Copy log</button>',
    '    <button class="btn" data-act="download">Download</button>',
    '    <button class="btn" data-act="clear">Clear</button>',
    '  </div>',
    '</div>'
  ].join('\n');

  var Panel = {
    host: null,
    root: null,
    el: {},
    lastQuestionCount: -1,
    answersLesson: null,
    answerSaveTimer: null,
    prefs: { speedCap: 'auto', mute: true, collapsed: false },

    mount: function () {
      if (this.host && this.host.isConnected) return;
      this.prefs = Object.assign(this.prefs, storeGet('prefs', {}));

      this.host = document.createElement('div');
      this.host.id = 'aipass-auto-read-panel';
      this.root = this.host.attachShadow({ mode: 'open' });

      var style = document.createElement('style');
      style.textContent = PANEL_CSS;

      var wrap = document.createElement('div');
      wrap.className = 'wrap' + (this.prefs.collapsed ? ' collapsed' : '');
      wrap.innerHTML = PANEL_HTML;

      this.root.appendChild(style);
      this.root.appendChild(wrap);
      (document.body || document.documentElement).appendChild(this.host);

      var self = this;
      this.el.wrap = wrap;
      ['state', 'kind', 'step', 'note', 'speed', 'mute', 'answers', 'ansmsg',
        'banner', 'tabwarn', 'log'].forEach(function (name) {
        self.el[name] = wrap.querySelector('[data-el="' + name + '"]');
      });

      this.el.speed.value = String(this.prefs.speedCap);
      this.el.mute.checked = !!this.prefs.mute;

      this.el.speed.addEventListener('change', function () {
        self.prefs.speedCap = self.el.speed.value;
        self.savePrefs();
      });
      this.el.mute.addEventListener('change', function () {
        self.prefs.mute = self.el.mute.checked;
        self.savePrefs();
      });

      // Debounced so a key is stored only once typing stops, and never stored
      // half-typed. A parse error leaves whatever was already saved alone.
      this.el.answers.addEventListener('input', function () {
        if (self.answerSaveTimer) clearTimeout(self.answerSaveTimer);
        self.answerSaveTimer = setTimeout(function () {
          self.answerSaveTimer = null;
          var parsed = parseAnswerKey(self.answerText());
          if (!parsed.error && !parsed.list.length) AnswerKey.remove();
          else if (!parsed.error) AnswerKey.save(parsed.list, null);
          self.refreshAnswers();
        }, 400);
      });

      wrap.addEventListener('click', function (ev) {
        var target = ev.target;
        var btn = target && target.closest ? target.closest('[data-act]') : null;
        if (!btn) return;
        self.onAction(btn.getAttribute('data-act'));
      });

      this.renderLog(Logger.buffer.slice(-CONFIG.LOG_VIEW_LINES));

      // A remount (route change, or the app wiping our host) must not show a stale badge.
      this.setState(Runner.state);
      this.setKind(Runner.kind);
      this.setStep(Runner.step);
      this.setTabWarning(document.hidden);
      this.loadAnswers();
    },

    unmount: function () {
      if (this.host && this.host.parentNode) {
        try { this.host.parentNode.removeChild(this.host); } catch (e) { /* ignore */ }
      }
      this.host = null;
      this.root = null;
      this.el = {};
    },

    savePrefs: function () { storeSet('prefs', this.prefs); },

    onAction: function (act) {
      if (act === 'collapse') {
        this.prefs.collapsed = !this.prefs.collapsed;
        this.el.wrap.classList.toggle('collapsed', this.prefs.collapsed);
        this.savePrefs();
      } else if (act === 'start') {
        Runner.start();
      } else if (act === 'stop') {
        Runner.stop('user');
      } else if (act === 'skip') {
        Runner.skip();
      } else if (act === 'copy') {
        Logger.copy();
      } else if (act === 'download') {
        Logger.download();
      } else if (act === 'clear') {
        Logger.clear();
      } else if (act === 'fill') {
        panelFill();
      } else if (act === 'capture') {
        panelCapture();
      } else if (act === 'clearkey') {
        AnswerKey.remove();
        this.setAnswerText('');
        this.refreshAnswers();
        Logger.info('answers_cleared');
      }
    },

    speedCap: function () {
      var v = this.prefs.speedCap;
      if (v === 'auto') return Infinity;
      var n = Number(v);
      return isFinite(n) && n > 0 ? n : Infinity;
    },

    muteVideo: function () { return !!this.prefs.mute; },

    setState: function (state) {
      if (this.el.state) {
        this.el.state.textContent = state;
        this.el.state.className = 'badge ' + state;
      }
    },

    setKind: function (kind) {
      if (this.el.kind) this.el.kind.textContent = 'type: ' + kind;
    },

    setStep: function (step) {
      if (this.el.step) this.el.step.textContent = 'step ' + step;
    },

    setNote: function (text) {
      if (this.el.note) this.el.note.textContent = text;
    },

    showBanner: function (text, tone) {
      if (!this.el.banner) return;
      this.el.banner.textContent = text;
      this.el.banner.className = 'banner show' + (tone === 'info' ? ' info' : '');
    },

    hideBanner: function () {
      if (this.el.banner) this.el.banner.className = 'banner';
    },

    setTabWarning: function (hidden) {
      if (!this.el.tabwarn) return;
      if (hidden) {
        this.el.tabwarn.textContent =
          'Tab is in the background. The browser throttles timers to ~1/min and the ' +
          'player stops advancing - keep this tab visible while it runs.';
        this.el.tabwarn.className = 'banner show';
      } else {
        this.el.tabwarn.className = 'banner';
      }
    },

    answerText: function () { return this.el.answers ? this.el.answers.value : ''; },

    setAnswerText: function (text) {
      if (this.el.answers) this.el.answers.value = text;
    },

    setAnswerStatus: function (text, tone) {
      if (!this.el.ansmsg) return;
      this.el.ansmsg.textContent = text;
      this.el.ansmsg.className = 'ansmsg' + (tone ? ' ' + tone : '');
    },

    loadAnswers: function () {
      this.answersLesson = lessonId();
      var entry = AnswerKey.forLesson();
      this.setAnswerText(entry ? formatAnswerKey(entry.key) : '');
      this.refreshAnswers();
    },

    // Re-validates the textarea against whatever questions are on the page right now,
    // so the status line always shows the verdict the Fill button would reach.
    refreshAnswers: function () {
      if (!this.el.ansmsg) return;
      var qs = quizQuestions();
      this.lastQuestionCount = qs.length;
      var parsed = parseAnswerKey(this.answerText());
      if (parsed.error) { this.setAnswerStatus(parsed.error, 'bad'); return; }
      if (!parsed.list.length) {
        this.setAnswerStatus(qs.length
          ? 'No key yet. This page has ' + qs.length + ' questions - paste one, or press Capture.'
          : 'No key yet. Open a quiz page to use this.', null);
        return;
      }
      if (!qs.length) {
        this.setAnswerStatus(parsed.list.length + ' answers saved. No quiz on this page.', null);
        return;
      }
      var check = validateAnswerKey(parsed.list, qs);
      if (!check.ok) { this.setAnswerStatus(check.error, 'bad'); return; }
      this.setAnswerStatus(parsed.list.length + ' answers, page has ' + qs.length +
        ' questions. Ready.', 'ok');
    },

    maybeRefreshAnswers: function () {
      if (!this.el.ansmsg) return;
      if (lessonId() !== this.answersLesson) { this.loadAnswers(); return; }
      if (document.querySelectorAll(SEL.radioGroup).length === this.lastQuestionCount) return;
      this.refreshAnswers();
    },

    renderLog: function (entries) {
      if (!this.el.log) return;
      this.el.log.textContent = '';
      for (var i = 0; i < entries.length; i++) this.appendLog(entries[i]);
    },

    appendLog: function (entry) {
      if (!this.el.log) return;
      var line = document.createElement('div');
      if (entry.level !== 'info') line.className = entry.level;
      var stamp = document.createElement('span');
      stamp.className = 't';
      stamp.textContent = entry.t.slice(11, 19) + ' ';
      line.appendChild(stamp);
      var detail = (entry.detail === null || entry.detail === undefined)
        ? ''
        : ' ' + (typeof entry.detail === 'string' ? entry.detail : JSON.stringify(entry.detail));
      line.appendChild(document.createTextNode(entry.action + detail));
      this.el.log.appendChild(line);
      while (this.el.log.childElementCount > CONFIG.LOG_VIEW_LINES) {
        this.el.log.removeChild(this.el.log.firstElementChild);
      }
      this.el.log.scrollTop = this.el.log.scrollHeight;
    }
  };

  // ---------------------------------------------------------------------------
  // Logger - persistent ring buffer + panel mirror + console mirror
  // ---------------------------------------------------------------------------

  var Logger = {
    buffer: storeGet('log', []),
    flushTimer: null,

    push: function (level, action, detail) {
      var entry = {
        t: new Date().toISOString(),
        lesson: lessonId(),
        step: Runner.step,
        kind: Runner.kind,
        level: level,
        action: action,
        detail: (detail === undefined) ? null : detail
      };
      this.buffer.push(entry);
      if (this.buffer.length > CONFIG.LOG_CAP) {
        this.buffer.splice(0, this.buffer.length - CONFIG.LOG_CAP);
      }
      try {
        var sink = (level === 'error') ? console.error : (level === 'warn' ? console.warn : console.debug);
        sink.call(console, '[AIPASS]', action, entry.detail === null ? '' : entry.detail);
      } catch (e) { /* ignore */ }
      Panel.appendLog(entry);
      Runner.heartbeat();
      this.flushSoon();
      return entry;
    },

    info: function (action, detail) { return this.push('info', action, detail); },
    warn: function (action, detail) { return this.push('warn', action, detail); },
    error: function (action, detail) { return this.push('error', action, detail); },

    flushSoon: function () {
      var self = this;
      if (this.flushTimer) return;
      this.flushTimer = setTimeout(function () {
        self.flushTimer = null;
        storeSet('log', self.buffer);
      }, CONFIG.LOG_FLUSH_MS);
    },

    flushNow: function () {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      storeSet('log', this.buffer);
    },

    asJson: function () {
      return JSON.stringify({
        exportedAt: new Date().toISOString(),
        userAgent: navigator.userAgent,
        entries: this.buffer
      }, null, 2);
    },

    copy: function () {
      var text = this.asJson();
      try {
        if (typeof GM_setClipboard === 'function') {
          GM_setClipboard(text, 'text');
          Panel.setNote('Log copied to clipboard (' + this.buffer.length + ' entries).');
          return;
        }
      } catch (e) { /* fall through */ }
      try {
        navigator.clipboard.writeText(text);
        Panel.setNote('Log copied to clipboard (' + this.buffer.length + ' entries).');
      } catch (e2) {
        Panel.setNote('Copy failed - use Download instead.');
      }
    },

    download: function () {
      try {
        this.flushNow();
        var blob = new Blob([this.asJson()], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'aipass-auto-read-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
        Panel.setNote('Log downloaded (' + this.buffer.length + ' entries).');
      } catch (e) {
        Panel.setNote('Download failed: ' + e.message);
      }
    },

    clear: function () {
      if (!window.confirm('Clear the stored AIPASS Auto-Read log?')) return;
      this.buffer = [];
      this.flushNow();
      Panel.renderLog([]);
      Panel.setNote('Log cleared.');
    }
  };

  // ---------------------------------------------------------------------------
  // DOM interaction helpers
  // ---------------------------------------------------------------------------

  function nap(ms) {
    var end = Date.now() + ms;
    return (function step() {
      Runner.checkAbort();
      var left = end - Date.now();
      if (left <= 0) return Promise.resolve();
      return sleep(Math.min(250, left)).then(step);
    })();
  }

  function waitFor(fn, timeoutMs, intervalMs) {
    var end = Date.now() + timeoutMs;
    var wait = intervalMs || CONFIG.POLL_MS;
    return (function step() {
      Runner.checkAbort();
      var value;
      try { value = fn(); } catch (e) { value = null; }
      if (value) return Promise.resolve(value);
      if (Date.now() >= end) return Promise.resolve(null);
      return sleep(Math.min(wait, Math.max(0, end - Date.now()))).then(step);
    })();
  }

  function realClick(el, label, opts) {
    if (!el) return Promise.resolve(false);
    var o = opts || {};
    var jMin = (o.jitterMin === undefined) ? CONFIG.CLICK_JITTER_MIN : o.jitterMin;
    var jMax = (o.jitterMax === undefined) ? CONFIG.CLICK_JITTER_MAX : o.jitterMax;
    try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
    return nap(rand(jMin, jMax)).then(function () {
      var rect = el.getBoundingClientRect();
      var base = {
        bubbles: true,
        cancelable: true,
        view: EVENT_VIEW,
        button: 0,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      };
      var pointer = Object.assign({ pointerId: 1, isPrimary: true, pointerType: 'mouse' }, base);
      try { el.dispatchEvent(new PointerEvent('pointerdown', pointer)); } catch (e) { /* ignore */ }
      el.dispatchEvent(new MouseEvent('mousedown', base));
      try { el.dispatchEvent(new PointerEvent('pointerup', pointer)); } catch (e) { /* ignore */ }
      el.dispatchEvent(new MouseEvent('mouseup', base));
      el.dispatchEvent(new MouseEvent('click', base));
      Logger.info('clicked', label);
      return true;
    });
  }

  function navBar() {
    var next = document.querySelector(SEL.next);
    return next ? next.parentElement : null;
  }

  function findMarkReadButton() {
    var scopes = [];
    var bar = navBar();
    if (bar) scopes.push(bar);
    scopes.push(document);
    for (var s = 0; s < scopes.length; s++) {
      var buttons = scopes[s].querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        if (normalizeThai(buttons[i].textContent).indexOf(MARK_READ_TOKEN) !== -1) {
          return buttons[i];
        }
      }
    }
    return null;
  }

  function findVideo() {
    var list = document.querySelectorAll('video');
    for (var i = 0; i < list.length; i++) {
      if (list[i].currentSrc || list[i].src || list[i].querySelector('source')) return list[i];
    }
    return list[0] || null;
  }

  // ---------------------------------------------------------------------------
  // Content detection
  // ---------------------------------------------------------------------------

  function classify() {
    if (document.querySelector(SEL.quizSlot) || document.querySelector(SEL.radioGroup)) return 'quiz';
    if (findVideo()) return 'video';
    if (document.querySelector(SEL.pdfLayer)) return 'pdf';
    if (findMarkReadButton() || document.querySelector(SEL.next)) return 'scroll';
    return 'unknown';
  }

  function fingerprint() {
    var video = findVideo();
    var heading = document.querySelector('h1, h2');
    return {
      path: location.pathname + location.search,
      heading: heading ? String(heading.textContent || '').trim().slice(0, 80) : '',
      video: video ? (video.currentSrc || video.src || '') : '',
      pdfPages: document.querySelectorAll(SEL.pdfLayer).length,
      quiz: !!document.querySelector(SEL.quizSlot)
    };
  }

  function sameFingerprint(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  // ---------------------------------------------------------------------------
  // AI chat guard - the panel opens on its own, close it once when it does
  // ---------------------------------------------------------------------------

  var ChatGuard = {
    attempts: 0,
    lastAt: 0,
    timer: null,
    busy: false,
    warned: false,

    start: function () {
      var self = this;
      var observer = new MutationObserver(function () { self.schedule(); });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-hidden', 'style']
      });
      setInterval(function () { self.schedule(); }, CONFIG.CHAT_SWEEP_MS);
      this.schedule();
    },

    schedule: function () {
      var self = this;
      clearTimeout(this.timer);
      this.timer = setTimeout(function () {
        self.tick().catch(function () { /* stopping mid-close is fine */ });
      }, CONFIG.CHAT_DEBOUNCE_MS);
    },

    isOpen: function () {
      var frame = document.querySelector(SEL.chatIframe);
      if (!frame) return false;
      var node = frame;
      while (node && node !== document.body) {
        if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return false;
        node = node.parentElement;
      }
      var r = frame.getBoundingClientRect();
      return r.width > 10 && r.height > 10;
    },

    toggleButton: function () {
      var buttons = document.querySelectorAll(SEL.chatClose);
      var fallback = null;
      for (var i = 0; i < buttons.length; i++) {
        if (!isVisible(buttons[i])) continue;
        if (buttons[i].querySelector('img')) return buttons[i];
        if (!fallback) fallback = buttons[i];
      }
      return fallback;
    },

    tick: function () {
      var self = this;
      if (this.busy) return Promise.resolve();
      if (!isLessonPage()) return Promise.resolve();
      if (!this.isOpen()) {
        this.attempts = 0;
        this.warned = false;
        return Promise.resolve();
      }
      if (Date.now() - this.lastAt < CONFIG.CHAT_DEBOUNCE_MS) return Promise.resolve();
      if (this.attempts >= CONFIG.CHAT_MAX_ATTEMPTS) {
        // Back off rather than give up for good - the earlier failures may have been
        // transient (they were, once, for every click in the script).
        if (Date.now() - this.lastAt > CONFIG.CHAT_RETRY_COOLDOWN_MS) {
          this.attempts = 0;
          this.warned = false;
        } else {
          if (!this.warned) {
            this.warned = true;
            Logger.warn('chat_close_backing_off', {
              attempts: this.attempts,
              retryInMs: CONFIG.CHAT_RETRY_COOLDOWN_MS
            });
          }
          return Promise.resolve();
        }
      }
      var btn = this.toggleButton();
      if (!btn) {
        if (!this.warned) {
          this.warned = true;
          Logger.warn('chat_close_button_not_found');
        }
        return Promise.resolve();
      }
      this.busy = true;
      this.attempts += 1;
      this.lastAt = Date.now();
      return realClick(btn, 'chat_close')
        .then(function () { return sleep(400); })
        .then(function () {
          if (!self.isOpen()) {
            Logger.info('chat_closed', { attempts: self.attempts });
            self.attempts = 0;
            self.warned = false;
          }
        })
        .catch(function () { /* ignore */ })
        .then(function () { self.busy = false; });
    }
  };

  // ---------------------------------------------------------------------------
  // Handler: video
  // ---------------------------------------------------------------------------

  var rateGuardOff = null;

  function detachRateGuard() {
    if (rateGuardOff) {
      try { rateGuardOff(); } catch (e) { /* ignore */ }
      rateGuardOff = null;
    }
  }

  // video.js keeps its own idea of the playback rate and writes it back onto the element.
  // Going through the player object makes a rate change stick where a raw element
  // assignment gets reverted.
  function videojsPlayer(video) {
    try {
      if (video.player && typeof video.player.playbackRate === 'function') return video.player;
    } catch (e) { /* ignore */ }
    try {
      var vjs = pageWindow().videojs;
      if (vjs) {
        if (typeof vjs.getAllPlayers === 'function') {
          var all = vjs.getAllPlayers() || [];
          for (var i = 0; i < all.length; i++) {
            if (all[i] && typeof all[i].playbackRate === 'function') return all[i];
          }
        }
        if (typeof vjs.getPlayer === 'function' && video.id) {
          var p = vjs.getPlayer(String(video.id).replace(/_html5_api$/, ''));
          if (p && typeof p.playbackRate === 'function') return p;
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function applyRate(video, player, value) {
    var viaPlayer = false;
    if (player) {
      try { player.playbackRate(value); viaPlayer = true; } catch (e) { /* ignore */ }
    }
    try { video.playbackRate = value; } catch (e) { return viaPlayer; }
    return true;
  }

  // The player's playback-rate menu is the authority on what this site actually allows.
  // Its items look like: <li class="vjs-menu-item" role="menuitemradio">
  //                        <span class="vjs-menu-item-text">2x</span></li>
  // Other video.js menus (captions, quality) do not label themselves "Nx", so parsing the
  // label is enough to tell a rate menu apart.
  function parseRateLabel(text) {
    var m = /^([0-9]+(?:\.[0-9]+)?)\s*x$/i.exec(String(text || '').trim());
    return m ? parseFloat(m[1]) : null;
  }

  function findRateMenuItems() {
    var nodes = document.querySelectorAll('.vjs-menu-item[role="menuitemradio"], li.vjs-menu-item');
    var items = [];
    for (var i = 0; i < nodes.length; i++) {
      var label = nodes[i].querySelector('.vjs-menu-item-text');
      var rate = parseRateLabel(label ? label.textContent : nodes[i].textContent);
      if (rate) items.push({ el: nodes[i], rate: rate });
    }
    return items;
  }

  // video.js keeps menu items in the DOM but hidden until the menu is opened. Force it
  // visible for the duration of the click so the item is hit-testable, then put the class
  // back the way we found it.
  function clickRateMenuItem(item, target) {
    var menu = item.el.closest ? item.el.closest('.vjs-menu') : null;
    var forced = false;
    if (menu && menu.classList && !menu.classList.contains('vjs-lock-showing')) {
      menu.classList.add('vjs-lock-showing');
      forced = true;
    }
    function restore() {
      if (forced && menu && menu.classList) menu.classList.remove('vjs-lock-showing');
    }
    return realClick(item.el, 'rate_menu_' + target).then(function (done) {
      restore();
      return done;
    }, function (err) {
      restore();
      throw err;
    });
  }

  function attachRateGuard(video, player, target) {
    detachRateGuard();
    var fights = 0;
    var wanted = target;
    var lastFightAt = 0;
    function onRateChange() {
      var actual = video.playbackRate;
      if (actual >= wanted - 0.01) {
        // At or above what we asked for. If the site or the viewer picked something
        // faster, that is the goal - adopt it rather than dragging the rate back down.
        if (actual > wanted + 0.01) {
          Logger.info('speed_adopted_higher', { was: wanted, now: actual });
          wanted = actual;
        }
        return;
      }
      // One user action makes video.js emit several ratechange events in the same
      // millisecond. Count that burst as a single fight instead of burning the budget.
      var now = Date.now();
      var newFight = (now - lastFightAt > CONFIG.SPEED_FIGHT_DEBOUNCE_MS);
      lastFightAt = now;
      if (!newFight) {
        applyRate(video, player, wanted);
        return;
      }
      fights += 1;
      Logger.warn('speed_reset_by_site', { target: wanted, actual: actual, fights: fights });
      if (fights > CONFIG.SPEED_FIGHT_LIMIT) {
        Logger.warn('speed_conceded', { settled: actual });
        detachRateGuard();
        return;
      }
      applyRate(video, player, wanted);
    }
    video.addEventListener('ratechange', onRateChange);
    rateGuardOff = function () { video.removeEventListener('ratechange', onRateChange); };
  }

  function ensurePlaying(video) {
    var attempt = 0;
    function tryOnce() {
      attempt += 1;
      Runner.checkAbort();
      if (Panel.muteVideo()) video.muted = true;
      return Promise.resolve()
        .then(function () { return video.play(); })
        .then(function () {
          if (!video.paused) {
            Logger.info('play_ok', { attempt: attempt });
            return true;
          }
          return retry();
        })
        .catch(function (err) {
          Logger.warn('play_rejected', { attempt: attempt, message: String((err && err.message) || err) });
          return retry();
        });
    }
    function retry() {
      if (attempt >= 3) throw new StepError('video_would_not_play');
      video.muted = true;
      var big = document.querySelector(SEL.bigPlay);
      return (big ? realClick(big, 'big_play') : Promise.resolve())
        .then(function () { return nap(700); })
        .then(function () {
          if (!video.paused) {
            Logger.info('play_ok', { attempt: attempt, via: 'overlay' });
            return true;
          }
          return tryOnce();
        });
    }
    return tryOnce();
  }

  function lockSpeed(video) {
    var cap = Panel.speedCap();
    var player = videojsPlayer(video);
    var menuItems = findRateMenuItems();
    var menuRates = menuItems.map(function (i) { return i.rate; });
    Logger.info('player_api', { videojs: !!player, menuRates: menuRates });

    // Prefer the rates the player itself offers. Probing 16x against a menu that tops out
    // at 2x only burns ten seconds discovering what the menu already told us.
    var ladder = menuRates.length
      ? menuRates.slice().sort(function (a, b) { return b - a; })
      : CONFIG.SPEED_LADDER.slice();
    ladder = ladder.filter(function (r) { return r <= cap; });
    if (!ladder.length) ladder = [1];

    function menuItemFor(target) {
      for (var i = 0; i < menuItems.length; i++) {
        if (Math.abs(menuItems[i].rate - target) < 0.001) return menuItems[i];
      }
      return null;
    }

    var index = 0;
    function probe() {
      Runner.checkAbort();
      if (index >= ladder.length) return Promise.resolve(video.playbackRate);
      var target = ladder[index];
      index += 1;

      var item = menuItemFor(target);
      var open = item
        ? clickRateMenuItem(item, target)
        : Promise.resolve(applyRate(video, player, target));

      return open.then(function (applied) {
        if (!applied) {
          Logger.warn('speed_unsupported', { target: target });
          return probe();
        }
        return nap(CONFIG.SPEED_PROBE_MS).then(function () {
          if (video.playbackRate >= target - 0.01) {
            attachRateGuard(video, player, target);
            Logger.info(item ? 'speed_set_via_menu' : 'speed_set_direct', target);
            return video.playbackRate;
          }
          // Re-assert once before stepping down: video.js clobbers an element-level
          // assignment asynchronously while it is still setting itself up.
          applyRate(video, player, target);
          return nap(CONFIG.SPEED_RETRY_MS).then(function () {
            if (video.playbackRate >= target - 0.01) {
              attachRateGuard(video, player, target);
              return video.playbackRate;
            }
            Logger.warn('speed_rejected', {
              target: target, actual: video.playbackRate, viaMenu: !!item
            });
            return probe();
          });
        });
      });
    }

    return probe().then(function (rate) {
      if (rate <= 1.01) {
        Logger.warn('speed_stuck_at_1x', {
          note: 'the player refuses every faster rate; the lesson will run in real time',
          playerApi: !!player,
          menuRates: menuRates
        });
      }
      return rate;
    });
  }

  function waitVideoEnd(video) {
    var ended = false;
    function onEnded() { ended = true; }
    video.addEventListener('ended', onEnded);

    var lastTime = -1;
    var lastProgressAt = Date.now();
    var stalls = 0;
    var resumes = 0;
    var duration = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    var rate = video.playbackRate || 1;
    var budget = Math.max(CONFIG.VIDEO_MIN_WAIT_MS, (duration / rate) * 1500 + 60000);
    var deadline = Date.now() + budget;

    function step() {
      Runner.checkAbort();
      if (ended || video.ended) return Promise.resolve(true);

      var d = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (d && video.currentTime >= d - CONFIG.VIDEO_END_EPS) return Promise.resolve(true);

      if (d) {
        Panel.setNote('Video ' + video.currentTime.toFixed(0) + 's / ' + d.toFixed(0) +
          's at ' + video.playbackRate + 'x');
      }

      if (video.currentTime > lastTime + 0.05) {
        lastTime = video.currentTime;
        lastProgressAt = Date.now();
        Runner.heartbeat();
      } else if (document.hidden) {
        // A background tab has its timers throttled to roughly once a minute, and this
        // player stops advancing while hidden. "No progress" there says nothing about the
        // video being stuck, so hold the stall clock instead of counting it.
        lastProgressAt = Date.now();
        deadline = Math.max(deadline, Date.now() + 60000);
        Runner.heartbeat();
      } else if (Date.now() - lastProgressAt > CONFIG.VIDEO_STALL_MS) {
        stalls += 1;
        lastProgressAt = Date.now();
        Logger.warn('video_stalled', { at: video.currentTime, stalls: stalls });
        if (stalls >= 2) throw new StepError('video_stalled_twice', { at: video.currentTime });
      }

      if (video.paused && !video.ended && !document.hidden) {
        resumes += 1;
        if (resumes <= 5) Logger.warn('video_resumed', { at: video.currentTime, resumes: resumes });
        try { video.play(); } catch (e) { /* ignore */ }
      }

      if (Date.now() > deadline) throw new StepError('video_wait_timeout', { at: video.currentTime });
      return sleep(CONFIG.POLL_MS).then(step);
    }

    return Promise.resolve()
      .then(step)
      .then(function (result) {
        video.removeEventListener('ended', onEnded);
        return result;
      }, function (err) {
        video.removeEventListener('ended', onEnded);
        throw err;
      });
  }

  function clickNextWhenEnabled() {
    return waitFor(function () {
      var b = document.querySelector(SEL.next);
      return (b && isEnabled(b) && isVisible(b)) ? b : null;
    }, CONFIG.NEXT_ENABLE_TIMEOUT_MS, CONFIG.POLL_MS).then(function (btn) {
      if (!btn) {
        throw new StepError(document.querySelector(SEL.next) ? 'next_never_enabled' : 'next_not_found');
      }
      Logger.info('next_enabled');
      Runner.arm();
      // Snapshot the page as it is at click time, not at step start: a PDF's textLayer
      // count grows while we scroll, which would otherwise read as "the page advanced".
      Runner.navFrom = fingerprint();
      return realClick(btn, 'next');
    }).then(function () {
      Logger.info('next_clicked');
      return true;
    });
  }

  function handleVideo() {
    var video = findVideo();
    if (!video) throw new StepError('video_disappeared');
    Logger.info('video_found', {
      duration: isFinite(video.duration) ? Number(video.duration.toFixed(1)) : null,
      src: String(video.currentSrc || video.src || '').slice(0, 80)
    });
    Panel.setNote('Playing video...');
    return ensurePlaying(video)
      .then(function () { return lockSpeed(video); })
      .then(function (rate) {
        Logger.info('speed_locked', rate);
        Panel.setNote('Video running at ' + rate + 'x');
        return waitVideoEnd(video);
      })
      .then(function () {
        Logger.info('video_ended');
        detachRateGuard();
        Panel.setNote('Video finished - waiting for Next.');
        var mr = findMarkReadButton();
        if (mr && isEnabled(mr)) {
          return realClick(mr, 'mark_read').then(function () { return nap(500); });
        }
        return null;
      })
      .then(function () { return clickNextWhenEnabled(); });
  }

  // ---------------------------------------------------------------------------
  // Handler: PDF viewer, plain images and text pages
  // ---------------------------------------------------------------------------

  function findContentScroller(kind) {
    if (kind === 'pdf') {
      var anchor = document.querySelector(SEL.pdfLayer) || document.querySelector('canvas');
      if (anchor) return findScrollParent(anchor);
    }
    var marker = document.querySelector(SEL.contentEnd);
    if (marker) return findScrollParent(marker);
    return document.scrollingElement || document.documentElement;
  }

  function scrollToBottom(container) {
    var doc = document.scrollingElement || document.documentElement;
    var isPage = (container === doc || container === document.documentElement || container === document.body);
    var stable = 0;
    var lastHeight = -1;
    var tick = 0;

    function step() {
      Runner.checkAbort();
      var height = container.scrollHeight;
      var view = isPage ? window.innerHeight : container.clientHeight;
      var top = isPage ? (window.scrollY || doc.scrollTop || 0) : container.scrollTop;
      var atBottom = top + view >= height - CONFIG.SCROLL_EPS;

      if (atBottom && height === lastHeight) {
        stable += 1;
        if (stable >= 2) {
          Logger.info('scrolled_to_bottom', { ticks: tick, height: height });
          return Promise.resolve(true);
        }
      } else {
        stable = 0;
      }
      lastHeight = height;

      if (tick >= CONFIG.SCROLL_MAX_TICKS) {
        Logger.warn('scroll_tick_cap_reached', { height: height, top: top });
        return Promise.resolve(false);
      }
      tick += 1;
      if (tick % 20 === 0) {
        Panel.setNote('Scrolling ' + Math.round(((top + view) / Math.max(1, height)) * 100) + '%');
        Runner.heartbeat();
      }

      var stepPx = Math.max(120, Math.floor(view * CONFIG.SCROLL_FRACTION));
      if (isPage) window.scrollBy(0, stepPx);
      else container.scrollTop = Math.min(top + stepPx, height);

      return sleep(CONFIG.SCROLL_TICK_MS).then(step);
    }

    Logger.info('scroller_found', describeEl(container));
    return Promise.resolve().then(step);
  }

  function waitMarkReadEnabled() {
    return waitFor(function () {
      var b = findMarkReadButton();
      return (b && isEnabled(b)) ? b : null;
    }, CONFIG.MARK_READ_TIMEOUT_MS, CONFIG.POLL_MS);
  }

  function handleScrollable(kind) {
    var container = findContentScroller(kind);
    Panel.setNote('Scrolling content to the end...');
    return scrollToBottom(container)
      .then(function () {
        var end = document.querySelector(SEL.contentEnd);
        if (end) { try { end.scrollIntoView({ block: 'end' }); } catch (e) { /* ignore */ } }
        if (!findMarkReadButton()) {
          Logger.info('mark_read_absent');
          return null;
        }
        return waitMarkReadEnabled().then(function (btn) {
          if (btn) return btn;
          Logger.warn('mark_read_still_disabled_rescrolling');
          container.scrollTop = 0;
          if (container === (document.scrollingElement || document.documentElement)) window.scrollTo(0, 0);
          return nap(600)
            .then(function () { return scrollToBottom(container); })
            .then(function () { return waitMarkReadEnabled(); });
        }).then(function (btn) {
          if (!btn) throw new StepError('mark_read_never_enabled');
          Logger.info('mark_read_enabled');
          return realClick(btn, 'mark_read')
            .then(function () { Logger.info('mark_read_clicked'); return nap(500); });
        });
      })
      .then(function () {
        Panel.setNote('Marked as read - going to the next step.');
        return clickNextWhenEnabled();
      });
  }

  // ---------------------------------------------------------------------------
  // Answer key - replay a list of option numbers the user supplied onto a quiz.
  // The script never picks an answer itself and never presses submit.
  // ---------------------------------------------------------------------------

  var QUESTION_NUMBER_RE = /^\s*(\d+)\s*\.\s*$/;

  // Accepts "3,3,2", "3 3 2", newlines, and stray brackets or quotes around the list.
  function parseAnswerKey(text) {
    var raw = String(text === null || text === undefined ? '' : text).trim();
    raw = raw.replace(/^[\s"'`[(]+/, '').replace(/[\s"'`\])]+$/, '');
    if (!raw) return { list: [], error: null };

    var tokens = raw.split(/[\s,;|]+/);
    var list = [];
    for (var i = 0; i < tokens.length; i++) {
      if (!tokens[i]) continue;
      if (!/^\d+$/.test(tokens[i])) {
        return {
          list: [],
          error: 'entry #' + (list.length + 1) + ' is "' + tokens[i].slice(0, 12) +
            '", which is not a number'
        };
      }
      list.push(parseInt(tokens[i], 10));
    }
    return { list: list, error: null };
  }

  function formatAnswerKey(list) {
    return (list || []).join(',');
  }

  // The option label is the span that follows the radio button inside its <label>.
  // The button itself holds an empty indicator span, so take the last non-empty one.
  function optionText(btn) {
    var label = btn.parentElement;
    if (!label) return '';
    var spans = label.querySelectorAll('span');
    for (var i = spans.length - 1; i >= 0; i--) {
      var t = String(spans[i].textContent || '').trim();
      if (t) return t.slice(0, 80);
    }
    return String(label.textContent || '').trim().slice(0, 80);
  }

  // The site prints the question number in its own span ("12."). Climb from the
  // radiogroup and stop at the first ancestor whose subtree contains one, so we
  // report the number the user sees rather than our own array position.
  function questionNumber(group, fallbackIndex) {
    var node = group;
    for (var up = 0; node && up < 4; up++) {
      var spans = node.querySelectorAll ? node.querySelectorAll('span') : [];
      for (var i = 0; i < spans.length; i++) {
        var m = QUESTION_NUMBER_RE.exec(spans[i].textContent || '');
        if (m) return parseInt(m[1], 10);
      }
      node = node.parentElement;
    }
    return fallbackIndex + 1;
  }

  function questionText(group) {
    var block = group.parentElement;
    var p = block ? block.querySelector('p') : null;
    return p ? String(p.textContent || '').trim() : '';
  }

  function quizQuestions() {
    var groups = document.querySelectorAll(SEL.radioGroup);
    var out = [];
    for (var i = 0; i < groups.length; i++) {
      var opts = groups[i].querySelectorAll(SEL.radioBtn);
      var texts = [];
      for (var j = 0; j < opts.length; j++) texts.push(optionText(opts[j]));
      out.push({
        group: groups[i],
        index: i,
        number: questionNumber(groups[i], i),
        text: questionText(groups[i]),
        options: opts,
        optionTexts: texts
      });
    }
    return out;
  }

  // Recorded when a key is captured, so a reshuffled or edited quiz can be spotted
  // before positional answers are replayed onto the wrong questions.
  function questionSignature(qs) {
    var parts = [];
    for (var i = 0; i < qs.length; i++) {
      parts.push(normalizeThai(qs[i].text).slice(0, 40) + ':' + qs[i].options.length);
    }
    var joined = parts.join('|');
    var h = 5381;
    for (var k = 0; k < joined.length; k++) h = ((h * 33) ^ joined.charCodeAt(k)) >>> 0;
    return qs.length + '-' + h.toString(36);
  }

  // Strict on purpose: a key that does not fit the page fills nothing at all, because
  // a partial fill would answer some questions with another question's answer.
  function validateAnswerKey(list, qs) {
    if (!qs.length) return { ok: false, error: 'no quiz questions found on this page' };
    if (!list.length) return { ok: false, error: 'the answer key is empty' };

    if (list.length !== qs.length) {
      var msg = 'got ' + list.length + ' numbers, this page has ' + qs.length + ' questions';
      if (list.length > qs.length && list.length % qs.length === 0) {
        msg += ' - looks like the same list was pasted ' + (list.length / qs.length) +
          ' times; keep only the first ' + qs.length;
      }
      return { ok: false, error: msg };
    }

    for (var i = 0; i < list.length; i++) {
      var count = qs[i].options.length;
      if (!count) {
        return { ok: false, error: 'question ' + qs[i].number + ' has no options to choose from' };
      }
      if (list[i] < 1) {
        return {
          ok: false,
          error: 'answer #' + (i + 1) + ' is ' + list[i] + ' - question ' + qs[i].number +
            ' has no choice recorded; answers are numbered from 1'
        };
      }
      if (list[i] > count) {
        return {
          ok: false,
          error: 'answer #' + (i + 1) + ' is ' + list[i] + ' but question ' + qs[i].number +
            ' has only ' + count + ' options'
        };
      }
    }
    return { ok: true, error: null };
  }

  function isChecked(btn) {
    if (!btn) return false;
    return btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('data-state') === 'checked';
  }

  // Reads the current selection back out as a key. Unanswered questions become 0,
  // which validateAnswerKey then refuses - so a half-finished capture cannot be replayed.
  function captureAnswers(qs) {
    var list = [];
    for (var i = 0; i < qs.length; i++) {
      var picked = 0;
      for (var j = 0; j < qs[i].options.length; j++) {
        if (isChecked(qs[i].options[j])) { picked = j + 1; break; }
      }
      list.push(picked);
    }
    return list;
  }

  function applyAnswerKey(list, qs) {
    var result = { set: 0, skipped: 0, failed: [] };
    var i = 0;

    function attempt(q, want, btn, tries) {
      return realClick(btn, 'answer q' + q.number, {
        jitterMin: CONFIG.ANSWER_CLICK_JITTER_MIN,
        jitterMax: CONFIG.ANSWER_CLICK_JITTER_MAX
      }).then(function () {
        return waitFor(function () { return isChecked(btn); }, CONFIG.ANSWER_VERIFY_MS, 120);
      }).then(function (ok) {
        if (ok) {
          result.set += 1;
          Logger.info('answer_set', { q: q.number, choice: want, text: q.optionTexts[want - 1] });
          return;
        }
        if (tries < CONFIG.ANSWER_RETRIES) return attempt(q, want, btn, tries + 1);
        result.failed.push(q.number);
        Logger.warn('answer_failed', { q: q.number, choice: want });
      });
    }

    function step() {
      Runner.checkAbort();
      if (i >= list.length) return Promise.resolve(result);

      var q = qs[i];
      var want = list[i];
      i += 1;

      var btn = q.options[want - 1];
      if (!btn) {
        result.failed.push(q.number);
        Logger.warn('answer_failed', { q: q.number, choice: want, reason: 'option_missing' });
        return step();
      }
      if (isChecked(btn)) {
        result.skipped += 1;
        Logger.info('answer_already_set', { q: q.number, choice: want });
        return step();
      }
      return attempt(q, want, btn, 0).then(step);
    }

    Logger.info('answers_fill_start', { questions: qs.length });
    return Promise.resolve().then(step);
  }

  // Keys are stored per lesson, so coming back to a quiz reloads its own key and a key
  // can never be applied to a different quiz by accident.
  var AnswerKey = {
    all: function () {
      var m = storeGet('answers', {});
      return (m && typeof m === 'object') ? m : {};
    },

    forLesson: function (id) {
      var e = this.all()[id || lessonId()];
      return (e && e.key && e.key.length) ? e : null;
    },

    save: function (list, sig) {
      var m = this.all();
      m[lessonId()] = { key: list, sig: sig || null, n: list.length, at: Date.now() };
      storeSet('answers', m);
    },

    remove: function () {
      var m = this.all();
      delete m[lessonId()];
      storeSet('answers', m);
    }
  };

  // ---------------------------------------------------------------------------
  // Panel actions for the answer key
  // ---------------------------------------------------------------------------

  // A fill started from the panel is not part of a run, so Stop has nothing to latch
  // onto unless we tell it there is work in flight.
  var ManualFill = { active: false, forceAt: 0 };

  function endManualFill() {
    ManualFill.active = false;
    if (!Runner.running) Runner.abortFlag = false;
  }

  function panelCapture() {
    var qs = quizQuestions();
    if (!qs.length) {
      Panel.setAnswerStatus('No quiz questions on this page.', 'bad');
      return;
    }
    var list = captureAnswers(qs);
    var blanks = [];
    for (var i = 0; i < list.length; i++) if (!list[i]) blanks.push(qs[i].number);

    AnswerKey.save(list, questionSignature(qs));
    Panel.setAnswerText(formatAnswerKey(list));
    Logger.info('answers_captured', { questions: qs.length, unanswered: blanks.length });

    var msg = 'Captured ' + qs.length + ' answers.';
    if (blanks.length) {
      msg += ' Question ' + blanks.join(', ') + ' had nothing selected (saved as 0) - ' +
        'answer those on the page and capture again.';
    }
    Panel.setAnswerStatus(msg, blanks.length ? 'bad' : 'ok');
  }

  function panelFill() {
    if (ManualFill.active) {
      Panel.setAnswerStatus('Already filling - press Stop to interrupt.', 'bad');
      return;
    }

    var qs = quizQuestions();
    if (!qs.length) {
      Panel.setAnswerStatus('No quiz questions on this page.', 'bad');
      return;
    }

    var parsed = parseAnswerKey(Panel.answerText());
    if (parsed.error) {
      Panel.setAnswerStatus('Cannot read the key: ' + parsed.error, 'bad');
      return;
    }
    var check = validateAnswerKey(parsed.list, qs);
    if (!check.ok) {
      Logger.error('answers_invalid', check.error);
      Panel.setAnswerStatus('Nothing selected - ' + check.error, 'bad');
      return;
    }

    // Only guard the key as it was captured. Edit the textarea and it counts as a
    // hand-typed key, which carries no signature and is filled without argument.
    var entry = AnswerKey.forLesson();
    var sig = questionSignature(qs);
    var captured = entry && entry.sig && formatAnswerKey(entry.key) === formatAnswerKey(parsed.list);
    if (captured && entry.sig !== sig) {
      var now = Date.now();
      if (now - ManualFill.forceAt > CONFIG.ANSWER_FORCE_WINDOW_MS) {
        ManualFill.forceAt = now;
        Logger.warn('answers_signature_mismatch', { saved: entry.sig, now: sig });
        Panel.setAnswerStatus('The questions changed since this key was captured, so the ' +
          'numbers may line up with the wrong questions. Press Fill answers again within ' +
          Math.round(CONFIG.ANSWER_FORCE_WINDOW_MS / 1000) + 's to do it anyway.', 'bad');
        return;
      }
    }
    ManualFill.forceAt = 0;

    ManualFill.active = true;
    if (!Runner.running) Runner.abortFlag = false;
    Panel.setAnswerStatus('Filling ' + qs.length + ' answers...', null);

    applyAnswerKey(parsed.list, qs).then(function (r) {
      Logger.info('answers_filled', r);
      Panel.setAnswerStatus(describeFill(r, qs.length), r.failed.length ? 'bad' : 'ok');
    }).catch(function (err) {
      if (err && err.name === 'Aborted') {
        Logger.info('answers_fill_aborted');
        Panel.setAnswerStatus('Fill stopped.', 'bad');
        return;
      }
      Logger.error('answers_fill_error', String((err && err.message) || err));
      Panel.setAnswerStatus('Fill failed: ' + ((err && err.message) || err), 'bad');
    }).then(endManualFill, endManualFill);
  }

  function describeFill(r, total) {
    var msg = 'Filled ' + (r.set + r.skipped) + '/' + total + ' answers';
    if (r.failed.length) msg += ' - question ' + r.failed.join(', ') + ' did not take';
    return msg + '. Check them, then press the submit button yourself.';
  }

  // ---------------------------------------------------------------------------
  // Handler: quiz - fills a saved key if there is one, and never submits
  // ---------------------------------------------------------------------------

  // The quiz renders its questions in one pass, but not necessarily on the first tick.
  // Require the count to hold still before reading it, or a key can be measured against
  // a half-rendered page and rejected for a length mismatch that was never real.
  function waitQuizStable() {
    var seen = -1;
    var stable = 0;
    return waitFor(function () {
      var n = document.querySelectorAll(SEL.radioGroup).length;
      stable = (n > 0 && n === seen) ? stable + 1 : 0;
      seen = n;
      return (n > 0 && stable >= CONFIG.QUIZ_SETTLE_POLLS) ? n : null;
    }, CONFIG.READY_TIMEOUT_MS, 400);
  }

  function handleQuiz() {
    return waitQuizStable().then(function () {
      var qs = quizQuestions();
      var entry = AnswerKey.forLesson();
      Logger.info('quiz_detected', {
        questions: qs.length,
        hasSubmit: !!document.querySelector(SEL.quizSubmit),
        hasKey: !!entry
      });

      if (!entry) {
        Runner.finish('needs-you', 'Quiz reached (' + qs.length + ' question(s)). No answer ' +
          'key is saved for this lesson - answer and submit it yourself.');
        return;
      }

      var check = validateAnswerKey(entry.key, qs);
      if (!check.ok) {
        Logger.error('answers_invalid', check.error);
        Runner.finish('needs-you', 'Nothing selected - the saved key does not fit this quiz: ' +
          check.error + '.');
        return;
      }

      if (entry.sig && entry.sig !== questionSignature(qs)) {
        Logger.warn('answers_signature_mismatch', { saved: entry.sig, now: questionSignature(qs) });
        Runner.finish('needs-you', 'Nothing selected - the questions changed since this key was ' +
          'captured. Use Fill answers in the panel to override.');
        return;
      }

      Panel.setNote('Filling ' + qs.length + ' answers...');
      return applyAnswerKey(entry.key, qs).then(function (r) {
        Logger.info('answers_filled', r);
        var msg = describeFill(r, qs.length);
        Panel.setAnswerStatus(msg, r.failed.length ? 'bad' : 'ok');
        Runner.finish('needs-you', msg);
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Runner - the state machine
  // ---------------------------------------------------------------------------

  var Runner = {
    running: false,
    abortFlag: false,
    state: 'idle',
    step: 0,
    kind: '-',
    navFrom: null,
    lastProgressAt: Date.now(),

    checkAbort: function () {
      if (this.abortFlag) throw new Aborted('stopped');
    },

    heartbeat: function () { this.lastProgressAt = Date.now(); },

    setState: function (state) {
      this.state = state;
      Panel.setState(state);
    },

    setKind: function (kind) {
      this.kind = kind;
      Panel.setKind(kind);
    },

    arm: function () { storeSet('armed', Date.now()); },
    disarm: function () { storeDel('armed'); },

    start: function () {
      if (this.running) return;
      this.running = true;
      this.abortFlag = false;
      this.heartbeat();
      Panel.hideBanner();
      this.setState('running');
      Logger.info('run_started', { url: location.href });

      var self = this;
      this.loop()
        .catch(function (err) {
          if (err instanceof Aborted || err.name === 'Aborted') {
            Logger.info('run_aborted');
            return;
          }
          if (err instanceof StepError || err.name === 'StepError') {
            Logger.error('step_failed', { reason: err.message, detail: err.detail });
            self.finish('paused', 'Stopped: ' + err.message + ' - continue this step manually.');
            return;
          }
          Logger.error('run_error', String((err && err.stack) || err));
          self.finish('paused', 'Unexpected error: ' + ((err && err.message) || err));
        })
        .then(function () {
          self.running = false;
          // Release the abort latch once the loop has actually unwound, otherwise the
          // chat guard (which shares realClick/nap) would stay wedged after a Stop.
          self.abortFlag = false;
          detachRateGuard();
          Logger.flushNow();
          if (self.state === 'running' || self.state === 'waiting') self.setState('stopped');
        });
    },

    stop: function (reason) {
      // Only latch the abort when there is work in flight - it is cleared by the run's
      // own teardown (or the manual fill's), which never fires if nothing was running.
      this.abortFlag = this.running || ManualFill.active;
      this.running = false;
      this.disarm();
      detachRateGuard();
      this.setState('stopped');
      Panel.setNote('Stopped.');
      Logger.info('run_stopped', reason || 'user');
      Logger.flushNow();
    },

    finish: function (state, message) {
      this.abortFlag = this.running;
      this.running = false;
      this.disarm();
      detachRateGuard();
      this.setState(state);
      Panel.setNote(message);
      Panel.showBanner(message, state === 'done' ? 'info' : 'alert');
      Logger.info('run_finished', { state: state, message: message });
      Logger.flushNow();
      if (state === 'needs-you' || state === 'paused') {
        beep(3);
        notify('AIPASS Auto-Read', message);
      }
    },

    skip: function () {
      var btn = document.querySelector(SEL.next);
      if (!btn || !isEnabled(btn)) {
        Logger.warn('skip_unavailable', { present: !!btn });
        Panel.setNote('Next is not clickable right now.');
        return;
      }
      Logger.info('skip_requested');
      this.arm();
      this.navFrom = fingerprint();
      realClick(btn, 'next_skip').catch(function () { /* ignore */ });
    },

    waitForLessonReady: function () {
      return waitFor(function () {
        return document.querySelector(SEL.next) ||
          document.querySelector(SEL.quizSlot) ||
          findVideo() ||
          document.querySelector(SEL.pdfLayer);
      }, CONFIG.READY_TIMEOUT_MS, CONFIG.POLL_MS);
    },

    waitForStepChange: function (before) {
      return waitFor(function () {
        return !sameFingerprint(before, fingerprint());
      }, CONFIG.STEP_CHANGE_TIMEOUT_MS, 400).then(function (changed) {
        if (!changed) return false;
        return nap(CONFIG.SETTLE_MS).then(function () { return true; });
      });
    },

    loop: function () {
      var self = this;

      function iteration() {
        self.checkAbort();
        if (!self.running) return Promise.resolve();
        if (self.step >= CONFIG.MAX_STEPS) {
          self.finish('stopped', 'Step limit (' + CONFIG.MAX_STEPS + ') reached.');
          return Promise.resolve();
        }

        self.step += 1;
        self.navFrom = null;
        Panel.setStep(self.step);

        return self.waitForLessonReady().then(function (ready) {
          if (!ready) throw new StepError('lesson_never_rendered');
          return nap(CONFIG.SETTLE_MS);
        }).then(function () {
          var kind = classify();
          self.setKind(kind);
          var before = fingerprint();
          Logger.info('step_begin', { step: self.step, kind: kind, url: location.href });

          if (kind === 'quiz') return handleQuiz().then(function () { return 'terminal'; });
          if (kind === 'video') return handleVideo().then(function () { return before; });
          if (kind === 'pdf' || kind === 'scroll') {
            return handleScrollable(kind).then(function () { return before; });
          }
          Logger.warn('unknown_content', fingerprint());
          self.finish('paused', 'Unknown content type - handle this step manually.');
          return 'terminal';
        }).then(function (before) {
          if (before === 'terminal' || !self.running) return Promise.resolve();
          return self.waitForStepChange(self.navFrom || before).then(function (changed) {
            if (!changed) {
              self.finish('paused', 'The page did not advance after Next was clicked.');
              return Promise.resolve();
            }
            Logger.info('step_advanced', { step: self.step, url: location.href });
            self.heartbeat();
            return iteration();
          });
        });
      }

      return iteration();
    },

    startWatchdog: function () {
      var self = this;
      setInterval(function () {
        if (!self.running) return;
        if (Date.now() - self.lastProgressAt <= CONFIG.WATCHDOG_MS) return;
        Logger.error('watchdog_timeout', { idleMs: Date.now() - self.lastProgressAt });
        self.finish('paused', 'Watchdog: no progress for ' +
          Math.round(CONFIG.WATCHDOG_MS / 1000) + 's. Check the page.');
      }, 10000);
    },

    maybeResume: function () {
      var armed = storeGet('armed', 0);
      if (!armed) return;
      var age = Date.now() - armed;
      if (age > CONFIG.RESUME_WINDOW_MS) {
        this.disarm();
        return;
      }
      var self = this;
      Logger.info('auto_resume', { ageMs: age });
      Panel.setNote('Resuming after page reload...');
      setTimeout(function () { self.start(); }, 1500);
    }
  };

  // ---------------------------------------------------------------------------
  // SPA navigation hooks
  // ---------------------------------------------------------------------------

  function patchHistory() {
    var fire = function () {
      try { window.dispatchEvent(new Event('aipass:navigated')); } catch (e) { /* ignore */ }
    };
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = history[name];
      if (typeof original !== 'function' || original.__aipassPatched) return;
      var wrapped = function () {
        var result = original.apply(this, arguments);
        fire();
        return result;
      };
      wrapped.__aipassPatched = true;
      history[name] = wrapped;
    });
    window.addEventListener('popstate', fire);
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  // Tracks whether the last route we reacted to was a lesson page, so entering and
  // leaving one only fires its side effects once. Starts false, matching "nothing
  // mounted yet" - otherwise booting on a non-lesson page logs a departure that never
  // happened.
  var onLessonPage = false;

  function syncToLocation() {
    var lesson = isLessonPage();

    if (lesson === onLessonPage) {
      if (lesson) {
        Panel.mount();
        if (!Runner.running) Runner.setKind(classify());
        Panel.maybeRefreshAnswers();
      }
      return;
    }
    onLessonPage = lesson;

    if (lesson) {
      Panel.mount();
      Logger.info('lesson_page_entered', { url: location.href });
      Runner.setKind(classify());
      Panel.maybeRefreshAnswers();
    } else {
      if (Runner.running) Runner.stop('left_lesson_page');
      Logger.info('lesson_page_left', { url: location.href });
      Logger.flushNow();
      Panel.unmount();
    }
  }

  function watchNavigation() {
    patchHistory();

    window.addEventListener('aipass:navigated', function () {
      Logger.info('navigated', { url: location.href });
      syncToLocation();
    });

    // Chrome's Navigation API reports SPA route changes the site makes without going
    // through the History methods we patched. Best effort - not every browser has it.
    try {
      if (window.navigation && typeof window.navigation.addEventListener === 'function') {
        window.navigation.addEventListener('navigatesuccess', function () { syncToLocation(); });
      }
    } catch (e) { /* ignore */ }
  }

  function watchVisibility() {
    document.addEventListener('visibilitychange', function () {
      Panel.setTabWarning(document.hidden);
      if (document.hidden) {
        Logger.warn('tab_hidden', {
          note: 'timers throttle to ~1/min and the player stops advancing while hidden'
        });
      } else {
        Logger.info('tab_visible');
      }
    });
  }

  function init() {
    Logger.info('script_loaded', {
      version: '1.4.0', url: location.href, gm: hasGM, hidden: document.hidden
    });
    watchVisibility();
    Runner.startWatchdog();
    ChatGuard.start();
    watchNavigation();
    syncToLocation();

    // Backstop for route changes that slip past both hooks, and a self-heal if the app
    // ever tears our host node out of the DOM.
    setInterval(syncToLocation, 2000);

    window.addEventListener('beforeunload', function () { Logger.flushNow(); });

    if (isLessonPage()) Runner.maybeResume();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
