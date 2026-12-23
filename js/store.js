/* Store — база данных на GitHub.
   Файл-база: data/db.json в репозитории.
   Чтение: GitHub Contents API (если подключён токен) либо файл сайта (GitHub Pages).
   Запись: GitHub Contents API — нужен токен с правом «Contents: Read and write».
   Режим mock (локальный сервер/офлайн/параметр ?mock=1): данные в localStorage. */
(function () {
  'use strict';

  var DB_PATH = 'data/db.json';
  var BRANCH = 'main';
  var TOKEN_KEY = 'eDiary_gh_token';
  var REPO_KEY = 'eDiary_gh_repo';
  var CACHE_KEY = 'eDiary_db_cache';
  var MOCK_KEY = 'eDiary_db_mock';

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }

  /* Определяем репозиторий: явная настройка → имя хоста *.github.io */
  function detectRepo() {
    var ov = lsGet(REPO_KEY);
    if (ov && ov.indexOf('/') > 0) return ov;
    var h = location.hostname || '';
    var m = h.match(/^(.+)\.github\.io$/);
    if (m && m[1]) {
      var seg = (location.pathname || '').split('/').filter(Boolean);
      if (seg[0]) return m[1] + '/' + seg[0];
    }
    return null;
  }

  function isMock() {
    return /[?&]mock=1/.test(location.search || '') || !detectRepo();
  }

  function token() { return lsGet(TOKEN_KEY); }
  function setToken(t) { lsSet(TOKEN_KEY, t && t.trim() ? t.trim() : null); }

  function mkErr(code, msg) { var e = new Error(msg); e.code = code; return e; }

  function b64enc(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64dec(b64) {
    var bin = atob(String(b64).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/vnd.github+json' };
    var t = token();
    if (t) headers['Authorization'] = 'Bearer ' + t;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch('https://api.github.com' + path, {
      method: opts.method || 'GET',
      headers: headers,
      cache: 'no-store', /* не кэшировать ответы API — иначе страница кода увидит устаревшую базу */
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      if (r.status === 401 || r.status === 403) throw mkErr('AUTH', 'Токен без доступа: проверьте, что выбран этот репозиторий и права Contents: Read and write');
      if (r.status === 404) throw mkErr('NOTFOUND', 'Нет доступа к файлу базы (404): проверьте у токена репозиторий и права Contents: Read and write');
      if (r.status === 409) throw mkErr('CONFLICT', 'База изменена параллельно');
      if (!r.ok) throw mkErr('HTTP', 'Ошибка GitHub API: HTTP ' + r.status);
      return r.json();
    });
  }

  function emptyDb() {
    return {
      version: 2, users: [], schools: [], inviteCodes: [],
      classes: [], subjects: [], students: [], types: [], grades: [], columns: [], settings: {}
    };
  }

  function cacheDb(db) { lsSet(CACHE_KEY, JSON.stringify(db)); }
  function cachedDb() {
    var raw = lsGet(CACHE_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function parseJson(s) { try { return JSON.parse(s); } catch (e) { return null; } }

  function readSameOrigin() {
    return fetch(DB_PATH + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw mkErr('HTTP', 'HTTP ' + r.status); return r.json(); })
      .then(function (db) { cacheDb(db); return db; });
  }

  function readApi() {
    var repo = detectRepo();
    return api('/repos/' + repo + '/contents/' + DB_PATH + '?ref=' + BRANCH)
      .then(function (meta) { var db = parseJson(b64dec(meta.content)); if (!db) throw mkErr('PARSE', 'Повреждённый файл базы'); cacheDb(db); return db; });
  }

  function load() {
    if (isMock()) {
      var raw = lsGet(MOCK_KEY);
      var db = raw ? parseJson(raw) : null;
      if (!db || !db.users) { db = emptyDb(); lsSet(MOCK_KEY, JSON.stringify(db)); }
      return Promise.resolve(db);
    }
    if (token()) {
      return readApi().catch(function (e) {
        if (e.code === 'NOTFOUND') return emptyDb();
        if (e.code === 'PARSE') throw e;
        return readSameOrigin().catch(function () { return cachedDb() || emptyDb(); });
      });
    }
    return readSameOrigin().catch(function () { return cachedDb() || emptyDb(); });
  }

  /* Запись сериализуется в очередь, чтобы параллельные операции не конфликтовали */
  var queue = Promise.resolve();
  function save(db) {
    var p = queue.then(function () { return doSave(db); });
    queue = p.then(function () {}, function () {});
    return p;
  }

  function doSave(db) {
    cacheDb(db);
    if (isMock()) { lsSet(MOCK_KEY, JSON.stringify(db)); return Promise.resolve({ mode: 'mock' }); }
    if (!token()) return Promise.reject(mkErr('NOTOKEN', 'Токен доступа не подключён'));
    var repo = detectRepo();
    if (!repo) return Promise.reject(mkErr('NOREPO', 'Репозиторий не определён'));

    function put(sha) {
      var body = {
        message: 'chore(db): обновление базы ' + new Date().toISOString(),
        content: b64enc(JSON.stringify(db, null, 2))
      };
      if (sha) body.sha = sha;
      return api('/repos/' + repo + '/contents/' + DB_PATH, { method: 'PUT', body: body });
    }

    return api('/repos/' + repo + '/contents/' + DB_PATH + '?ref=' + BRANCH)
      .then(function (meta) { return put(meta.sha); })
      .catch(function (e) {
        if (e.code === 'NOTFOUND') return put(null); /* файла ещё нет — создаём */
        if (e.code === 'CONFLICT') /* параллельная запись — перечитать sha и повторить */
          return api('/repos/' + repo + '/contents/' + DB_PATH + '?ref=' + BRANCH)
            .then(function (meta) { return put(meta.sha); });
        throw e;
      })
      .then(function () { return { mode: 'github', repo: repo }; })
      .catch(function (e) {
        /* Дружелюбная подсказка при проблемах доступа при записи */
        if (e.code === 'NOTFOUND' || e.code === 'AUTH' || e.code === 'HTTP')
          throw mkErr(e.code, 'GitHub отклонил запись в ' + repo + ' — проверьте токен: выбран этот репозиторий и права Contents: Read and write');
        throw e;
      });
  }

  /* Проверка токена и получение ветки репозитория */
  function connect(t) {
    setToken(t);
    if (!token()) return Promise.resolve(false);
    var repo = detectRepo();
    if (!repo) { setToken(null); return Promise.resolve(false); }
    return api('/user')
      .then(function () { return api('/repos/' + repo); })
      .then(function (r) {
        if (r && r.default_branch) BRANCH = r.default_branch;
        /* Проверка доступа к Contents: корень репозитория читается только при праве Contents */
        return api('/repos/' + repo + '/contents/');
      })
      .then(function () { return true; })
      .catch(function () { setToken(null); return false; });
  }

  function status() {
    return {
      mock: isMock(),
      repo: detectRepo(),
      hasToken: !!token()
    };
  }

  function setRepo(override) {
    lsSet(REPO_KEY, override && override.trim() ? override.trim() : null);
  }

  /* Модальное окно подключения токена (работает на любой странице) */
  function ensureToken() {
    if (isMock() || token()) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var box = document.createElement('div');
      box.innerHTML =
        '<div id="tkOverlay" style="position:fixed;inset:0;background:rgba(15,21,32,.6);display:flex;align-items:flex-start;justify-content:center;padding:50px 16px;z-index:100;overflow-y:auto;font-family:\'Segoe UI\',system-ui,Roboto,Arial,sans-serif">' +
        '<div style="background:#fff;border-radius:6px;width:100%;max-width:520px;box-shadow:0 24px 60px rgba(0,0,0,.4)">' +
        '<div style="padding:14px 18px;border-bottom:1px solid #d5dae1;background:#f8f9fb;border-radius:6px 6px 0 0"><b style="font-size:15px">Подключение к базе на GitHub</b>' +
        '<div style="font-size:12px;color:#667085;margin-top:2px">Запись в файл базы выполняется через GitHub API — нужен ваш токен доступа</div></div>' +
        '<div style="padding:18px;font-size:13px;color:#1b2330;line-height:1.55">' +
        '<ol style="margin:0 0 14px;padding-left:20px;color:#667085">' +
        '<li>Откройте <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener" style="color:#1d3f6e;font-weight:600">страницу создания Fine-grained токена</a> (или GitHub → аватар → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token).</li>' +
        '<li><b>Repository access</b> → <b>Only select repositories</b> → выберите этот репозиторий.</li>' +
        '<li><b>Permissions</b> → <b>Repository permissions</b> → <b>Contents: Read and write</b>.</li>' +
        '<li>Скопируйте токен и вставьте его ниже.</li></ol>' +
        '<input id="tkInput" type="password" placeholder="ghp_... или github_pat_..." autocomplete="off" style="width:100%;padding:10px 12px;border:1px solid #d5dae1;border-radius:4px;font:inherit;font-size:14px;box-sizing:border-box">' +
        '<div id="tkErr" style="color:#8f2a2a;font-size:13px;margin-top:8px" hidden></div>' +
        '<div style="font-size:12px;color:#667085;margin-top:10px">Токен хранится только в вашем браузере (localStorage) и используется только для записи в базу.</div>' +
        '</div>' +
        '<div style="padding:12px 18px;border-top:1px solid #d5dae1;background:#f8f9fb;display:flex;gap:8px;justify-content:flex-end;border-radius:0 0 6px 6px">' +
        '<button id="tkCancel" type="button" style="padding:8px 16px;border:1px solid #d5dae1;background:#fff;border-radius:4px;cursor:pointer;font:inherit;font-size:13px">Отмена</button>' +
        '<button id="tkOk" type="button" style="padding:8px 16px;border:1px solid #1d3f6e;background:#1d3f6e;color:#fff;border-radius:4px;cursor:pointer;font:inherit;font-size:13px">Подключить</button>' +
        '</div></div></div>';
      document.body.appendChild(box);

      var input = box.querySelector('#tkInput');
      var err = box.querySelector('#tkErr');
      function done(v) { if (box.parentNode) box.parentNode.removeChild(box); resolve(v); }
      input.focus();
      box.querySelector('#tkCancel').onclick = function () { done(false); };
      box.querySelector('#tkOk').onclick = function () {
        var v = input.value.trim();
        if (!v) { err.textContent = 'Вставьте токен'; err.hidden = false; return; }
        box.querySelector('#tkOk').disabled = true;
        box.querySelector('#tkOk').textContent = 'Проверка…';
        connect(v).then(function (ok) {
          if (ok) done(true);
          else {
            err.textContent = 'Токен не принят: проверьте права «Contents: Read and write» и выбранный репозиторий';
            err.hidden = false;
            box.querySelector('#tkOk').disabled = false;
            box.querySelector('#tkOk').textContent = 'Подключить';
          }
        });
      };
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') box.querySelector('#tkOk').click(); });
    });
  }

  window.Store = {
    load: load,
    save: save,
    connect: connect,
    ensureToken: ensureToken,
    setToken: setToken,
    token: token,
    status: status,
    setRepo: setRepo,
    emptyDb: emptyDb,
    DB_PATH: DB_PATH
  };
})();
