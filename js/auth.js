/* Auth — роли и сессии. Пароли хранятся в data/db.json в виде sha256(salt+password).
   Роли: admin (суперадмин, admin/admin — встроенный), director, teacher (создаются по коду). */
(function () {
  'use strict';

  var SESSION_KEY = 'eDiary_session';

  function hasSubtle() {
    return typeof crypto !== 'undefined' && !!(crypto.subtle && crypto.subtle.digest);
  }

  function fnvHash(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }

  function sha256Hex(data) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(data)).then(function (buf) {
      var arr = new Uint8Array(buf), s = '';
      for (var i = 0; i < arr.length; i++) s += ('0' + arr[i].toString(16)).slice(-2);
      return s;
    });
  }

  function makeSalt() {
    var a = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
    var s = '';
    for (var j = 0; j < a.length; j++) s += ('0' + a[j].toString(16)).slice(-2);
    return s;
  }

  /* Создать запись пароля: {salt, pass} */
  function newPass(pw) {
    var salt = makeSalt();
    var data = salt + '\u0000' + pw;
    if (hasSubtle()) return sha256Hex(data).then(function (h) { return { salt: salt, pass: 'sha256:' + h }; });
    return Promise.resolve({ salt: salt, pass: 'fnv:' + fnvHash(data) });
  }

  /* Проверить пароль пользователя (алгоритм — по префиксу в записи) */
  function checkPass(user, pw) {
    var stored = String(user.pass || '');
    var data = String(user.salt || '') + '\u0000' + pw;
    if (stored.indexOf('sha256:') === 0) {
      if (!hasSubtle()) return Promise.resolve(false);
      return sha256Hex(data).then(function (h) { return 'sha256:' + h === stored; });
    }
    if (stored.indexOf('fnv:') === 0) return Promise.resolve('fnv:' + fnvHash(data) === stored);
    return Promise.resolve(false);
  }

  function session() {
    try {
      var s = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return s && s.login ? s : null;
    } catch (e) { return null; }
  }
  function open(s) { try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {} }
  function logout() { try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {} }

  function uid() { return 'u_' + Math.random().toString(36).slice(2, 10); }

  /* Вход: admin/admin — суперадмин; остальные — из базы */
  function login(login, pw, db) {
    login = String(login || '').trim().toLowerCase();
    pw = String(pw || '');
    if (login === 'admin') {
      if (pw === 'admin') {
        open({ userId: '__admin__', login: 'admin', role: 'admin', name: 'Администратор' });
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ ok: false, err: 'Неверный логин или пароль' });
    }
    var users = (db && db.users) || [];
    var u = null;
    for (var i = 0; i < users.length; i++) {
      if (String(users[i].login).toLowerCase() === login) { u = users[i]; break; }
    }
    if (!u) return Promise.resolve({ ok: false, err: 'Неверный логин или пароль' });
    return checkPass(u, pw).then(function (ok) {
      if (!ok) return { ok: false, err: 'Неверный логин или пароль' };
      open({ userId: u.id, login: u.login, role: u.role, schoolId: u.schoolId || null, name: u.name || u.login });
      return { ok: true };
    });
  }

  var LOGIN_RE = /^[A-Za-zА-Яа-я0-9_.-]{3,32}$/;

  /* Регистрация по 8-значному коду. Код определяет роль (director/teacher) и школу.
     НЕ сохраняет базу — вызывающий обязан Store.save(db). */
  function registerByCode(code, login, pw, pw2, name, db) {
    code = String(code || '').trim().toUpperCase();
    login = String(login || '').trim();
    name = String(name || '').trim();
    pw = String(pw || ''); pw2 = String(pw2 || '');

    var codes = (db && db.inviteCodes) || [];
    var c = null;
    for (var i = 0; i < codes.length; i++) if (codes[i].code === code) { c = codes[i]; break; }
    if (!c) return Promise.resolve({ ok: false, err: 'Код не найден. Проверьте введённые символы.' });
    if (c.used) return Promise.resolve({ ok: false, err: 'Этот код уже использован.' });
    if (!LOGIN_RE.test(login)) return Promise.resolve({ ok: false, err: 'Логин: 3–32 символа, буквы, цифры, точка, дефис, подчёркивание.' });
    if (login.toLowerCase() === 'admin') return Promise.resolve({ ok: false, err: 'Этот логин зарезервирован.' });
    if (pw.length < 4) return Promise.resolve({ ok: false, err: 'Пароль — минимум 4 символа.' });
    if (pw !== pw2) return Promise.resolve({ ok: false, err: 'Пароли не совпадают.' });
    if (!name) return Promise.resolve({ ok: false, err: 'Укажите ФИО.' });

    var users = db.users || (db.users = []);
    for (var j = 0; j < users.length; j++) {
      if (String(users[j].login).toLowerCase() === login.toLowerCase())
        return Promise.resolve({ ok: false, err: 'Логин уже занят.' });
    }

    return newPass(pw).then(function (creds) {
      var u = {
        id: uid(), login: login, name: name, role: c.role,
        schoolId: c.schoolId || null,
        classes: Array.isArray(c.classIds) ? c.classIds.slice() : [],
        created: new Date().toISOString(),
        salt: creds.salt, pass: creds.pass
      };
      users.push(u);
      c.used = true; c.usedBy = u.id; c.usedAt = u.created;
      open({ userId: u.id, login: u.login, role: u.role, schoolId: u.schoolId, name: u.name });
      return { ok: true, user: u };
    });
  }

  window.Auth = {
    session: session,
    login: login,
    registerByCode: registerByCode,
    logout: logout,
    newPass: newPass,
    checkPass: checkPass,
    uid: uid
  };
})();
