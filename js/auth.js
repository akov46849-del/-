/* Auth — проверка входа для статического сайта (GitHub Pages).
   Демо-доступ: admin / admin. Сессия хранится в sessionStorage вкладки. */
(function () {
  'use strict';

  var SESSION_KEY = 'eDiary_session';
  var USERS = [
    { login: 'admin', password: 'admin', name: 'Администратор' }
  ];

  function current() {
    try {
      var s = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return s && s.login ? s : null;
    } catch (e) {
      return null;
    }
  }

  window.Auth = {
    users: USERS,

    /* Текущая сессия или null */
    current: current,

    /* Вход: true — успех, false — неверные данные */
    login: function (login, password) {
      login = String(login || '').trim();
      password = String(password || '');
      var u = null;
      for (var i = 0; i < USERS.length; i++) {
        if (USERS[i].login === login && USERS[i].password === password) {
          u = USERS[i];
          break;
        }
      }
      if (!u) return false;
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify({
          login: u.login, name: u.name, ts: Date.now()
        }));
      } catch (e) {}
      return true;
    },

    /* Выход */
    logout: function () {
      try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
    },

    /* Гард для защищённых страниц: редирект на вход, если сессии нет */
    require: function () {
      if (!current()) location.replace('login.html');
      return current();
    }
  };
})();
