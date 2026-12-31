/** @OnlyCurrentDoc
 * Check-in por PIN - CT Gordex - Barão
 * Lê a aba de alunos desta planilha e grava cada presença na aba "Check-ins".
 * Quando o cadastro muda no Gordex Studio, chega ao Drive um arquivo "gordex-checkin-alunos ...";
 * o script lê o mais novo, atualiza a aba de alunos e joga os antigos na lixeira. Não mexe em outros arquivos.
 * A página nunca recebe a lista de alunos, só o primeiro nome de quem digitou o PIN.
 */
var FUSO = 'America/Sao_Paulo';
var AULAS = ['Kickboxing', 'Jiu-Jitsu', 'Personal'];

function doGet() {
  atualizarLista_();
  return HtmlService.createHtmlOutput(PAGINA).setTitle('Check-in | CT Gordex - Barão')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Colunas da aba de alunos (a primeira): id | pin | nome | modalidades | situacao | celular
function registrar(d) {
  var trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try { return registrar_(d || {}); } finally { trava.releaseLock(); }
}

function registrar_(d) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var abaAlunos = ss.getSheets().filter(function (s) { return s.getName() !== 'Check-ins'; })[0];
  var abaCheck = ss.getSheetByName('Check-ins');
  if (!abaCheck) {
    abaCheck = ss.insertSheet('Check-ins', ss.getNumSheets());
    abaCheck.getRange('A:H').setNumberFormat('@');
    abaCheck.appendRow(['data', 'hora', 'id', 'pin', 'nome', 'aula', 'situacao', 'recibo']);
    abaCheck.setFrozenRows(1);
  }
  var agora = new Date(), data = Utilities.formatDate(agora, FUSO, 'yyyy-MM-dd'), hora = Utilities.formatDate(agora, FUSO, 'HH:mm');
  var feitos = abaCheck.getDataRange().getDisplayValues();

  if (d.cancelar) {
    for (var i = feitos.length - 1; i > 0; i--) {
      if (feitos[i][7] === String(d.cancelar) && feitos[i][0] === data) { abaCheck.getRange(i + 1, 7).setValue('desfeito'); break; }
    }
    return { desfeito: true };
  }

  var alunos = abaAlunos.getDataRange().getDisplayValues().slice(1).map(function (l) {
    return { id: l[0], pin: l[1] ? ('0000' + l[1].replace(/[^0-9]/g, '')).slice(-4) : '', nome: l[2].trim(), aulas: l[3], situacao: l[4], celular: l[5] || '' };
  }).filter(function (a) { return a.id && a.situacao !== 'inativo'; });

  var pin = String(d.pin || ''), aluno = null;
  if (d.nome !== undefined) {                       // primeira vez de quem está sem celular na ficha
    var nome = String(d.nome).replace(/[<>]/g, '').replace(/^[=+@-]+/, '').trim().slice(0, 80);
    var cel = String(d.celular || '').replace(/[^0-9]/g, '');
    if (cel.length > 11 && cel.slice(0, 2) === '55') cel = cel.slice(2);
    if (nome.length < 3) return { erro: 'nome' };
    if (cel.length < 10 || cel.length > 11) return { erro: 'telefone' };
    if (bloqueado_(true)) return { erro: 'limite' };
    pin = cel.slice(-4);
    aluno = alunos.filter(function (a) { return a.celular === cel && norm_(a.nome) === norm_(nome); })[0];
    if (!aluno) {
      aluno = { id: 'novo-' + Utilities.getUuid().slice(0, 8), pin: pin, nome: nome, aulas: '', celular: cel };
      var n = abaAlunos.getLastRow() + 1;
      abaAlunos.getRange(n, 1, 1, 6).setNumberFormat('@').setValues([[aluno.id, pin, nome, '', 'novo', cel]]);
    }
  } else {
    if (!/^[0-9]{4}$/.test(pin)) return { erro: 'pin' };
    if (bloqueado_(false)) return { erro: 'limite' };
    var achados = alunos.filter(function (a) { return a.pin === pin; });
    if (d.aluno) achados = achados.filter(function (a) { return a.id === d.aluno; });
    if (!achados.length) { bloqueado_(true); return { novo: true }; }
    if (achados.length > 1) return { quem: achados.map(function (a) { return { id: a.id, nome: rotulo_(a, achados) }; }) };
    aluno = achados[0];
  }

  var primeiro = aluno.nome.split(' ')[0];
  var opcoes = AULAS.filter(function (x) { return aluno.aulas.indexOf(x) >= 0; });
  if (!opcoes.length) opcoes = AULAS;
  var aula = opcoes.length === 1 ? opcoes[0] : (opcoes.indexOf(d.aula) >= 0 ? d.aula : '');
  if (!aula) return { aulas: opcoes, nome: primeiro, aluno: aluno.id, pin: pin };

  for (var j = feitos.length - 1; j > 0 && feitos[j][0] === data; j--) {   // toque duplo ou repetição na mesma hora
    var p = feitos[j];
    if (p[2] === aluno.id && p[5] === aula && p[6] !== 'desfeito' && min_(hora) - min_(p[1]) < 60) {
      return { ok: true, repetido: true, nome: primeiro, aula: aula, hora: p[1], pin: pin };
    }
  }
  var recibo = Utilities.getUuid();
  var linha = abaCheck.getLastRow() + 1;
  abaCheck.getRange(linha, 1, 1, 8).setNumberFormat('@').setValues([[data, hora, aluno.id, pin, aluno.nome, aula, 'ok', recibo]]);
  return { ok: true, nome: primeiro, aula: aula, hora: hora, recibo: recibo, pin: pin };
}

// Traz a lista mais nova do Drive. Se algo falhar, o check-in continua com a lista que já está na planilha.
function atualizarLista_() {
  try {
    var c = CacheService.getScriptCache();
    if (c.get('lista')) return;
    c.put('lista', '1', 300);
    var achados = [], it = DriveApp.searchFiles("title contains 'gordex-checkin-alunos' and 'me' in owners and trashed = false");
    while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('gordex-checkin-alunos ') === 0) achados.push(f); }
    if (!achados.length) return;
    achados.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    var props = PropertiesService.getScriptProperties(), novo = achados[0];
    if (props.getProperty('lista') === novo.getId()) return;
    var lista = JSON.parse(novo.getBlob().getDataAsString('UTF-8')).alunos;
    if (!lista || !lista.length) return;
    var trava = LockService.getScriptLock(); trava.waitLock(20000);
    try { aplicarLista_(lista); } finally { trava.releaseLock(); }
    props.setProperty('lista', novo.getId());
    achados.slice(1).forEach(function (f) { f.setTrashed(true); });
  } catch (e) { console.error(e); }
}

function aplicarLista_(lista) {
  var aba = SpreadsheetApp.getActiveSpreadsheet().getSheets().filter(function (s) { return s.getName() !== 'Check-ins'; })[0];
  var antes = aba.getDataRange().getDisplayValues(), vistos = {}, linhas = [];
  lista.forEach(function (a) { vistos[a.id] = true; linhas.push([a.id, a.pin, a.nome, a.modalidades, 'ativo', '']); });
  antes.slice(1).forEach(function (l) {
    if (!l[0] || vistos[l[0]]) return;
    if (l[0].indexOf('novo-') === 0) {              // entrou pela página: sai quando a ficha já tem o mesmo PIN e nome
      var casou = lista.some(function (a) { return a.pin && a.pin === ('0000' + l[1]).slice(-4) && norm_(a.nome).split(' ')[0] === norm_(l[2]).split(' ')[0]; });
      if (casou) l[4] = 'inativo';
    } else l[4] = 'inativo';
    linhas.push([l[0], l[1] ? ('0000' + l[1]).slice(-4) : '', l[2], l[3], l[4], l[5] || '']);
  });
  aba.getRange(2, 1, linhas.length, 6).setNumberFormat('@').setValues(linhas);
}

function min_(h) { var p = h.split(':'); return p[0] * 60 + +p[1]; }
function norm_(s) { return s.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').trim(); }
function rotulo_(a, todos) {
  var p = a.nome.split(' ');
  var igual = todos.filter(function (b) { return b.nome.split(' ')[0] === p[0]; }).length > 1;
  return igual && p.length > 1 ? p[0] + ' ' + p[p.length - 1].charAt(0) + '.' : p[0];
}
// no máximo 40 PINs desconhecidos a cada 10 minutos, para ninguém descobrir nomes por tentativa
function bloqueado_(contar) {
  var c = CacheService.getScriptCache(), k = 'erros' + Math.floor(Date.now() / 600000), n = +(c.get(k) || 0);
  if (contar) c.put(k, String(++n), 1200);
  return n > 40;
}

var PAGINA = String.raw`<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:#111;color:#f5f5f5;font:18px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:440px;margin:0 auto;padding:28px 20px 40px}
header{display:flex;align-items:center;gap:14px;margin-bottom:28px}
header img{width:64px;height:64px;object-fit:contain}
header b{display:block;font-size:19px}
header span{color:#b9b9b9;font-size:16px}
h1{font-size:28px;line-height:1.2;margin:0 0 8px}
p{margin:0 0 18px;color:#d0d0d0}
label{display:block;font-weight:600;margin:0 0 8px}
input{width:100%;font:inherit;font-size:22px;padding:14px;border-radius:10px;border:2px solid #6b6b6b;background:#1d1d1d;color:#fff;margin-bottom:16px}
input.pin{font-size:36px;letter-spacing:.4em;text-align:center}
button{display:block;width:100%;font:inherit;font-weight:700;padding:16px;border-radius:10px;border:0;background:#c8171e;color:#fff;margin-bottom:12px;cursor:pointer}
button.link{background:none;color:#ddd;text-decoration:underline;font-weight:400;padding:12px}
button:disabled{opacity:.6}
input:focus-visible,button:focus-visible{outline:3px solid #fff;outline-offset:2px}
.erro{color:#ff9d9d;font-weight:600;min-height:1.4em;margin:0 0 10px}
.ok{background:#14612f;border-radius:12px;padding:24px 20px;margin-bottom:18px}
.ok p{color:#fff;margin:0}
</style></head><body><main>
<header><img src="https://raw.githubusercontent.com/IngridDara/CTGordex/main/logo.png" alt=""><div><b>CT Gordex - Barão</b><span>Check-in</span></div></header>
<section id="tela" aria-live="polite"></section></main>
<script>
var tela = document.getElementById('tela'), ocupado = false;
var ERROS = { pin: 'Digite os 4 números.', limite: 'Muitos PINs errados seguidos. Espere 10 minutos ou avise o professor.',
  nome: 'Digite seu nome completo.', telefone: 'Confira o celular: DDD + número.', rede: 'Não consegui registrar. Confira a internet e tente de novo.' };
var mem = {
  get: function () { try { return localStorage.getItem('gordex_pin') || ''; } catch (e) { return ''; } },
  set: function (v) { try { v ? localStorage.setItem('gordex_pin', v) : localStorage.removeItem('gordex_pin'); } catch (e) {} }
};
function el(tag, props, filhos) {
  var e = document.createElement(tag); Object.assign(e, props || {});
  [].concat(filhos || []).forEach(function (f) { if (f) e.append(f); }); return e;
}
function mostrar(lista) { tela.replaceChildren.apply(tela, lista.filter(Boolean)); }
function enviar(dados, erro, depois) {
  if (ocupado) return; ocupado = true; erro.textContent = '';
  var bs = tela.querySelectorAll('button'); bs.forEach(function (b) { b.disabled = true; });
  function fim() { ocupado = false; bs.forEach(function (b) { b.disabled = false; }); }
  google.script.run.withSuccessHandler(function (r) { fim(); if (r.erro) erro.textContent = ERROS[r.erro] || ERROS.rede; else depois(r); })
    .withFailureHandler(function () { fim(); erro.textContent = ERROS.rede; }).registrar(dados);
}
function telaPin(limpar) {
  if (limpar === true) mem.set('');
  var erro = el('p', { className: 'erro' });
  var inp = el('input', { id: 'pin', className: 'pin', inputMode: 'numeric', autocomplete: 'off', maxLength: 4, value: mem.get() });
  var f = el('form', { noValidate: true }, [el('h1', null, 'Chegou para treinar?'), el('p', null, 'Seu PIN são os 4 últimos números do celular do seu cadastro.'),
    el('label', { htmlFor: 'pin' }, 'PIN'), inp, erro, el('button', { type: 'submit' }, 'Fazer check-in')]);
  f.onsubmit = function (ev) {
    ev.preventDefault(); var pin = inp.value.trim();
    if (!/^[0-9]{4}$/.test(pin)) { erro.textContent = ERROS.pin; return; }
    enviar({ pin: pin }, erro, function (r) { responder(r, { pin: pin }); });
  };
  mostrar([f]);
}
function responder(r, d) {
  if (r.ok) return telaOk(r, d);
  if (r.quem) return telaEscolha('Quem vai treinar?', r.quem.map(function (a) { return [a.nome, { aluno: a.id }]; }), d);
  if (r.aulas) return telaEscolha('Oi, ' + r.nome + '! Qual aula?', r.aulas.map(function (a) { return [a, { aluno: r.aluno, aula: a }]; }), d);
  if (r.novo) return telaNovo(d);
}
function telaEscolha(titulo, opcoes, d) {
  var erro = el('p', { className: 'erro' });
  mostrar([el('h1', null, titulo), erro].concat(opcoes.map(function (o) {
    return el('button', { onclick: function () { var n = Object.assign({}, d, o[1]); enviar(n, erro, function (r) { responder(r, n); }); } }, o[0]);
  }), [el('button', { className: 'link', onclick: function () { telaPin(true); } }, 'Usar outro PIN')]));
}
function telaNovo(d) {
  var erro = el('p', { className: 'erro' });
  var nome = el('input', { id: 'nome', autocomplete: 'name', maxLength: 80 }), cel = el('input', { id: 'cel', type: 'tel', autocomplete: 'tel' });
  var f = el('form', { noValidate: true }, [el('h1', null, 'Não achei esse PIN'), el('p', null, 'Digitou certo? Preencha só desta vez. Na próxima, basta o PIN.'),
    el('label', { htmlFor: 'nome' }, 'Nome completo do aluno'), nome, el('label', { htmlFor: 'cel' }, 'Celular com DDD (criança: do responsável)'), cel, erro, el('button', { type: 'submit' }, 'Continuar')]);
  f.onsubmit = function (ev) {
    ev.preventDefault(); var n = { nome: nome.value.trim(), celular: cel.value };
    enviar(n, erro, function (r) { var k = { pin: r.pin }; responder(r, k); });
  };
  mostrar([f, el('button', { className: 'link', onclick: function () { telaPin(true); } }, 'Digitar o PIN de novo')]);
}
function telaOk(r, d) {
  mem.set(d.pin); var erro = el('p', { className: 'erro' });
  mostrar([el('div', { className: 'ok' }, [el('h1', null, r.repetido ? 'Você já fez check-in, ' + r.nome + '.' : 'Presença registrada, ' + r.nome + '!'), el('p', null, r.aula + ', ' + r.hora)]),
    el('p', null, 'Bom treino!'), erro,
    r.repetido ? null : el('button', { className: 'link', onclick: function () { enviar({ cancelar: r.recibo }, erro, function () { telaPin(true); }); } }, 'Não é ' + r.nome + '? Desfazer'),
    el('button', { className: 'link', onclick: function () { telaPin(true); } }, 'Registrar outra pessoa')]);
}
telaPin();
</script></body></html>
`;
