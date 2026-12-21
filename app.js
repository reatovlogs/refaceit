const $ = s => document.querySelector(s);
const api = (u, b) => fetch(u, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());

function onTelegramAuth(user) { api('/api/auth/telegram', user).then(boot); }

function boot() {
  api('/api/me').then(u => {
    $('#gate').hidden = true;
    $('#me').innerHTML = `${u.username || u.name} • LVL ${u.level} • ELO ${u.elo} • <a href="#" id="out">выйти</a>`;
    $('#out').onclick = e => { e.preventDefault(); api('/api/logout').then(() => location.reload()); };
    if (['owner', 'admin', 'mod'].includes(u.role)) { $('#panelLink').hidden = false; }
    lobby();
  }).catch(() => { $('#gate').hidden = false; });
}

function lobby() {
  $('#cards').innerHTML = ['CS2 5v5', 'CS2 1v1', 'Standoff 5v5'].map(n =>
    `<div class="card"><span class="badge">ONLINE</span><h3>${n}</h3><p style="color:#7c7c85;font-size:13px">Ожидание игроков</p></div>`).join('');
}

document.querySelectorAll('nav a').forEach(a => a.onclick = e => {
  e.preventDefault(); const t = a.dataset.tab;
  ['lobby', 'matches', 'top', 'panel'].forEach(x => $('#' + x).hidden = x !== t);
  ({ lobby, matches: loadMatches, top: loadTop, panel: loadPanel })[t]?.();
});

function loadMatches() {
  api('/api/matches').then(list => $('#mlist').innerHTML =
    list.map(m => `<div class="card"><b>${m.t1}</b> vs <b>${m.t2}</b> — ${m.s1}:${m.s2}
      <span class="badge">${m.status}</span><br><small style="color:#7c7c85">${m.map} · проверил: ${m.checker || '—'}</small></div>`).join(''));
}

function loadTop() {
  api('/api/leaderboard').then(l => $('#top').innerHTML = '<tr><th>#</th><th>Игрок</th><th>Ур.</th><th>ELO</th><th>В/П</th></tr>' +
    l.map((u, i) => `<tr><td>${i + 1}</td><td>${u.username || u.name}</td><td>${Math.floor(u.elo / 150) + 1}</td><td>${u.elo}</td><td>${u.wins}/${u.losses}</td></tr>`).join(''));
}

function loadPanel() {
  api('/api/matches').then(list => $('#mod').innerHTML = list.filter(m => m.status === 'pending').map(m =>
    `<div class="card"><b>${m.t1}</b> vs <b>${m.t2}</b>
     <input id="s1_${m.id}" type="number" value="0" style="width:50px"> :
     <input id="s2_${m.id}" type="number" value="0" style="width:50px">
     <button onclick="check(${m.id},1)">Победил ${m.t1}</button>
     <button onclick="check(${m.id},2)">Победил ${m.t2}</button>
     <button class="gray" onclick="deny(${m.id})">Скинуть</button></div>`).join(''));
  api('/api/users').then(us => $('#users').innerHTML = us.map(u =>
    `<div class="card"><b>${u.username || u.name}</b> — ${u.role}
      <button onclick="role(${u.id},'admin')">Админ</button>
      <button onclick="role(${u.id},'mod')">Модер</button>
      <button class="gray" onclick="ban(${u.id})">Бан</button></div>`).join(''));
}
const check = (id, w) => api(`/api/match/${id}/check`, { winner: w, s1: +document.getElementById('s1_' + id).value, s2: +document.getElementById('s2_' + id).value }).then(loadPanel);
const deny = id => api(`/api/match/${id}/deny`, { note: 'чит/не тот скин' }).then(loadPanel);
const role = (id, r) => api(`/api/user/${id}/role`, { role: r }).then(loadPanel);
const ban = id => api(`/api/user/${id}/ban`).then(loadPanel);

boot();
