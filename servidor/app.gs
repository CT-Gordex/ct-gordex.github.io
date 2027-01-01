/**
 * Servidor do app dos alunos - CT Gordex - Barão
 * Fica no mesmo projeto do check-in por QR (planilha "Check-in CT Gordex - Barão"), num arquivo separado.
 * O Gordex Studio é a fonte: os dados chegam ao Drive num arquivo privado "gordex-app-dados ..." e são guardados na aba "App dados".
 * O check-in pode ser feito pelo QR ou pelo app. Os dois gravam na mesma aba "Check-ins". Pelo app, só com o celular perto da academia;
 * a localização serve para essa conferência e não é guardada.
 * Cada pedido precisa de uma sessão, e a resposta só traz os alunos daquela conta. CPF só passa por aqui quando o aluno envia; saúde, nunca.
 */
var APP = {
  dados: ['App dados', ['id', 'contato', 'json']],
  acessos: ['App acessos', ['contato', 'sal', 'senha', 'convite', 'criado']],
  sessoes: ['App sessoes', ['chave', 'contato', 'vence']],
  vou: ['App confirmacoes', ['data', 'turma', 'aluno', 'vai']],
  fixas: ['App fixas', ['turma', 'aluno', 'vai']],
  pedidos: ['App pedidos', ['id', 'quando', 'aluno', 'nome', 'tipo', 'detalhe', 'situacao']],
  fotos: ['App fotos', ['id', 'imagem']]
};
var APP_DIAS_SESSAO = 90, APP_DIAS_CONVITE = 7, APP_VOLTAS = 300;

function doPost(e) {
  var r;
  try { r = appPedido_(JSON.parse(e.postData.contents)); } catch (x) {
    if (!x || !x.app) console.error(x);
    r = { erro: x && x.app ? x.app : 'falha' };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}
function erro_(cod) { throw { app: cod }; }

var APP_ABERTAS = {
  convite: function (d) { var c = appConvite_(d.convite); return { nome: c.aluno.titular || c.aluno.nome }; },
  criar: function (d) {
    var c = appConvite_(d.convite), senha = appSenhaOk_(d.senha), a = appLer_('acessos').filter(function (l) { return l.contato === c.contato; })[0];
    appGravaSenha_(c.contato, senha, String(c.emitido), a);
    return { sessao: appAbreSessao_(c.contato, true) };
  },
  entrar: function (d) {
    var cel = appFone_(d.celular), k = 'app-erro-' + cel, cache = CacheService.getScriptCache(), n = +(cache.get(k) || 0);
    if (n >= 8) erro_('limite');
    var a = appLer_('acessos').filter(function (l) { return l.contato === cel; })[0];
    var certo = a && a.senha === appHash_(String(d.senha || ''), a.sal) && appAlunos_(cel).length;
    if (!certo) { cache.put(k, String(n + 1), 900); erro_('login'); }
    cache.remove(k);
    return { sessao: appAbreSessao_(cel, false) };
  }
};
var APP_FECHADAS = {
  ver: function () { return {}; },
  sair: function (d) { appLer_('sessoes').forEach(function (s) { if (s.chave === appResumo_(d.sessao)) appAba_('sessoes').getRange(s.linha, 3).setValue('0'); }); return { saiu: true }; },
  senha: function (d, cel) {
    var a = appLer_('acessos').filter(function (l) { return l.contato === cel; })[0];
    if (!a || a.senha !== appHash_(String(d.atual || ''), a.sal)) erro_('atual');
    appGravaSenha_(cel, appSenhaOk_(d.senha), a.convite, a);
    return { sessao: appAbreSessao_(cel, true) };
  },
  checkin: function (d, cel, al) {
    var g = appGeral_(), p = d.precisao;
    if (!g.local) erro_('semlocal');
    if (![d.lat, d.lon, p].every(function (x) { return typeof x === 'number' && isFinite(x); }) || p < 0 || p > 500) erro_('impreciso');
    if (appMetros_(g.local, d) - Math.min(p, 100) > (g.local.raio || 150)) erro_('longe');
    var pode = AULAS.filter(function (x) { return al.modalidades.indexOf(x) >= 0; }); if (!pode.length) pode = AULAS;
    var aula = pode.length === 1 ? pode[0] : (pode.indexOf(d.aula) >= 0 ? d.aula : ''), t = appAgora_(), aba = appCheckins_();
    if (!aula) erro_('qualaula');
    var ja = aba.getDataRange().getDisplayValues().slice(1).some(function (l) { return l[0] === t.data && l[2] === al.id && l[5] === aula && l[6] === 'ok' && min_(t.hora) - min_(l[1]) < 60; });   // mesma regra do QR
    if (!ja) aba.getRange(aba.getLastRow() + 1, 1, 1, 8).setNumberFormat('@').setValues([[t.data, t.hora, al.id, al.pin || '', al.nome, aula, 'ok', 'app-' + Utilities.getUuid()]]);
    return { repetido: ja };
  },
  vou: function (d, cel, al) {
    var t = appAgora_(), x = appGeral_().turmas.filter(function (y) { return y.id === d.turma; })[0], data = String(d.data || '');
    if (!x || al.turmas.indexOf(x.id) < 0 || !/^\d{4}-\d\d-\d\d$/.test(data) || data < t.data || data > appFim_(t.data) || appDia_(data) !== x.d || appFechado_(data) || (x.v || '') > data) erro_('aula');
    if (data === t.data && x.i <= t.hora) erro_('comecou');
    var l = appLer_('vou').filter(function (y) { return y.data === data && y.turma === x.id && y.aluno === al.id; })[0];
    if (l) appAba_('vou').getRange(l.linha, 4).setValue(d.vai ? '1' : '0'); else appSoma1_('vou', [data, x.id, al.id, d.vai ? '1' : '0']);
    return {};
  },
  fixa: function (d, cel, al) {                                                  // aula fixa: conta como confirmada toda semana, menos nos dias desmarcados
    if (al.turmas.indexOf(d.turma) < 0 || !appGeral_().turmas.some(function (y) { return y.id === d.turma; })) erro_('aula');
    var l = appLer_('fixas').filter(function (y) { return y.turma === d.turma && y.aluno === al.id; })[0];
    if (l) appAba_('fixas').getRange(l.linha, 3).setValue(d.vai ? '1' : '0'); else if (d.vai) appSoma1_('fixas', [d.turma, al.id, '1']);
    if (d.vai) appLer_('vou').forEach(function (y) { if (y.turma === d.turma && y.aluno === al.id && y.vai === '0') appAba_('vou').getRange(y.linha, 4).setValue(''); });
    return {};
  },
  fotos: function (d) {                                                           // só as que este celular ainda não tem
    var quer = [].concat(d.ids || []).map(String), r = {};
    appLer_('fotos').forEach(function (f) { if (quer.indexOf(f.id) >= 0) r[f.id] = f.imagem; });
    return { fotos: r, leve: true };
  },
  reservar: function (d, cel, al) {                                               // itens: [{produto, qtd}]; ou entra tudo, ou nada
    var loja = {}, soma = {}, ids = [], grupo = Utilities.getUuid();
    appLoja_(appGeral_(), appAbertos_()).forEach(function (y) { y.opcoes.forEach(function (o) { loja[o.id] = { id: o.id, nome: y.nome + (o.tam ? ', ' + o.tam : ''), preco: o.preco, tem: o.tem }; }); });
    (Array.isArray(d.itens) ? d.itens : [d]).slice(0, 40).forEach(function (x) {
      var id = String(x && x.produto), q = Math.round(+(x && x.qtd));
      if (!Object.prototype.hasOwnProperty.call(loja, id) || !(q >= 1 && q <= 3)) erro_('produto');
      if (!soma[id]) ids.push(id); soma[id] = (soma[id] || 0) + q; if (soma[id] > 3) erro_('produto');
    });
    if (!ids.length) erro_('produto');
    if (appAbertos_().filter(function (y) { return y.aluno === al.id && y.tipo === 'reserva'; }).length + ids.length > 20) erro_('muitos');
    ids.forEach(function (id) { var p = loja[id], q = soma[id]; appPede_(al, 'reserva', { produto: id, nome: p.nome, qtd: q, total: p.preco * q, encomenda: Math.max(0, q - p.tem), grupo: grupo }); });   // encomenda: quantas não há em estoque
    return {};
  },
  pediraula: function (d, cel, al) {                                             // aula avulsa (só da modalidade que não faz) ou personal; a academia confirma
    var x = (appGeral_().aulas || []).filter(function (y) { return y.id === d.aula; })[0], q = String(d.quando || '').trim().slice(0, 120), n = Math.round(+(d.qtd || 1));
    if (!x || (x.tipo === 'avulsa' && al.modalidades.indexOf(x.mod) >= 0)) erro_('produto');
    if (!(n >= 1 && n <= (x.tipo === 'personal' ? 8 : 1))) erro_('produto');       // personal se vende por aula: de 1 a 8 por pedido
    if (!q) erro_('quando');
    if (appAbertos_().filter(function (y) { return y.aluno === al.id && y.tipo === 'aula'; }).length >= 5) erro_('muitos');
    appPede_(al, 'aula', { aula: x.id, tipo: x.tipo, mod: x.mod, nome: (x.tipo === 'avulsa' ? 'Aula avulsa de ' : 'Personal de ') + x.mod, qtd: n, preco: x.preco, total: x.preco * n, quando: q });
    return {};
  },
  cancelar: function (d, cel, al) {
    appLer_('pedidos').forEach(function (p) { if (p.id === d.pedido && p.aluno === al.id && (p.tipo === 'reserva' || p.tipo === 'aula') && p.situacao === 'novo') appAba_('pedidos').getRange(p.linha, 7).setValue('cancelado'); });
    return {};
  },
  dados: function (d, cel, al) {
    // correção: só estes quatro; os outros (CPF, nascimento, responsável...) só quando faltam na ficha
    var n = {}; ['celular', 'email', 'endereco', 'emergencia'].concat(al.falta || []).forEach(function (k) {
      var v = String((d.novo || {})[k] || '').trim().slice(0, 200); if (v && v !== (al[k] || '')) n[k] = appCampo_(k, v);
    });
    if (Object.keys(n).length) appPede_(al, 'dados', n);
    return {};
  },
  comprovante: function (d, cel, al) {
    var p = al.pagamentos.filter(function (y) { return y.id === d.pagamento && !y.pago; })[0], b = String(d.imagem || '');
    if (!p) erro_('pagamento');
    if (b.slice(0, 4) !== '/9j/' || b.length > 2800000) erro_('imagem');        // só JPEG, até cerca de 2 MB
    if (appLer_('pedidos').filter(function (y) { return y.aluno === al.id && y.tipo === 'comprovante' && y.quando.slice(0, 10) === appAgora_().data; }).length >= 5) erro_('muitos');
    var nome = 'Comprovantes do app - CT Gordex - Barão', it = DriveApp.getFoldersByName(nome), pasta = it.hasNext() ? it.next() : DriveApp.createFolder(nome);
    var f = pasta.createFile(Utilities.newBlob(Utilities.base64Decode(b), 'image/jpeg', p.mes + ' ' + al.nome + '.jpg'));
    appPede_(al, 'comprovante', { pagamento: p.id, mes: p.mes, valor: p.valor, arquivo: f.getUrl() });
    return {};
  }
};

function appPedido_(d) {
  appAtualiza_();
  if (Object.prototype.hasOwnProperty.call(APP_ABERTAS, d.acao)) {
    var r = appTrava_(d.acao !== 'convite', function () { return APP_ABERTAS[d.acao](d); });
    if (r.sessao) r.dados = appTudo_(appConta_(r.sessao));
    return r;
  }
  if (!Object.prototype.hasOwnProperty.call(APP_FECHADAS, d.acao)) erro_('acao');
  var cel = appConta_(d.sessao), meus = appAlunos_(cel), al = meus.filter(function (a) { return a.id === d.aluno; })[0];
  if (['ver', 'sair', 'senha'].indexOf(d.acao) < 0 && !al) erro_('aluno');        // nunca mexe em aluno de outra conta
  var s = appTrava_(['ver', 'fotos'].indexOf(d.acao) < 0, function () { return APP_FECHADAS[d.acao](d, cel, al); });
  if (!s.saiu && !s.leve) s.dados = appTudo_(cel);
  return s;
}
function appTrava_(precisa, f) {
  if (!precisa) return f();
  var t = LockService.getScriptLock(); t.waitLock(20000);
  try { return f(); } finally { SpreadsheetApp.flush(); t.releaseLock(); }
}

/* ===== o que o aluno recebe ===== */
function appAbertos_() {
  var fechados = appGeral_().fechados || [];
  return appLer_('pedidos').filter(function (p) { return p.situacao === 'novo' && fechados.indexOf(p.id) < 0; });
}
// tem = quantos dá para retirar já (até 3): o estoque menos o que outros alunos reservaram. Zero = só por encomenda.
function appLoja_(g, ped) {
  var preso = {};
  ped.forEach(function (p) { if (p.tipo !== 'reserva') return; var x = JSON.parse(p.detalhe); preso[x.produto] = (preso[x.produto] || 0) + x.qtd - (x.encomenda || 0); });
  return g.produtos.map(function (y) {
    return { nome: y.nome, setor: y.setor || '', foto: y.foto || '', combinar: !!y.combinar, opcoes: y.opcoes.map(function (o) {
      return { id: o.id, tam: o.tam, preco: o.preco, tem: Math.max(0, Math.min(3, (o.est == null ? 3 : o.est) - (preso[o.id] || 0))) };
    }) };
  });
}
function appTudo_(cel) {
  var g = appGeral_(), t = appAgora_(), fim = appFim_(t.data), qtd = {}, meus = appAlunos_(cel), minhas = {}, fixas = {}, vem = {}, pode = {};
  appLer_('dados').forEach(function (l) { if (l.id !== '_geral') JSON.parse(l.json).turmas.forEach(function (x) { pode[l.id + ' ' + x] = 1; }); });   // só alunos ativos e ainda nessa turma
  var fx = appLer_('fixas').filter(function (f) { return f.vai === '1' && pode[f.aluno + ' ' + f.turma]; });
  fx.forEach(function (f) { (fixas[f.aluno] = fixas[f.aluno] || []).push(f.turma); });
  var porTurma = {}; fx.forEach(function (f) { (porTurma[f.turma] = porTurma[f.turma] || []).push(f.aluno); });
  for (var dia = t.data; dia <= fim; dia = appSoma_(dia, 1)) {
    if (appFechado_(dia, g)) continue;
    g.turmas.forEach(function (x) { if (porTurma[x.id] && x.d === appDia_(dia) && (x.v || '') <= dia) porTurma[x.id].forEach(function (a) { vem[a + '|' + dia + ' ' + x.id] = 1; }); });
  }
  appLer_('vou').forEach(function (v) {
    if (v.vai === '' || v.data < t.data || v.data > fim || !pode[v.aluno + ' ' + v.turma] || appFechado_(v.data, g)) return;
    vem[v.aluno + '|' + v.data + ' ' + v.turma] = v.vai === '1' ? 1 : 0;
  });
  Object.keys(vem).forEach(function (q) {
    if (!vem[q]) return;
    var i = q.indexOf('|'), a = q.slice(0, i), k = q.slice(i + 1);
    qtd[k] = (qtd[k] || 0) + 1; (minhas[a] = minhas[a] || []).push(k);
  });
  var ped = appAbertos_(), canc = g.cancelados || [], cx = canc.length ? appLer_('pedidos').filter(function (p) { return canc.indexOf(p.id) >= 0 && (p.tipo === 'reserva' || p.tipo === 'aula'); }) : [];
  var feitos = {};
  appCheckins_().getDataRange().getDisplayValues().slice(1).forEach(function (l) {
    if (l[6] === 'ok') (feitos[l[2]] = feitos[l[2]] || []).push({ data: l[0], hora: l[1], aula: l[5] });
  });
  return {
    hoje: t.data, agora: t.hora, ate: fim, pix: g.pix, turmas: g.turmas, produtos: appLoja_(g, ped), aulas: g.aulas || [], avisos: g.avisos || [], eventos: (g.eventos || []).filter(function (x) { return (x.ate || x.data) >= t.data; }), confirmados: qtd, checkinApp: !!g.local,
    alunos: meus.map(function (a) {
      var o = {}; ['id', 'nome', 'celular', 'email', 'endereco', 'emergencia', 'nascimento', 'responsavel', 'grad', 'inicio', 'fim', 'dia', 'plano', 'valor', 'modalidades', 'turmas', 'personal', 'recorrente', 'pagamentos', 'compras', 'falta'].forEach(function (k) { o[k] = a[k]; });
      var ch = (feitos[a.id] || []).slice();                                    // os do Studio que não estão na planilha (chamada feita à mão)
      (a.checkins || []).forEach(function (c) { if (!ch.some(function (x) { return x.data === c.data && x.hora === c.hora; })) ch.push(c); });
      o.checkins = ch.sort(function (x, y) { return (x.data + x.hora) < (y.data + y.hora) ? -1 : 1; });
      o.vou = minhas[a.id] || []; o.fixas = fixas[a.id] || [];
      o.pedidos = ped.filter(function (p) { return p.aluno === a.id; }).map(function (p) {
        var x = JSON.parse(p.detalhe); return { id: p.id, tipo: p.tipo, nome: x.nome, qtd: x.qtd, total: x.total, encomenda: x.encomenda, quando: x.quando, pagamento: x.pagamento, campos: p.tipo === 'dados' ? Object.keys(x) : undefined };   // só os nomes dos campos, nunca o CPF
      });
      o.cancelados = cx.filter(function (p) { return p.aluno === a.id; }).map(function (p) { var x = JSON.parse(p.detalhe); return { nome: x.nome, qtd: x.qtd, total: x.total, tipo: p.tipo }; });
      return o;
    })
  };
}

/* ===== acesso ===== */
// convite: <id do aluno>.<emitido em ms, base 36>.<assinatura>. O Gordex Studio assina com o mesmo segredo.
function appConvite_(c) {
  var m = /^([A-Za-z0-9_-]{1,40})\.([0-9a-z]{6,12})\.([0-9a-f]{64})$/.exec(String(c || ''));
  var seg = appGeral_().segredo;
  if (!m || !seg || appHex_(Utilities.computeHmacSha256Signature(m[1] + '.' + m[2], seg, Utilities.Charset.UTF_8)) !== m[3]) erro_('convite');
  var em = parseInt(m[2], 36), agora = Date.now();
  if (em > agora + 600000 || agora - em > APP_DIAS_CONVITE * 864e5) erro_('vencido');
  var al = appLer_('dados').filter(function (l) { return l.id === m[1]; })[0];
  if (!al || !al.contato) erro_('espera');                                      // link certo, mas o aluno ainda não veio do Gordex Studio (ou ficou inativo)
  var ac = appLer_('acessos').filter(function (l) { return l.contato === al.contato; })[0];
  if (ac && +ac.convite >= em) erro_('usado');
  return { contato: al.contato, emitido: em, aluno: JSON.parse(al.json) };
}
function appSenhaOk_(s) { s = String(s || ''); if (s.length < 8 || s.length > 100) erro_('senha'); return s; }
function appGravaSenha_(cel, senha, convite, a) {
  var sal = Utilities.getUuid(), l = [cel, sal, appHash_(senha, sal), convite, appAgora_().data];
  if (a) appAba_('acessos').getRange(a.linha, 1, 1, 5).setNumberFormat('@').setValues([l]); else appSoma1_('acessos', l);
}
function appHash_(senha, sal) {
  var p = PropertiesService.getScriptProperties(), pim = p.getProperty('app-pimenta');
  if (!pim) { pim = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('app-pimenta', pim); }
  var h = sal + '|' + senha;
  for (var i = 0; i < APP_VOLTAS; i++) h = Utilities.base64Encode(Utilities.computeHmacSha256Signature(h + '|' + sal, pim, Utilities.Charset.UTF_8));
  return h;
}
function appResumo_(s) { return appHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s || ''), Utilities.Charset.UTF_8)); }
function appAbreSessao_(cel, sozinha) {
  var aba = appAba_('sessoes'), agora = Date.now(), livre = 0;
  appLer_('sessoes').forEach(function (s) {
    if (sozinha && s.contato === cel) aba.getRange(s.linha, 3).setValue('0');     // senha nova derruba os outros aparelhos
    if (!livre && (+s.vence < agora || (sozinha && s.contato === cel))) livre = s.linha;
  });
  var chave = Utilities.getUuid() + Utilities.getUuid(), l = [appResumo_(chave), cel, String(agora + APP_DIAS_SESSAO * 864e5)];
  if (livre) aba.getRange(livre, 1, 1, 3).setNumberFormat('@').setValues([l]); else appSoma1_('sessoes', l);
  return chave;
}
function appConta_(sessao) {
  var k = appResumo_(sessao), s = appLer_('sessoes').filter(function (l) { return l.chave === k && +l.vence > Date.now(); })[0];
  if (!sessao || !s || !appAlunos_(s.contato).length) erro_('sessao');            // aluno inativo sai da aba de dados e perde o acesso
  return s.contato;
}

/* ===== planilha e dados ===== */
function appAba_(k) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), d = APP[k], a = ss.getSheetByName(d[0]);
  if (!a) { a = ss.insertSheet(d[0], ss.getNumSheets()); a.getRange(1, 1, 1, d[1].length).setNumberFormat('@').setValues([d[1]]); a.setFrozenRows(1); }
  return a;
}
function appLer_(k) {
  var cols = APP[k][1];
  return appAba_(k).getDataRange().getDisplayValues().slice(1).map(function (l, i) { var o = { linha: i + 2 }; cols.forEach(function (c, j) { o[c] = l[j] || ''; }); return o; }).filter(function (o) { return o[cols[0]]; });
}
function appSoma1_(k, l) { var a = appAba_(k); a.getRange(a.getLastRow() + 1, 1, 1, l.length).setNumberFormat('@').setValues([l]); }
function appPede_(al, tipo, det) { var t = appAgora_(); appSoma1_('pedidos', [Utilities.getUuid(), t.data + ' ' + t.hora, al.id, al.nome, tipo, JSON.stringify(det), 'novo']); }
function appAlunos_(cel) { return appLer_('dados').filter(function (l) { return cel && l.contato === cel; }).map(function (l) { return JSON.parse(l.json); }); }
function appGeral_() { var g = appLer_('dados').filter(function (l) { return l.id === '_geral'; })[0]; if (!g) erro_('preparando'); return JSON.parse(g.json); }
function appCheckins_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), a = ss.getSheetByName('Check-ins');
  if (!a) { a = ss.insertSheet('Check-ins', ss.getNumSheets()); a.getRange(1, 1, 1, 8).setNumberFormat('@').setValues([['data', 'hora', 'id', 'pin', 'nome', 'aula', 'situacao', 'recibo']]); a.setFrozenRows(1); }
  return a;
}
function appMetros_(a, b) {
  var r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2), y = Math.sin((b.lon - a.lon) * r / 2);
  return 12742000 * Math.asin(Math.sqrt(x * x + Math.cos(a.lat * r) * Math.cos(b.lat * r) * y * y));
}
// confere um dado de cadastro e devolve como deve ser gravado
function appCampo_(k, v) {
  var c = v.replace(/\D/g, '');
  if (k === 'cpf' || k === 'responsavelCpf') { if (!appCpf_(c)) erro_('cpf'); return c; }
  if (k === 'celular' || k === 'responsavelTelefone') { c = appFone_(v); if (!/^\d{10,11}$/.test(c)) erro_('celular'); return c; }
  if (k === 'nascimento') { var x = new Date(v + 'T12:00:00Z'); if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(x) || x.toISOString().slice(0, 10) !== v || v < '1920-01-01' || v >= appAgora_().data) erro_('nascimento'); }
  if (k === 'genero' && ['Feminino', 'Masculino', 'Outro'].indexOf(v) < 0) erro_('genero');
  if (k === 'email' && !/^\S+@\S+\.\S+$/.test(v)) erro_('email');
  return v;
}
function appCpf_(c) {
  if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  return [9, 10].every(function (n) { for (var s = 0, i = 0; i < n; i++) s += +c[i] * (n + 1 - i); return s * 10 % 11 % 10 === +c[n]; });
}
function appFone_(s) { var d = String(s || '').replace(/\D/g, ''); return d.length > 11 && d.slice(0, 2) === '55' ? d.slice(2) : d; }
function appHex_(b) { return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join(''); }
function appDia_(data) { return new Date(data + 'T12:00:00Z').getUTCDay(); }
function appFechado_(data, g) { return ((g || appGeral_()).eventos || []).some(function (x) { return x.fecha && x.data <= data && data <= (x.ate || x.data); }); }
function appSoma_(data, n) { return new Date(new Date(data + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10); }
function appFim_(data) { var y = +data.slice(0, 4), m = +data.slice(5, 7); return new Date(Date.UTC(y, m + 1, 0, 12)).toISOString().slice(0, 10); }   // o aluno programa até o fim do mês que vem
function appAgora_() { var a = new Date(), d = Utilities.formatDate(a, FUSO, 'yyyy-MM-dd'); return { data: d, hora: Utilities.formatDate(a, FUSO, 'HH:mm'), dia: appDia_(d) }; }

// Lê o arquivo mais novo que o Gordex Studio mandou. Se algo falhar, continua com os dados que já tem.
function appAtualiza_() {
  try {
    var c = CacheService.getScriptCache(); if (c.get('app-dados')) return; c.put('app-dados', '1', 300);
    var fs = [], it = DriveApp.searchFiles("title contains 'gordex-app-dados' and 'me' in owners and trashed = false");
    while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('gordex-app-dados ') === 0) fs.push(f); }
    if (!fs.length) return;
    fs.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    var p = PropertiesService.getScriptProperties(); if (p.getProperty('app-dados') === fs[0].getId()) return;
    var d = JSON.parse(fs[0].getBlob().getDataAsString('UTF-8'));
    if (!d.geral || !d.geral.segredo || !d.alunos || !d.alunos.length) return;
    var ls = [['_geral', '', JSON.stringify(d.geral)]].concat(d.alunos.map(function (a) { var j = {}; Object.keys(a).forEach(function (k) { if (k !== 'contato') j[k] = a[k]; }); return [a.id, a.contato, JSON.stringify(j)]; }));
    appTrava_(true, function () {
      var aba = appAba_('dados'), antes = aba.getLastRow();
      while (ls.length < antes - 1) ls.push(['', '', '']);
      aba.getRange(2, 1, ls.length, 3).setNumberFormat('@').setValues(ls);
      var af = appAba_('fotos'), tinha = af.getLastRow(), fl = Object.keys(d.fotos || {}).map(function (k) { return [k, d.fotos[k]]; });
      while (fl.length < tinha - 1) fl.push(['', '']);
      if (fl.length) af.getRange(2, 1, fl.length, 2).setNumberFormat('@').setValues(fl);
    });
    p.setProperty('app-dados', fs[0].getId());
    // pedido já respondido no Gordex Studio: o CPF não fica guardado na planilha
    var fe = d.geral.fechados || [];
    appLer_('pedidos').forEach(function (y) {
      if (y.tipo !== 'dados' || fe.indexOf(y.id) < 0) return;
      var x = JSON.parse(y.detalhe), m = false; ['cpf', 'responsavelCpf'].forEach(function (k) { if (/\d/.test(x[k] || '')) { x[k] = 'apagado'; m = true; } });
      if (m) appAba_('pedidos').getRange(y.linha, 6).setValue(JSON.stringify(x));
    });
    fs.slice(1).forEach(function (f) { f.setTrashed(true); });
  } catch (e) { console.error(e); }
}
