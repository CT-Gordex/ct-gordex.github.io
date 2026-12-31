"""Leva os pedidos do app dos alunos e quem já criou senha para o Gordex Studio, e a lista de quem já está no app.
uso: python3 -I pedidos.py planilha.xlsx config dados.json   (config: saída de db_list; dados.json: gerado por gerar_app.py)
Imprime o JSON a mesclar (op merge) em config/app, ou {} se não há nada novo. Nunca devolve senhas nem sessões."""
import json, sys
import openpyxl
def aba(wb, n):
    if n not in wb.sheetnames: return []
    ls = [['' if c is None else str(c) for c in r] for r in wb[n].iter_rows(values_only=True)]
    return [dict(zip(ls[0], l)) for l in ls[1:] if l and l[0]] if ls else []
app = {}
for l in open(sys.argv[2], encoding='utf-8'):
    if '{' in l:
        try: x = json.loads(l[l.index('{'):])
        except ValueError: continue
        if x.get('id') == 'app': app = x.get('data') or {}
wb = openpyxl.load_workbook(sys.argv[1], read_only=True)
tem, novo = app.get('pedidos') or {}, {}
for p in aba(wb, 'App pedidos'):
    if p['situacao'] == 'novo' and p['id'] not in tem:
        novo[p['id']] = {'quando': p['quando'], 'alunoId': p['aluno'], 'tipo': p['tipo'], 'detalhe': json.loads(p['detalhe'])}
    if p['situacao'] == 'cancelado' and p['id'] in tem and not tem[p['id']].get('feito'):
        novo[p['id']] = {'feito': p['quando'], 'cancelado': True}
contas = {a['contato']: a['criado'] for a in aba(wb, 'App acessos') if a.get('senha')}
alunos = json.load(open(sys.argv[3], encoding='utf-8'))['alunos']
senha = {a['id']: contas[a['contato']] for a in alunos if a['contato'] in contas}
senha = {i: d for i, d in senha.items() if (app.get('comSenha') or {}).get(i) != d}
# noApp: quem já está no app e com que celular; o Gordex Studio só libera o link de quem está aqui
foi, vai = app.get('noApp') or {}, {a['id']: a['contato'] for a in alunos}
muda = {**{i: c for i, c in vai.items() if foi.get(i) != c}, **{i: {'__delete__': True} for i in foi if i not in vai}}
print(json.dumps({**({'noApp': muda} if muda else {}), **({'pedidos': novo} if novo else {}), **({'comSenha': senha} if senha else {})}, ensure_ascii=False, indent=1))
