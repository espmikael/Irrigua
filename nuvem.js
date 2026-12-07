/* Irrigua — conta, sincronização e lembretes.
   Usa o mesmo projeto do Supabase do TreinoHoje (mesmo login), em tabelas próprias (irrigua*).
   Sem entrar, tudo continua funcionando só neste aparelho. */
(function () {
  'use strict';
  var NUVEM = {
    url: 'https://lkajsfiwwwxacmwixkat.supabase.co',
    chave: 'sb_publishable_zQF8QmCnZyHrmGcqWuGwcw_nNrdvTf1',   // chave pública: quem protege os dados é o login + as regras das tabelas
    tabela: 'irrigua',
    bucket: 'irrigua',
    site: 'https://espmikael.github.io/Irrigua/',
    vapid: 'BH6BFpej2TepUwzehEbYwZ7PcQnd9y8A4JUMBbNYyeqSzH90TVfUmVdV0oj5JzcqTxbTLrknxsqqq0gchjcWaFY'
  };
  var A = window.IRRIGUA;                       // ponte com o app (index.html)
  if (!A) return;
  var NKEY = 'irrigua.nuvem.v1';
  var SO_AQUI = ['installHide', 'backupSnooze'];  // ajustes que valem só para este aparelho
  var LEMBRETES = {
    manha: { titulo: 'Resumo da manhã', sub: 'Quais plantas estão com sede hoje. Só chega se alguma precisar.', hora: '08:00', on: true },
    reforco: { titulo: 'Reforço no fim do dia', sub: 'Só para as que ainda faltam regar.', hora: '18:00', on: true },
    semana: { titulo: 'A semana do jardim', sub: 'No domingo: quantas regas e quem pediu mais água.', hora: '20:00', on: false }
  };

  var nv = (function () { try { return JSON.parse(localStorage.getItem(NKEY)) || {}; } catch (e) { return {}; } })();
  var estado = nv.sessao ? 'ok' : 'fora';        // fora | ok | enviando | offline | erro | expirada
  var form = false, modo = 'entrar', email = '', erro = '', timer = null, rodando = false, aplicando = false, pendente = false;
  var pushMsg = '';
  function salvarNv() { try { localStorage.setItem(NKEY, JSON.stringify(nv)); } catch (e) {} }
  function logado() { return !!(nv.sessao && nv.sessao.refresh_token); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  window.nuvemLogado = logado;

  // ---------- chamado pelo app a cada mudança ----------
  window.nuvemMudou = function () {
    if (aplicando) return;
    nv.mod = Date.now(); salvarNv();
    if (!logado()) return;
    clearTimeout(timer); timer = setTimeout(sincronizar, 1200);   // curto: no iPhone o envio ao minimizar pode ser cortado
  };

  function req(caminho, opc, comToken) {
    opc = opc || {};
    var h = { apikey: NUVEM.chave };
    if (!(opc.body instanceof Blob)) h['Content-Type'] = 'application/json';
    Object.keys(opc.headers || {}).forEach(function (k) { h[k] = opc.headers[k]; });
    if (comToken !== false && nv.sessao) h.Authorization = 'Bearer ' + nv.sessao.access_token;
    return fetch(NUVEM.url + caminho, { method: opc.method || 'GET', body: opc.body, headers: h, cache: 'no-store' }).then(function (r) {
      return r.text().then(function (t) { var c = null; try { c = t ? JSON.parse(t) : null; } catch (e) {} return { ok: r.ok, status: r.status, corpo: c }; });
    });
  }
  function guardarSessao(c) {
    nv.sessao = { access_token: c.access_token, refresh_token: c.refresh_token, expira: Date.now() + (c.expires_in || 3600) * 1000, email: c.user && c.user.email, id: c.user && c.user.id };
    salvarNv();
  }
  function token() {
    if (!logado()) return Promise.resolve(false);
    if (Date.now() < nv.sessao.expira - 60e3) return Promise.resolve(true);
    return req('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: nv.sessao.refresh_token }) }, false).then(function (r) {
      if (r.ok && r.corpo && r.corpo.access_token) { guardarSessao(r.corpo); return true; }
      if (r.status >= 400 && r.status < 500) { estado = 'expirada'; return false; }
      throw new Error('rede');
    });
  }
  function msgErro(r) { return ((r.corpo && (r.corpo.error_description || r.corpo.msg || r.corpo.message || r.corpo.error_code)) || '') + ' ' + r.status; }

  // ---------- entrar, criar conta, sair ----------
  function entrar(em, senha) {
    erro = ''; email = em;
    return req('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email: em, password: senha }) }, false).then(function (r) {
      if (!r.ok) {
        var m = msgErro(r);
        erro = /not.?confirmed/i.test(m) ? 'Confirme o e-mail da conta (pelo link que chegou) e depois entre aqui.'
          : /invalid|credentials/i.test(m) ? 'E-mail ou senha incorretos. A conta é a mesma do TreinoHoje; se o navegador preencheu outra senha, use "Receber link de acesso".'
          : /429|rate/i.test(m) ? 'Muitas tentativas. Espere um pouco.' : 'Não deu para entrar agora. Tente de novo em instantes.';
        tela(); return;
      }
      guardarSessao(r.corpo); nv.sinc = 0; nv.nuvemEm = null; salvarNv();
      form = false; modo = 'entrar'; estado = 'enviando'; tela();
      return sincronizar(true).then(function () { prepararAjustes(); A.refresh(); A.toast('Conectado à sua conta'); });
    }).catch(function () { erro = 'Sem conexão agora. Tente de novo mais tarde.'; tela(); });
  }
  function criar(em, senha) {
    erro = ''; email = em;
    if (senha.length < 6) { erro = 'Use uma senha com pelo menos 6 caracteres.'; tela(); return; }
    return req('/auth/v1/signup?redirect_to=' + encodeURIComponent(NUVEM.site), { method: 'POST', body: JSON.stringify({ email: em, password: senha }) }, false).then(function (r) {
      if (!r.ok) {
        var m = msgErro(r);
        erro = /already|registered|exists/i.test(m) ? 'Esse e-mail já tem conta. Use "Entrar".'
          : /429|rate/i.test(m) ? 'Muitas tentativas. Espere um pouco.' : 'Não deu para criar a conta agora.';
        tela(); return;
      }
      if (r.corpo && r.corpo.access_token) return entrar(em, senha);
      modo = 'entrar'; tela(); A.toast('Conta criada. Confirme pelo link no seu e-mail e depois entre aqui.');
    }).catch(function () { erro = 'Sem conexão agora. Tente de novo mais tarde.'; tela(); });
  }
  function esqueci(em) {
    erro = '';
    if (!em) { erro = 'Digite seu e-mail acima e toque em "Esqueci a senha" de novo.'; tela(); return; }
    email = em;
    req('/auth/v1/recover?redirect_to=' + encodeURIComponent(NUVEM.site), { method: 'POST', body: JSON.stringify({ email: em }) }, false)
      .then(function () { A.toast('Se esse e-mail tiver conta, chega um link para criar uma senha nova'); })
      .catch(function () { erro = 'Sem conexão agora.'; tela(); });
  }
  // entrar sem senha: link de acesso por e-mail (só para quem já tem conta)
  function linkAcesso(em) {
    erro = '';
    if (!em) { erro = 'Digite seu e-mail acima e toque em "Receber link de acesso" de novo.'; tela(); return; }
    email = em;
    req('/auth/v1/otp?redirect_to=' + encodeURIComponent(NUVEM.site), { method: 'POST', body: JSON.stringify({ email: em, create_user: false }) }, false).then(function (r) {
      if (r.ok) { A.toast('Link enviado para ' + em + '. Abra o e-mail neste computador.'); return; }
      var m = msgErro(r);
      erro = /429|rate|seconds/i.test(m) ? 'Muitos pedidos. Espere um minuto antes de pedir outro link.'
        : /not.?found|signups? not allowed|user/i.test(m) ? 'Não achei conta com esse e-mail. Use o mesmo e-mail do TreinoHoje.' : 'Não deu para mandar o link agora.';
      tela();
    }).catch(function () { erro = 'Sem conexão agora.'; tela(); });
  }
  function sair() {
    if (!confirm('Sair da conta? Seu jardim continua neste aparelho, e os lembretes param de chegar aqui.')) return;
    var t = nv.sessao && nv.sessao.access_token, ep = nv.pushEndpoint;
    var fim = function () {
      if (t) fetch(NUVEM.url + '/auth/v1/logout', { method: 'POST', headers: { apikey: NUVEM.chave, Authorization: 'Bearer ' + t } }).catch(function () {});
      nv = { mod: nv.mod }; salvarNv(); estado = 'fora'; tela(); A.refresh();
    };
    if (ep && t) req('/rest/v1/irrigua_push?endpoint=eq.' + encodeURIComponent(ep), { method: 'DELETE' }).then(fim, fim); else fim();
  }

  // ---------- sincronização ----------
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function semLocais(d) {
    var o = clone(d);
    if (o.settings) SO_AQUI.forEach(function (k) { delete o.settings[k]; });
    (o.plants || []).forEach(function (p) { p._nome = A.nameOf(p); });   // o servidor usa o nome nos avisos
    return o;
  }
  function assinatura() { var s = JSON.stringify(semLocais(A.db())), h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return s.length + ':' + h; }
  function juntarPlanta(a, b) {        // a vence nos campos; as regas dos dois lados se somam
    var r = clone(a);
    if ((b.last || '') > (a.last || '')) { r.last = b.last; delete r.snooze; }
    var h = {};
    (b.history || []).concat(a.history || []).forEach(function (x) { if (x && x.d) h[x.d] = Object.assign({}, h[x.d] || {}, x); });
    r.history = Object.keys(h).sort().map(function (k) { return h[k]; }).slice(-60);
    return r;
  }
  function mesclar(L, R, localVence) {
    var base = clone(localVence ? L : R), outro = localVence ? R : L;
    var apagados = [];
    (L.apagados || []).concat(R.apagados || []).forEach(function (id) { if (apagados.indexOf(id) < 0) apagados.push(id); });
    apagados = apagados.slice(-300);
    var porId = {};
    (outro.plants || []).forEach(function (p) { porId[p.id] = p; });
    var plantas = (base.plants || []).map(function (p) { var o = porId[p.id]; delete porId[p.id]; return o ? juntarPlanta(p, o) : p; });
    (outro.plants || []).forEach(function (p) { if (porId[p.id]) plantas.push(clone(p)); });
    base.plants = plantas.filter(function (p) { return apagados.indexOf(p.id) < 0; });
    base.apagados = apagados;
    return base;
  }
  function aplicar(dados) {
    var atual = A.db(), novo = clone(dados);
    if (!novo.settings) novo.settings = {};
    SO_AQUI.forEach(function (k) { if (atual.settings && atual.settings[k] !== undefined) novo.settings[k] = atual.settings[k]; });
    (novo.plants || []).forEach(function (p) { delete p._nome; });
    if (!Array.isArray(novo.plants)) novo.plants = [];
    aplicando = true;
    try { A.aplicar(novo); } finally { aplicando = false; }
  }
  // fotos tiradas no aparelho sobem para o armazenamento; no jardim fica só o link
  function subirFotos() {
    var d = A.db(), fila = (d.plants || []).filter(function (p) { return p.photo && /^data:image\//.test(p.photo); });
    if (!fila.length) return Promise.resolve();
    return fila.reduce(function (pr, p) {
      return pr.then(function () {
        var m = p.photo.match(/^data:(image\/[a-z]+);base64,(.*)$/); if (!m) return;
        var bin = atob(m[2]), u8 = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        var ext = m[1] === 'image/png' ? 'png' : (m[1] === 'image/webp' ? 'webp' : 'jpg');
        var caminho = nv.sessao.id + '/' + p.id + '-' + Date.now().toString(36) + '.' + ext;
        return req('/storage/v1/object/' + NUVEM.bucket + '/' + caminho, { method: 'POST', body: new Blob([u8], { type: m[1] }), headers: { 'Content-Type': m[1], 'x-upsert': 'true' } }).then(function (r) {
          if (!r.ok) return;
          var atual = A.db().plants.filter(function (x) { return x.id === p.id; })[0];
          if (atual && atual.photo === p.photo) { atual.photo = NUVEM.url + '/storage/v1/object/public/' + NUVEM.bucket + '/' + caminho; aplicando = true; try { A.salvarLocal(); } finally { aplicando = false; } }
        });
      });
    }, Promise.resolve());
  }
  function enviar() {
    return subirFotos().then(function () {
      var atualizado = new Date().toISOString();
      return req('/rest/v1/' + NUVEM.tabela + '?on_conflict=user_id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ user_id: nv.sessao.id, dados: semLocais(A.db()), atualizado: atualizado })
      }).then(function (r) {
        if (!r.ok) throw Object.assign(new Error('envio'), { status: r.status });
        nv.nuvemEm = atualizado; nv.enviado = assinatura();
      });
    });
  }
  function sincronizar(forcar) {
    if (!logado() || rodando) return Promise.resolve();
    if (!navigator.onLine) { estado = 'offline'; tela(); return Promise.resolve(); }
    rodando = true; var antes = estado; estado = 'enviando'; if (forcar || antes !== 'ok') tela();
    var sel = '/rest/v1/' + NUVEM.tabela + '?select=dados,atualizado&user_id=eq.' + nv.sessao.id;
    return token().then(function (ok) {
      if (!ok) return 'parou';
      return req(sel).then(function (r) {
        if (r.status === 401) { nv.sessao.expira = 0; return token().then(function () { return req(sel); }); }
        return r;
      }).then(function (r) {
        if (!r.ok) throw Object.assign(new Error('leitura'), { status: r.status });
        var remoto = Array.isArray(r.corpo) && r.corpo[0];
        var db = A.db(), temLocal = (db.plants || []).length > 0;
        var localMudou = nv.sinc ? (nv.mod || 0) > nv.sinc && assinatura() !== nv.enviado : temLocal;
        var remotoMudou = remoto && (!nv.nuvemEm || new Date(remoto.atualizado) > new Date(nv.nuvemEm));
        if (!remoto) return enviar();
        if (remotoMudou && !localMudou) { aplicar(remoto.dados); nv.nuvemEm = remoto.atualizado; nv.enviado = assinatura(); return; }
        if (remotoMudou && localMudou) {
          var localVence = !nv.sinc || (nv.mod || 0) > new Date(remoto.atualizado).getTime();
          aplicar(mesclar(A.db(), remoto.dados, localVence)); return enviar();
        }
        if (localMudou) return enviar();
      }).then(function (res) {
        if (res === 'parou') return;
        nv.sinc = Date.now(); salvarNv(); estado = 'ok'; pendente = false;
        garantirPush();
      });
    }).catch(function () {
      estado = navigator.onLine ? 'erro' : 'offline';
    }).then(function () { rodando = false; tela(); });
  }

  // ---------- lembretes (Web Push) ----------
  function ehIOS() { return /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function instalado() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function pushEstado() {
    var temApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (ehIOS() && !instalado()) return 'ios-instalar';
    if (!temApi) return 'sem-suporte';
    if (Notification.permission === 'denied') return 'negado';
    if (Notification.permission === 'granted' && nv.pushEndpoint) return 'ativo';
    return 'inativo';
  }
  window.nuvemPushAtivo = function () { return logado() && pushEstado() === 'ativo'; };
  function b64u8(s) { var p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function aparelho() { var ua = navigator.userAgent; return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Navegador'; }
  function prepararAjustes() {
    var st = A.db().settings || (A.db().settings = {});
    var mudou = false;
    try { var tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz && st.tz !== tz) { st.tz = tz; mudou = true; } } catch (e) {}
    if (!st.notif) { st.notif = {}; Object.keys(LEMBRETES).forEach(function (k) { st.notif[k] = { on: LEMBRETES[k].on, hora: LEMBRETES[k].hora }; }); mudou = true; }
    if (mudou) A.salvar();
  }
  function registrarAssinatura(sub) {
    var j = sub.toJSON();
    return token().then(function () {
      return req('/rest/v1/irrigua_push?on_conflict=endpoint', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ endpoint: j.endpoint, user_id: nv.sessao.id, sub: j, aparelho: aparelho() })
      });
    }).then(function (r) {
      if (!r.ok) throw new Error('assinatura ' + r.status);
      nv.pushEndpoint = j.endpoint; nv.pushEm = Date.now(); salvarNv();
    });
  }
  function ativarPush() {
    pushMsg = '';
    if (!logado()) return;
    Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') { pushMsg = 'Sem a permissão de notificações o aviso não chega. Dá para liberar nos ajustes do aparelho.'; tela(); return; }
      return navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (s) { return s || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u8(NUVEM.vapid) }); });
      }).then(function (sub) {
        prepararAjustes();
        return registrarAssinatura(sub);
      }).then(function () {
        tela(); A.refresh(); testarPush(true);
      });
    }).catch(function () { pushMsg = 'Não deu para ativar agora. Confira a internet e tente de novo.'; tela(); });
  }
  function testarPush(silencioso) {
    token().then(function () {
      return fetch(NUVEM.url + '/functions/v1/irrigua-avisos', { method: 'POST', headers: { apikey: NUVEM.chave, Authorization: 'Bearer ' + nv.sessao.access_token, 'Content-Type': 'application/json' }, body: '{"acao":"teste"}' });
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!silencioso || !j.aparelhos) A.toast(j.aparelhos ? 'Aviso de teste enviado' : 'O aviso de teste não chegou a nenhum aparelho');
    }).catch(function () { if (!silencioso) A.toast('Não deu para mandar o teste agora'); });
  }
  // a assinatura pode mudar (o iPhone renova às vezes): confere uma vez por dia
  function garantirPush() {
    if (!logado() || !nv.pushEndpoint || Date.now() - (nv.pushEm || 0) < 864e5) return;
    if (!('serviceWorker' in navigator) || Notification.permission !== 'granted') return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      if (s) return registrarAssinatura(s);
      nv.pushEndpoint = null; salvarNv(); tela();
    }).catch(function () {});
  }

  // ---------- telas (dentro de Ajustes) ----------
  function quando(t) {
    if (!t) return 'ainda não';
    var min = Math.round((Date.now() - t) / 60e3);
    if (min < 1) return 'agora';
    if (min < 60) return 'há ' + min + ' min';
    var d = new Date(t);
    return d.toDateString() === new Date().toDateString() ? 'hoje às ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  window.blocoNuvem = function () {
    if (!logado() && estado !== 'expirada') {
      return '<div id="nuvem-box" class="field"><span class="lbl">Conta</span>' +
        '<p class="hint" style="margin:0">Entre com o mesmo e-mail e senha do TreinoHoje para ver o jardim igual no celular e no computador e receber os lembretes. Sem entrar, tudo continua funcionando só neste aparelho.</p>' +
        (form ? '<form class="nform" data-nuvem-form="' + modo + '">' +
          '<label class="nf"><span class="lbl">E-mail</span><input type="email" name="email" autocomplete="username" inputmode="email" value="' + esc(email) + '" required></label>' +
          '<label class="nf"><span class="lbl">Senha' + (modo === 'criar' ? ' (mínimo 6 caracteres)' : '') + '</span><input type="password" name="senha" autocomplete="' + (modo === 'criar' ? 'new-password' : 'current-password') + '" required></label>' +
          (erro ? '<p class="err" role="alert" style="margin:0">' + esc(erro) + '</p>' : '') +
          '<div class="row" style="justify-content:flex-start"><button type="submit" class="btn now">' + (modo === 'criar' ? 'Criar conta' : 'Entrar') + '</button><button type="button" class="btn plan" data-nuvem="cancelar">Cancelar</button></div>' +
          '<p class="hint" style="margin:0">' + (modo === 'criar' ? 'Já tem conta? <button type="button" class="lnk" data-nuvem="modo-entrar">Entrar</button>' : '<button type="button" class="lnk" data-nuvem="link">Receber link de acesso por e-mail</button> · <button type="button" class="lnk" data-nuvem="esqueci">Esqueci a senha</button> · <button type="button" class="lnk" data-nuvem="modo-criar">Criar conta</button>') + '</p>' +
          '</form>' : '<div class="row" style="justify-content:flex-start"><button type="button" class="btn now" data-nuvem="abrir">Entrar</button></div>') +
        '</div>';
    }
    var st = { ok: ['st-ok', 'Sincronizado'], enviando: ['', 'Sincronizando…'], offline: ['', 'Sem internet'], erro: ['st-late', 'Nuvem indisponível'], expirada: ['st-late', 'Entre de novo'] }[estado] || ['', ''];
    var aviso = estado === 'offline' ? 'Sem internet agora. O jardim fica salvo aqui e sobe sozinho quando a conexão voltar.'
      : estado === 'erro' ? 'Não deu para falar com a nuvem. Seu jardim continua salvo neste aparelho.'
      : estado === 'expirada' ? 'A sessão expirou. Entre de novo para continuar sincronizando.' : '';
    return '<div id="nuvem-box" class="field"><span class="lbl">Conta</span>' +
      '<div class="kv"><span>' + esc((nv.sessao && nv.sessao.email) || '') + '</span><span class="' + st[0] + '">' + st[1] + '</span></div>' +
      '<p class="hint" style="margin:0">Última sincronização: ' + quando(nv.sinc) + '.' + (aviso ? ' ' + aviso : '') + '</p>' +
      '<div class="row" style="justify-content:flex-start">' + (estado === 'expirada' ? '<button type="button" class="btn now" data-nuvem="reentrar">Entrar de novo</button>' : '<button type="button" class="btn plan" data-nuvem="agora">Sincronizar agora</button>') +
      '<button type="button" class="btn plan" data-nuvem="sair">Sair</button></div>' + blocoLembretes() + '</div>';
  };
  function blocoLembretes() {
    var st = A.db().settings || {}, n = st.notif || {};
    var pe = pushEstado();
    var topo = pe === 'ativo' ? '<div class="kv"><span>Neste aparelho</span><span class="st-ok">Ativos</span></div>'
      : pe === 'ios-instalar' ? '<p class="hint" style="margin:0">No iPhone, os lembretes só funcionam com a Irrigua instalada na tela inicial. <button type="button" class="lnk" data-install>Como instalar</button></p>'
      : pe === 'sem-suporte' ? '<p class="hint" style="margin:0">Este navegador não recebe notificações. Os horários abaixo valem para os outros aparelhos da sua conta.</p>'
      : pe === 'negado' ? '<p class="hint" style="margin:0">As notificações estão bloqueadas para a Irrigua neste aparelho. Libere nos ajustes do sistema e volte aqui.</p>'
      : '<div class="row" style="justify-content:flex-start"><button type="button" class="btn now" data-nuvem="push">Ativar lembretes neste aparelho</button></div>';
    var linhas = Object.keys(LEMBRETES).map(function (k) {
      var L = LEMBRETES[k], c = n[k] || {}, on = c.on !== undefined ? !!c.on : L.on, hora = c.hora || L.hora;
      return '<div class="lemb' + (on ? '' : ' off') + '"><div class="t"><b>' + L.titulo + '</b><span>' + L.sub + '</span></div>' +
        '<label class="sr" for="lh-' + k + '">Horário: ' + L.titulo + '</label><input id="lh-' + k + '" type="time" step="900" value="' + esc(hora) + '" data-lemb-hora="' + k + '"' + (on ? '' : ' disabled') + '>' +
        '<button class="tg" type="button" data-lemb-tg="' + k + '" aria-pressed="' + on + '" aria-label="' + L.titulo + '"></button></div>';
    }).join('');
    return '<div class="lembs"><span class="lbl">Lembretes</span>' + topo + (pushMsg ? '<p class="err" role="alert" style="margin:0">' + esc(pushMsg) + '</p>' : '') + linhas +
      (pe === 'ativo' ? '<div class="row" style="justify-content:flex-start"><button type="button" class="btn plan" data-nuvem="teste">Mandar um aviso de teste</button></div>' : '') + '</div>';
  }
  function tela() {
    if (window.atualizarNuvemRodape) atualizarNuvemRodape();
    var box = document.getElementById('nuvem-box');
    var ae = document.activeElement, digitando = box && box.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName);
    if (box && !digitando) {
      var foco = box.contains(ae) && ae.getAttribute && (ae.getAttribute('data-nuvem') || ae.getAttribute('data-lemb-tg'));
      box.outerHTML = window.blocoNuvem();
      var alvo = foco && (document.querySelector('[data-nuvem="' + foco + '"]') || document.querySelector('[data-lemb-tg="' + foco + '"]'));
      if (alvo) alvo.focus();
    }
  }
  window.nuvemTexto = function () { return logado() ? 'salvo neste aparelho e na sua conta' : 'seus dados ficam salvos só neste aparelho'; };

  // ---------- eventos ----------
  document.addEventListener('click', function (e) {
    var tg = e.target.closest('[data-lemb-tg]');
    if (tg) {
      var k = tg.getAttribute('data-lemb-tg'), st = A.db().settings || (A.db().settings = {});
      st.notif = st.notif || {};
      var cur = st.notif[k] || { on: LEMBRETES[k].on, hora: LEMBRETES[k].hora };
      st.notif[k] = { on: !cur.on, hora: cur.hora || LEMBRETES[k].hora };
      A.salvar(); tela(); return;
    }
    var b = e.target.closest('[data-nuvem]'); if (!b) return;
    var a = b.getAttribute('data-nuvem'), f = document.querySelector('[data-nuvem-form]');
    if (a === 'abrir') { form = true; erro = ''; tela(); setTimeout(function () { var i = document.querySelector('[data-nuvem-form] input'); if (i) i.focus(); }, 0); }
    if (a === 'cancelar') { form = false; erro = ''; modo = 'entrar'; tela(); }
    if (a === 'esqueci') esqueci(f ? f.email.value.trim() : '');
    if (a === 'link') linkAcesso(f ? f.email.value.trim() : '');
    if (a === 'modo-criar' || a === 'modo-entrar') { if (f) email = f.email.value.trim(); modo = a === 'modo-criar' ? 'criar' : 'entrar'; erro = ''; tela(); }
    if (a === 'agora') sincronizar(true);
    if (a === 'sair') sair();
    if (a === 'push') ativarPush();
    if (a === 'teste') testarPush(false);
    if (a === 'reentrar') { email = (nv.sessao && nv.sessao.email) || email; nv = { mod: nv.mod, sinc: nv.sinc, nuvemEm: nv.nuvemEm }; salvarNv(); estado = 'fora'; form = true; modo = 'entrar'; tela(); }
  });
  document.addEventListener('change', function (e) {
    var h = e.target.closest('[data-lemb-hora]'); if (!h || !h.value) return;
    var k = h.getAttribute('data-lemb-hora'), st = A.db().settings || (A.db().settings = {});
    st.notif = st.notif || {};
    var cur = st.notif[k] || { on: LEMBRETES[k].on };
    st.notif[k] = { on: cur.on !== undefined ? cur.on : LEMBRETES[k].on, hora: h.value };
    A.salvar();
    A.toast(LEMBRETES[k].titulo + ': às ' + h.value);
  });
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('[data-nuvem-form]'); if (!f) return;
    e.preventDefault();
    var em = f.email.value.trim(), senha = f.senha.value;
    if (!em || !senha) return;
    f.querySelector('[type=submit]').disabled = true;
    if (f.getAttribute('data-nuvem-form') === 'criar') criar(em, senha); else entrar(em, senha);
  });

  // links dos e-mails (confirmar conta, senha nova): o Supabase volta com a sessão no endereço
  function voltaDoEmail() {
    var h = new URLSearchParams(location.hash.slice(1));
    if (!h.get('access_token') && !h.get('error')) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (h.get('error')) { A.toast('Esse link não funcionou. Peça outro e-mail.'); return; }
    var tok = h.get('access_token');
    fetch(NUVEM.url + '/auth/v1/user', { headers: { apikey: NUVEM.chave, Authorization: 'Bearer ' + tok } }).then(function (r) { return r.json(); }).then(function (u) {
      if (!u || !u.id) throw new Error('usuario');
      guardarSessao({ access_token: tok, refresh_token: h.get('refresh_token'), expires_in: +h.get('expires_in') || 3600, user: u });
      nv.sinc = 0; nv.nuvemEm = null; salvarNv();
      A.toast(h.get('type') === 'recovery' ? 'Entrou pelo link. Troque a senha no TreinoHoje, se quiser.' : 'E-mail confirmado: você já está conectado');
      return sincronizar(true);
    }).catch(function () { A.toast('Não deu para entrar pelo link. Entre com e-mail e senha.'); });
  }
  voltaDoEmail();
  window.addEventListener('online', function () { sincronizar(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && timer) { clearTimeout(timer); timer = null; pendente = true; sincronizar(); }
    if (document.visibilityState === 'visible' && (pendente || Date.now() - (nv.sinc || 0) > 60e3)) sincronizar();
  });
  tela();
  if (logado()) { A.refresh(); setTimeout(sincronizar, 600); }
})();
