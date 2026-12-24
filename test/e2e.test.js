/* Смоук/e2e-тест интерфейса на jsdom.
   Запуск:  npm install --no-save jsdom && node test/e2e.test.js
   Тестирует mock-режим (без сети): вход, регистрация по коду, панель
   суперадмина/директора/учителя, автонастройку, оценки и права ролей. */
'use strict';
const { JSDOM, VirtualConsole } = require('jsdom');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;

let fails = 0;
const t = (name, cond, extra) => {
  console.log((cond ? '✓ ' : '✗ ') + name + (cond || extra === undefined ? '' : ' → ' + extra));
  if (!cond) fails++;
};

function waitFor(fn, timeout = 6000, step = 40) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      let v;
      try { v = fn(); } catch (e) {}
      if (v) return resolve(v);
      if (Date.now() - t0 > timeout) return reject(new Error('waitFor timeout'));
      setTimeout(poll, step);
    })();
  });
}

const pageErrors = [];
function makeVC() {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    const msg = String(e && e.message || e);
    if (msg.includes('Not implemented: navigation')) return; /* jsdom не умеет переходить по ссылкам */
    pageErrors.push(msg);
  });
  vc.on('error', (...a) => pageErrors.push(a.join(' ')));
  return vc;
}

async function open(urlPath, seed) {
  return JSDOM.fromURL(BASE + urlPath, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    virtualConsole: makeVC(),
    beforeParse(window) {
      window.confirm = () => true;
      window.alert = () => {};
      window.print = () => {};
      window.scrollTo = () => {};
      window.URL.createObjectURL = () => 'blob:test';
      if (seed) seed(window);
    }
  });
}

const setSession = (window, s) => window.sessionStorage.setItem('eDiary_session', JSON.stringify(s));
const setDb = (window, db) => window.localStorage.setItem('eDiary_db_mock', JSON.stringify(db));
const getDb = window => JSON.parse(window.localStorage.getItem('eDiary_db_mock') || 'null');
const submit = (window, form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

function emptyDb() {
  return { version: 2, users: [], schools: [], inviteCodes: [], classes: [], subjects: [], students: [], types: [], grades: [], columns: [], settings: {} };
}

async function makeUser(login, pass, extra) {
  const dom = await open('/login.html'); /* подключает js/auth.js */
  await waitFor(() => dom.window.Auth && dom.window.Auth.newPass);
  const creds = await dom.window.Auth.newPass(pass);
  dom.window.close();
  return Object.assign({
    id: 'u_' + login, login, name: extra && extra.name || login,
    salt: creds.salt, pass: creds.pass, created: new Date().toISOString()
  }, extra || {}, { login });
}

async function main() {
  /* ---------- S1: главная ---------- */
  let dom = await open('/index.html');
  await waitFor(() => dom.window.document.querySelector('a[href="login.html"]'));
  t('S1: главная — кнопка «Войти»', !!dom.window.document.querySelector('.hero a[href="login.html"]'));
  t('S1: главная — кнопка «Ввести код»', !!dom.window.document.querySelector('.hero a[href="code.html"]'));
  dom.window.close();

  /* ---------- S2: вход ---------- */
  dom = await open('/login.html');
  await waitFor(() => dom.window.document.getElementById('loginForm'));
  dom.window.document.getElementById('login').value = 'admin';
  dom.window.document.getElementById('password').value = 'wrong';
  submit(dom.window, dom.window.document.getElementById('loginForm'));
  await waitFor(() => !dom.window.document.getElementById('err').hidden);
  t('S2: неверный пароль — ошибка', true);
  dom.window.document.getElementById('password').value = 'admin';
  submit(dom.window, dom.window.document.getElementById('loginForm'));
  await waitFor(() => dom.window.sessionStorage.getItem('eDiary_session'));
  const ses = JSON.parse(dom.window.sessionStorage.getItem('eDiary_session'));
  t('S2: admin/admin — сессия суперадмина', ses.role === 'admin' && ses.login === 'admin');
  dom.window.close();

  /* ---------- S3: регистрация по коду ---------- */
  const db3 = emptyDb();
  db3.schools.push({ id: 's1', name: 'Школа №1', year: '2026/2027', weighted: true });
  db3.inviteCodes.push({ code: 'DIRECT99', role: 'director', schoolId: 's1', classIds: [], used: false });
  dom = await open('/code.html', w => setDb(w, db3));
  await waitFor(() => dom.window.document.getElementById('codeForm'));
  dom.window.document.getElementById('code').value = 'direct99';
  submit(dom.window, dom.window.document.getElementById('codeForm'));
  await waitFor(() => !dom.window.document.getElementById('regForm').hidden);
  t('S3: код принят, показан роль и школа', /Директор/.test(dom.window.document.getElementById('regInfo').textContent) && /Школа №1/.test(dom.window.document.getElementById('regInfo').textContent));
  dom.window.document.getElementById('rname').value = 'Иванов Иван Иванович';
  dom.window.document.getElementById('rlogin').value = 'director1';
  dom.window.document.getElementById('rpass').value = 'pass1234';
  dom.window.document.getElementById('rpass2').value = 'pass1234';
  submit(dom.window, dom.window.document.getElementById('regForm'));
  await waitFor(() => dom.window.sessionStorage.getItem('eDiary_session'));
  const ses3 = JSON.parse(dom.window.sessionStorage.getItem('eDiary_session'));
  t('S3: аккаунт директора создан', ses3.role === 'director' && ses3.login === 'director1');
  const db3b = getDb(dom.window);
  t('S3: код помечен использованным', db3b.inviteCodes[0].used === true);
  t('S3: пароль не хранится открытым', db3b.users[0].pass.startsWith('fnv:') || db3b.users[0].pass.startsWith('sha256:'));
  dom.window.close();

  /* повторное использование кода */
  dom = await open('/code.html', w => setDb(w, db3b));
  await waitFor(() => dom.window.document.getElementById('codeForm'));
  dom.window.document.getElementById('code').value = 'DIRECT99';
  submit(dom.window, dom.window.document.getElementById('codeForm'));
  await waitFor(() => !dom.window.document.getElementById('codeErr').hidden);
  t('S3: использованный код отклонён', /уже использован/.test(dom.window.document.getElementById('codeErr').textContent));
  dom.window.close();

  /* ---------- S4: панель суперадмина ---------- */
  dom = await open('/app.html', w => {
    setSession(w, { userId: '__admin__', login: 'admin', role: 'admin', name: 'Администратор' });
    setDb(w, emptyDb());
  });
  await waitFor(() => dom.window.document.getElementById('boot').style.display === 'none');
  t('S4: панель админа открылась', !!dom.window.document.querySelector('[data-nav="schools"]'));
  dom.window.document.querySelector('[data-act="createSchool"]').click();
  await waitFor(() => dom.window.document.getElementById('f_name'));
  dom.window.document.getElementById('f_name').value = 'Гимназия №7';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelector('.bigcode'));
  const code4 = dom.window.document.querySelector('.bigcode').textContent.trim();
  t('S4: школа создана, выдан 8-значный код', /^[A-Z0-9]{8}$/.test(code4), code4);
  await waitFor(() => { const d = getDb(dom.window); return d && d.inviteCodes.length === 1; }); /* запись в фоне */
  const db4 = getDb(dom.window);
  t('S4: в базе 1 школа и код директора', db4.schools.length === 1 && db4.inviteCodes.length === 1 && db4.inviteCodes[0].role === 'director');
  t('S4: созданы виды работ по умолчанию', db4.types.length === 7);
  dom.window.document.querySelector('[data-m="cancel"]').click();
  dom.window.document.querySelector('[data-nav="users"]').click();
  t('S4: раздел «Пользователи» пуст', /пока нет/.test(dom.window.document.getElementById('content').textContent));
  dom.window.close();

  /* ---------- S5: директор — автонастройка, ученики, сотрудник, read-only ---------- */
  const director = await makeUser('director1', 'pass1234', { role: 'director', schoolId: 's1', classes: [], name: 'Иванов Иван' });
  const db5 = emptyDb();
  db5.schools.push({ id: 's1', name: 'Школа №1', year: '2026/2027', weighted: true });
  db5.types.push({ id: 't1', schoolId: 's1', name: 'Домашняя работа', short: 'ДР', weight: 1 });
  db5.users.push(director);
  dom = await open('/app.html', w => {
    setSession(w, { userId: director.id, login: 'director1', role: 'director', schoolId: 's1', name: director.name });
    setDb(w, db5);
  });
  await waitFor(() => dom.window.document.getElementById('boot').style.display === 'none');
  await waitFor(() => dom.window.document.querySelector('[data-w="addClass"]'));
  t('S5: директор без классов — автонастройка открылась', true);
  dom.window.document.querySelector('[data-w="addClass"]').click();
  await waitFor(() => dom.window.document.querySelector('.wz-chip'));
  t('S5: класс 9 «А» добавлен в мастер', /9 «А»/.test(dom.window.document.querySelector('.wz-chip').textContent));
  dom.window.document.querySelector('[data-w="next"]').click();
  await waitFor(() => dom.window.document.querySelector('[data-w="finish"]'));
  t('S5: шаг 2 — список предметов', dom.window.document.querySelectorAll('[data-w="sub"]').length === 16);
  dom.window.document.querySelector('[data-w="finish"]').click();
  await waitFor(() => /Ученики/.test(dom.window.document.getElementById('title').textContent));
  await waitFor(() => { const d = getDb(dom.window); return d && d.classes.length === 1 && d.subjects.length === 16; }); /* запись в фоне */
  let db5b = getDb(dom.window);
  t('S5: класс сохранён в базе', db5b.classes.length === 1 && db5b.classes[0].name === '9 «А»');
  t('S5: предметы сохранены в базе', db5b.subjects.length === 16);

  /* добавление ученика */
  dom.window.document.querySelector('[data-act="addStudent"]').click();
  await waitFor(() => dom.window.document.getElementById('f_name'));
  dom.window.document.getElementById('f_name').value = 'Петров Пётр';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => /Петров Пётр/.test(dom.window.document.getElementById('content').textContent));
  t('S5: ученик добавлен', true);
  await waitFor(() => getDb(dom.window).students.length === 1); /* запись в фоне */
  db5b = getDb(dom.window);
  t('S5: ученик привязан к классу', db5b.students.length === 1 && !!db5b.students[0].classId);

  /* ИИ-генерация учеников */
  dom.window.document.querySelector('[data-act="aiStudents"]').click();
  await waitFor(() => dom.window.document.getElementById('aiCount'));
  dom.window.document.getElementById('aiCount').value = '20';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => getDb(dom.window).students.length === 21);
  const gen5 = getDb(dom.window).students.slice(1);
  t('S5: ИИ-ученики — сгенерировано 20', gen5.length === 20);
  t('S5: формат «Фамилия Имя»', gen5.every(s => /^[А-ЯЁ][а-яё]+ [А-ЯЁ][а-яё]+$/.test(s.name)), gen5[0] && gen5[0].name);
  t('S5: микс — есть и мальчики, и девочки',
    gen5.some(s => s.name.split(' ')[0].endsWith('а')) && gen5.some(s => !s.name.split(' ')[0].endsWith('а')));
  t('S5: без дубликатов', new Set(gen5.map(s => s.name)).size === 20);

  /* сотрудник: создание учителя */
  dom.window.document.querySelector('[data-nav="staff"]').click();
  dom.window.document.querySelector('[data-act="createTeacher"]').click();
  await waitFor(() => dom.window.document.getElementById('tName'));
  dom.window.document.getElementById('tName').value = 'Сидорова Мария';
  dom.window.document.getElementById('tLogin').value = 'teacher1';
  dom.window.document.getElementById('tPass').value = 'pass1234';
  dom.window.document.querySelector('.tch').checked = true; /* назначить класс */
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => /Сидорова Мария/.test(dom.window.document.getElementById('content').textContent));
  t('S5: учитель создан и привязан к классу', true);
  await waitFor(() => { const d = getDb(dom.window); return d && d.users.some(u => u.login === 'teacher1'); }); /* запись в фоне */
  db5b = getDb(dom.window);
  t('S5: учитель в базе — роль teacher', db5b.users.some(u => u.role === 'teacher' && u.login === 'teacher1' && u.classes.length === 1));

  /* пригласительный код учителя */
  dom.window.document.querySelector('[data-act="issueTeacherCode"]').click();
  await waitFor(() => dom.window.document.querySelector('[data-m="save"]'));
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelector('.bigcode'));
  const tcode = dom.window.document.querySelector('.bigcode').textContent.trim();
  t('S5: пригласительный код учителя выдан', /^[A-Z0-9]{8}$/.test(tcode), tcode);
  dom.window.document.querySelector('[data-m="cancel"]').click();

  /* журнал директора — только просмотр */
  dom.window.document.querySelector('[data-nav="journal"]').click();
  await waitFor(() => dom.window.document.getElementById('title').textContent === 'Журнал оценок');
  t('S5: журнал директора без кнопок редактирования', !dom.window.document.querySelector('.addg') && !dom.window.document.querySelector('.chip.ed'));
  dom.window.close();

  /* ---------- S6: учитель — оценки ---------- */
  const teacher = await makeUser('teacher1', 'pass1234', { role: 'teacher', schoolId: 's1', classes: ['c1'], name: 'Сидорова Мария' });
  const db6 = emptyDb();
  db6.schools.push({ id: 's1', name: 'Школа №1', year: '2026/2027', weighted: true });
  db6.classes.push({ id: 'c1', schoolId: 's1', number: 9, letter: 'А', name: '9 «А»' });
  db6.subjects.push({ id: 'sub1', schoolId: 's1', name: 'Математика' });
  db6.types.push({ id: 't1', schoolId: 's1', name: 'Домашняя работа', short: 'ДР', weight: 1 });
  db6.students.push({ id: 'st1', classId: 'c1', name: 'Петров Пётр' });
  db6.users.push(teacher);
  dom = await open('/app.html', w => {
    setSession(w, { userId: teacher.id, login: 'teacher1', role: 'teacher', schoolId: 's1', name: teacher.name });
    setDb(w, db6);
  });
  await waitFor(() => dom.window.document.getElementById('boot').style.display === 'none');
  t('S6: панель учителя открылась', !!dom.window.document.querySelector('[data-nav="journal"]'));
  t('S6: учителю доступен дневник и ведомость', !!dom.window.document.querySelector('[data-nav="diary"]') && !!dom.window.document.querySelector('[data-nav="summary"]'));
  t('S6: у нет разделов управления школой', !dom.window.document.querySelector('[data-nav="staff"]') && !dom.window.document.querySelector('[data-nav="classes"]'));

  dom.window.document.querySelector('[data-nav="journal"]').click();
  await waitFor(() => dom.window.document.getElementById('title').textContent === 'Журнал оценок');
  t('S6: журнал без столбцов — подсказка про «＋ Столбец»',
    /Столбец/.test(dom.window.document.getElementById('content').textContent) && !dom.window.document.querySelector('.addg'));
  t('S6: баннер «клеток нет» — понятная подсказка',
    /Клеток для оценок нет/.test(dom.window.document.getElementById('content').textContent));
  t('S6: кнопка «＋ Столбец» вверху журнала', !!dom.window.document.querySelector('[data-act="addColumn"]'));

  /* добавляем первый столбец: дата + вид работы */
  dom.window.document.querySelector('[data-act="addColumn"]').click();
  await waitFor(() => dom.window.document.getElementById('f_date'));
  dom.window.document.getElementById('f_date').value = '2027-01-15';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelector('.addg'));
  t('S6: столбец появился в журнале',
    !!dom.window.document.querySelector('.colh') && dom.window.document.querySelector('.colh').textContent.includes('15.01'));

  /* оценка идёт ровно в этот столбец */
  dom.window.document.querySelector('.addg').click();
  await waitFor(() => dom.window.document.querySelector('.gsel'));
  t('S6: окно оценки открылось', true);
  t('S6: окно оценки предзаполняет дату столбца', dom.window.document.getElementById('f_date').value === '2027-01-15');
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelector('.chip'));
  t('S6: оценка 5 поставлена', dom.window.document.querySelector('.chip').textContent.startsWith('5'));
  t('S6: оценка применена мгновенно — локально, до записи в базу', getDb(dom.window).grades.length === 0);
  await waitFor(() => getDb(dom.window).grades.length === 1); /* фоновая запись */
  let db6b = getDb(dom.window);
  t('S6: оценка в базе — в своём столбце',
    db6b.grades.length === 1 && db6b.grades[0].studentId === 'st1' && db6b.grades[0].value === 5 && db6b.grades[0].date === '2027-01-15');
  const filledTd = Array.from(dom.window.document.querySelectorAll('#content td')).find(td => td.querySelector('.chip'));
  t('S6: «+» остаётся в заполненной ячейке', !!(filledTd && filledTd.querySelector('.addg')));

  /* второй столбец: оценка не смещается на соседнюю дату */
  dom.window.document.querySelector('[data-act="addColumn"]').click();
  await waitFor(() => dom.window.document.getElementById('f_date'));
  dom.window.document.getElementById('f_date').value = '2027-02-20';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 2);
  t('S6: второй столбец добавлен', true);
  t('S6: первая оценка осталась в своём столбце', dom.window.document.querySelectorAll('.chip').length === 1);
  dom.window.document.querySelector('.addg[data-date="2027-02-20"]').click(); /* ячейка второго столбца */
  await waitFor(() => dom.window.document.querySelector('.gsel'));
  t('S6: окно оценки — дата второго столбца', dom.window.document.getElementById('f_date').value === '2027-02-20');
  dom.window.document.querySelector('#modal .v4').click();
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelectorAll('.chip').length === 2);
  t('S6: вторая оценка применена мгновенно — до записи в базу', getDb(dom.window).grades.length === 1);
  await waitFor(() => getDb(dom.window).grades.length === 2); /* фоновая запись */
  db6b = getDb(dom.window);
  t('S6: оценки в разных столбцах — даты не смещаются',
    !!db6b.grades.find(g => g.date === '2027-01-15' && g.value === 5) &&
    !!db6b.grades.find(g => g.date === '2027-02-20' && g.value === 4));
  const chips6 = Array.from(dom.window.document.querySelectorAll('.chip'));
  t('S6: в каждой ячейке своя оценка',
    chips6.length === 2 && chips6.some(c => c.textContent.startsWith('5')) && chips6.some(c => c.textContent.startsWith('4')));

  /* ---------- точка: свежая не влияет на средний, просроченная становится «2•» ---------- */
  const ymd = dt => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  const past2 = ymd(new Date(Date.now() - 2 * 864e5));
  const today6 = ymd(new Date());

  dom.window.document.querySelector('[data-act="addColumn"]').click();
  await waitFor(() => dom.window.document.getElementById('f_date'));
  dom.window.document.getElementById('f_date').value = past2;
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 3);
  dom.window.document.querySelector(`.addg[data-date="${past2}"]`).click(); /* ячейка столбца past2 */
  await waitFor(() => dom.window.document.querySelector('#modal [data-gv="dot"]'));
  t('S6: в окне оценки есть кнопка «•» (точка)', true);
  dom.window.document.querySelector('#modal [data-gv="dot"]').click();
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => Array.from(dom.window.document.querySelectorAll('.chip')).some(c => c.textContent.startsWith('2•')));
  t('S6: точка старше 2 дней показана как «2•»', true);
  t('S6: «2•» идёт в средний балл как двойка (3.67)',
    dom.window.document.querySelector('#content tbody .score').textContent === '3.67');

  dom.window.document.querySelector('[data-act="addColumn"]').click();
  await waitFor(() => dom.window.document.getElementById('f_date'));
  dom.window.document.getElementById('f_date').value = today6;
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 4);
  dom.window.document.querySelector(`.addg[data-date="${today6}"]`).click(); /* ячейка сегодняшнего столбца */
  await waitFor(() => dom.window.document.querySelector('#modal [data-gv="dot"]'));
  dom.window.document.querySelector('#modal [data-gv="dot"]').click();
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => Array.from(dom.window.document.querySelectorAll('.chip')).some(c => c.textContent.startsWith('•')));
  t('S6: свежая точка — «•», в средний балл не идёт (3.67)',
    dom.window.document.querySelector('#content tbody .score').textContent === '3.67');

  /* ---------- двойная оценка ---------- */
  const chip5 = Array.from(dom.window.document.querySelectorAll('.chip')).find(c => c.textContent.startsWith('5'));
  if (chip5) chip5.click();
  await waitFor(() => dom.window.document.getElementById('f_value2en'));
  t('S6: в окне оценки есть «Двойная оценка»', true);
  const v2en = dom.window.document.getElementById('f_value2en');
  v2en.checked = true;
  v2en.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await waitFor(() => !dom.window.document.getElementById('g2sel').hidden);
  dom.window.document.querySelector('#g2sel .v4').click();
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => Array.from(dom.window.document.querySelectorAll('.chip')).some(c => c.textContent.startsWith('5/4')));
  t('S6: двойная оценка отображается «5/4»', true);
  t('S6: двойная оценка идёт в средний двумя баллами (3.75)',
    dom.window.document.querySelector('#content tbody .score').textContent === '3.75');
  await waitFor(() => {
    const d = getDb(dom.window);
    return d && d.grades.filter(g => g.value === 'dot').length === 2 &&
      d.grades.some(g => g.value === 5 && g.value2 === 4);
  });
  t('S6: точка (dot) и двойная оценка (value2) сохранены в базе', true);

  /* ---------- удаление столбцов ---------- */
  dom.window.document.querySelector('[data-act="addColumn"]').click();
  await waitFor(() => dom.window.document.getElementById('f_date'));
  dom.window.document.getElementById('f_date').value = '2027-03-01';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 5);
  t('S6: добавлен пустой столбец для удаления', true);
  const xEmpty = Array.from(dom.window.document.querySelectorAll('.colx')).find(b => b.dataset.date === '2027-03-01');
  if (xEmpty) xEmpty.click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 4);
  t('S6: пустой столбец удаляется', true);

  const xPast = Array.from(dom.window.document.querySelectorAll('.colx')).find(b => b.dataset.date === past2);
  if (xPast) xPast.click();
  await waitFor(() => dom.window.document.querySelectorAll('.colh').length === 3);
  t('S6: столбец с оценкой удаляется (с подтверждением)',
    !Array.from(dom.window.document.querySelectorAll('.chip')).some(c => c.textContent.startsWith('2•')));
  await waitFor(() => {
    const d = getDb(dom.window);
    return d && d.grades.every(g => g.date !== past2);
  });
  t('S6: оценки удалённого столбца убраны из базы', true);

  /* ИИ-ученики у учителя */
  t('S6: кнопка ИИ-ученики в журнале учителя', !!dom.window.document.querySelector('[data-act="aiStudents"]'));
  dom.window.document.querySelector('[data-act="aiStudents"]').click();
  await waitFor(() => dom.window.document.getElementById('aiCount'));
  dom.window.document.getElementById('aiCount').value = '3';
  dom.window.document.querySelector('[data-m="save"]').click();
  await waitFor(() => getDb(dom.window).students.length === 4);
  t('S6: учитель сгенерировал 3 учеников', getDb(dom.window).students.length === 4);
  dom.window.close();

  /* ---------- ошибки выполнения скриптов ---------- */
  t('S7: нет ошибок выполнения на страницах', pageErrors.length === 0, pageErrors.join(' | '));

  console.log(fails ? '\nПРОВАЛЕНО: ' + fails : '\nВСЕ ТЕСТЫ ПРОШЛИ');
  process.exit(fails ? 1 : 0);
}

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
  const p = path.join(ROOT, rel);
  if (!p.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(p);
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'text/plain' });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', async () => {
  try {
    await main();
  } catch (e) {
    console.error('CRASH:', e && e.stack || e);
    if (pageErrors.length) console.error('Ошибки страниц:', pageErrors);
    process.exitCode = 1;
  } finally {
    server.close();
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  }
});
