"""Monta o arquivo de dados que o servidor do app dos alunos lê.
uso: python3 -I gerar_app.py saida.json alunos pagamentos vendas presencas turmas planos produtos config
Os oito últimos são a saída de db_list (as_file) do Gordex Studio. Grava saida.json e imprime o título do arquivo a criar no Drive.
Só entram alunos ativos com celular. CPF, saúde, observações e notas internas dos pagamentos não saem do Studio."""
import calendar, datetime, hashlib, json, re, sys, unicodedata

def ler(p):
    o = {}
    for l in open(p, encoding='utf-8'):
        if '{' not in l: continue
        try: x = json.loads(l[l.index('{'):])
        except ValueError: continue
        if 'id' in x and 'data' in x: o[x['id']] = x['data'] or {}
    return o
def dig(s):
    d = re.sub(r'\D', '', str(s or ''))
    return d[2:] if len(d) > 11 and d.startswith('55') else d
def fone(*vs):
    for v in vs:
        d = dig(v)
        if len(d) in (10, 11): return d
        m = re.search(r'\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}', str(v or ''))
        if m: return dig(m[0])
    return ''

saida, *ps = sys.argv[1:]
A, PG, VD, PR, TU, PL, PD, CF = map(ler, ps)
hoje = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=3)).date().isoformat()
app, geral = CF.get('app', {}), CF.get('geral', {})
if not app.get('segredo'): sys.exit('Falta o segredo do app: abra a aba App dos alunos no Gordex Studio uma vez.')
jj = lambda m: m[:4].lower() == 'jiu-'
turmas = [{'id': i, 'd': t['dia'], 'i': t['inicio'], 'f': t['fim'], 'm': 'Jiu-Jitsu' if jj(t['modalidade']) else 'Kickboxing',
           'r': '' if t.get('parceiro') else t.get('rotulo') or '', 'p': (t.get('instrutor') or '').strip(), 'v': t.get('vigenciaInicio') or ''}
          for i, t in TU.items() if not t.get('vigenciaFim') or t['vigenciaFim'] >= hoje]
turmas.sort(key=lambda t: (t['d'], t['i'], t['m']))
def cpf_ok(s):
    c = dig(s)
    return len(c) == 11 and len(set(c)) > 1 and all(sum(int(c[i]) * (n + 1 - i) for i in range(n)) * 10 % 11 % 10 == int(c[n]) for n in (9, 10))
def faltam(a, menor):
    """Nomes dos campos vazios na ficha: o app pede só estes ao aluno. Nunca leva os valores."""
    f = [k for k in ('nascimento', 'genero', 'celular', 'endereco', 'emergencia') if not a.get(k)]
    if not cpf_ok(a.get('cpf')): f.append('cpf')
    if not (a.get('email') or (menor and a.get('responsavelEmail'))): f.append('email')
    if menor:
        txt = a.get('responsavel') or ''
        if not a.get('responsavelNome') and not txt: f += ['responsavelNome', 'responsavelParentesco']
        if not fone(a.get('responsavelTelefone'), txt): f.append('responsavelTelefone')
        if not cpf_ok(a.get('responsavelCpf')) and not any(cpf_ok(x) for x in re.findall(r'\d{3}\.?\d{3}\.?\d{3}-?\d{2}', txt)): f.append('responsavelCpf')
    return f
out = []
for i, a in sorted(A.items()):
    if a.get('status') != 'ativo' or not a.get('nome'): continue
    nasc = a.get('nascimento') or ''
    menor = nasc[:10] > str(int(hoje[:4]) - 18) + hoje[4:] if nasc else bool(a.get('menor'))
    resp = a.get('responsavelNome') or (a.get('responsavel') if menor else '') or ''
    contato = fone(a.get('responsavelTelefone'), a.get('responsavel'), a.get('celular')) if menor else fone(a.get('celular'))
    if not contato: continue
    mods = ' '.join(a.get('modalidades') or []).lower()
    k, j = 'kick' in mods, 'jiu' in mods
    def serve(t):
        T = TU[t['id']]
        if bool(T.get('parceiro')) != bool(a.get('turmaParceiro')): return False
        if t['r'] == 'Sub 17' and not menor: return False
        if t['r'] == 'Feminina' and a.get('genero') != 'Feminino': return False
        return j if t['m'] == 'Jiu-Jitsu' else k
    plano = PL.get(a.get('planoId'), {})
    cond = a.get('condicao') or ('bolsista' if a.get('bolsista') else 'normal')
    valor = a.get('valorEspecial') or plano.get('valor') or 0
    if cond == 'isento' or (cond == 'bolsista' and not a.get('valorEspecial')): valor = 0
    if cond == 'desconto' and a.get('descontoPct'): valor = round(valor * (100 - min(100, a['descontoPct'])) / 100, 2)
    # planoInicio é preenchido pela Ingrid; dataInicio e cadastradoEm não servem (foram alterados na importação)
    ini, meses, fim = a.get('planoInicio') or '', plano.get('meses') or 0, ''
    if ini and meses > 1:
        y, m, d = map(int, ini.split('-')); y, m = y + (m - 1 + meses) // 12, (m - 1 + meses) % 12 + 1
        fim = '%04d-%02d-%02d' % (y, m, min(d, calendar.monthrange(y, m)[1]))
    pags = []
    for mes in sorted(PG, reverse=True):
        for key, p in (PG[mes].get('itens') or {}).items():
            if p.get('alunoId') != i or p.get('status') in ('cancelado', 'isento'): continue
            pago = p.get('status') == 'pago'
            pags.append({'id': mes + '/' + key, 'mes': mes, 'tipo': {'avulso': 'Avulso', 'personal': 'Personal'}.get(p.get('tipo'), 'Mensalidade'),
                         'valor': (p.get('valorPago') if pago and p.get('valorPago') is not None else p.get('valor')) or 0, 'venc': p.get('vencimento') or '',
                         **({'pago': p.get('pagoEm') or p.get('vencimento') or '', 'forma': p.get('forma') or ''} if pago else {})})
    compras = [{'nome': v.get('nome'), 'qtd': v.get('qtd') or 1, 'total': v.get('total') or 0, 'data': v.get('data') or ''}
               for m in VD.values() for v in (m.get('itens') or {}).values() if v.get('alunoId') == i and v.get('status') != 'cancelado']
    compras.sort(key=lambda c: c['data'], reverse=True)
    chk = []
    for ds, m in PR.items():
        for p in (m.get('itens') or {}).values():
            if p.get('alunoId') != i or p.get('removido') or p.get('visita'): continue
            T = TU.get(p.get('turmaId'))
            chk.append({'data': ds, 'hora': p.get('hora') or (T or {}).get('inicio') or '', 'aula': 'Personal' if p.get('turmaId') == 'personal' else 'Jiu-Jitsu' if T and jj(T['modalidade']) else 'Kickboxing' if T else 'Treino'})
    grad = [n + ': ' + a[c] for n, c, tem in (('Kickboxing', 'gradKick', k), ('Jiu-Jitsu', 'gradJJ', j)) if tem and a.get(c)]
    out.append({'id': i, 'contato': contato, 'nome': a['nome'], **({'titular': resp} if resp else {}), 'pin': dig(a.get('celular'))[-4:],
                'celular': dig(a.get('celular')), 'email': a.get('email') or '', 'endereco': a.get('endereco') or '', 'emergencia': a.get('emergencia') or '',
                'nascimento': nasc, 'responsavel': resp, 'grad': '. '.join(grad), 'inicio': ini, 'fim': fim, 'dia': a.get('vencimentoDia') or 0,
                'plano': plano.get('nome') or '', 'valor': valor, 'recorrente': 'Cartão recorrente' in (a.get('formasPagamento') or []),
                'modalidades': [n for n, t in (('Kickboxing', k), ('Jiu-Jitsu', j), ('Personal', 'personal' in mods)) if t], 'personal': 'personal' in mods,
                'turmas': [t['id'] for t in turmas if serve(t)], 'pagamentos': pags, 'compras': compras, 'checkins': chk, 'falta': faltam(a, menor)})
if len(out) < 20: sys.exit('Lista curta demais (%d): leitura incompleta? Não enviar.' % len(out))
# Loja: só uniforme e equipamento (a categoria do produto decide); bebida, lanche e outros ficam no balcão.
# Uma linha por produto, com os tamanhos dentro ("Camiseta M" e "Camiseta Clássica G" viram "Camiseta").
# est = quantos há daquele tamanho; 0 aparece no app como encomenda.
TAM = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXGG']
ORDEM = TAM + ['Infantil ' + t for t in ('P', 'M', 'G', '2', '4', '6', '8', '10', '12')]
ROUPA = TAM[:5]                                          # oferecidos em toda peça de uniforme, mesmo sem estoque
SETOR = {'uniforme': 'Uniforme', 'equipamento': 'Equipamento', 'acessorio': 'Equipamento', 'acessorios': 'Equipamento'}
chave = lambda s: ''.join(c for c in unicodedata.normalize('NFD', s.strip().lower()) if not unicodedata.combining(c))
grupos, fotos = {}, {}                                    # fotos: {resumo: imagem}; vão à parte, para o app baixar uma vez só
for i, p in PD.items():
    setor = SETOR.get(chave(p.get('categoria') or ''))
    if not setor or p.get('ativo') is False or not (p.get('preco') or 0) > 0: continue
    et, ts, tot = p.get('estoqueTam') or {}, p.get('tamanhos') or [], max(0, p.get('estoque') or 0)
    nome, base = p['nome'].strip(), i
    fim = nome.split()[-1]
    if fim in TAM and len(nome.split()) > 1:
        nome = ' '.join(nome.split()[:-1]); ts = ts or [fim]; et = et or {fim: tot}
        nome = re.sub(r'\s+cl[áa]ssica$', '', nome, flags=re.I); base = ''
    G = grupos.setdefault(chave(nome), {'nome': nome, 'setor': setor, 'base': base, 'preco': p['preco'], 'op': {}})
    ft = p.get('foto') or ''
    if not G.get('foto') and len(ft) <= 48000 and re.fullmatch(r'data:image/jpeg;base64,[A-Za-z0-9+/=]+', ft):
        G['foto'] = hashlib.sha256(ft.encode()).hexdigest()[:12]; fotos[G['foto']] = ft
    if not ts and setor == 'Uniforme' and not chave(nome).startswith('personaliza'):
        if tot: print('estoque sem tamanho, vai como encomenda: ' + nome, file=sys.stderr)
        continue
    for t in ts or ['']:
        G['op'][t] = {'id': i + ('|' + t if t else ''), 'tam': t, 'preco': p['preco'], 'est': max(0, et.get(t, 0)) if t else tot}
produtos = []
for k, G in sorted(grupos.items(), key=lambda x: (x[1]['setor'] != 'Uniforme', x[0])):
    if G['setor'] == 'Uniforme' and '' not in G['op']:
        for t in ROUPA: G['op'].setdefault(t, {'id': (G['base'] or 'enc-' + k.replace(' ', '-')) + '|' + t, 'tam': t, 'preco': G['preco'], 'est': 0})
    produtos.append({'nome': G['nome'], 'setor': G['setor'], **({'foto': G['foto']} if G.get('foto') else {}), **({'combinar': True} if '' in G['op'] and re.match('luva|caneleira', k) else {}),
                     'opcoes': sorted(G['op'].values(), key=lambda o: ORDEM.index(o['tam']) if o['tam'] in ORDEM else 99)})
# aulas vendidas na loja: avulsa e personal, com o valor da aba Planos do Gordex Studio
aulas = []
for i, p in sorted(PL.items(), key=lambda x: x[1].get('ordem') or 0):
    if p.get('ativo') is False or not (p.get('valor') or 0) > 0 or p.get('tipo') not in ('avulso', 'personal'): continue
    n = chave(p['nome']); ms = [m for m, c in (('Kickboxing', 'kick'), ('Jiu-Jitsu', 'jiu')) if c in n] or ['Kickboxing', 'Jiu-Jitsu']
    pac = re.search(r'(\d+)x/mes', n)
    for m in ms: aulas.append({'id': i + '|' + m, 'tipo': 'avulsa' if p['tipo'] == 'avulso' else 'personal', 'mod': m, 'preco': p['valor'], **({'pacote': int(pac[1])} if pac else {})})
ped = app.get('pedidos') or {}
# comunicado com data (de/ate) só vai ao app nesse período; a execução das 23h58 já vale para o dia seguinte
vale = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=2)).date().isoformat()
avisos = sorted(({**x, 'em': x.get('de') or x.get('em') or ''} for x in (app.get('avisos') or []) if x.get('titulo') and (x.get('de') or '') <= vale <= (x.get('ate') or '9999')), key=lambda x: x['em'], reverse=True)
g = {'segredo': app['segredo'], 'pix': geral.get('pixChave') or '', 'turmas': turmas, 'produtos': produtos, 'aulas': aulas, 'avisos': avisos,
     'eventos': sorted((x for x in (app.get('eventos') or []) if x.get('titulo') and x.get('data') and (x.get('ate') or x['data']) >= hoje), key=lambda x: x['data'] + (x.get('hora') or '')),
     **({'local': app['local']} if (app.get('local') or {}).get('lat') else {}),
     'fechados': sorted(i for i, p in ped.items() if p.get('feito')),
     # cancelados pela academia nos últimos 30 dias: o app mostra ao aluno
     'cancelados': sorted(i for i, p in ped.items() if p.get('feito') and p.get('cancelado') == 'academia' and p['feito'][:10] >= (datetime.date.fromisoformat(hoje) - datetime.timedelta(days=30)).isoformat())}
txt = json.dumps({'geral': g, 'alunos': out, 'fotos': fotos}, ensure_ascii=False, separators=(',', ':'))
open(saida, 'w', encoding='utf-8').write(txt)
maior = max(len(json.dumps(a)) for a in out)
if maior > 45000: sys.exit('Ficha grande demais para a planilha (%d)' % maior)
print('gordex-app-dados ' + hashlib.sha256(txt.encode()).hexdigest()[:10])
print('alunos no app: %d; contas: %d; maior ficha: %d' % (len(out), len({a['contato'] for a in out}), maior), file=sys.stderr)
