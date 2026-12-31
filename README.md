# Gordex Studio (CT Gordex)

Sistema de gestão da academia: alunos, pagamentos, check-in, financeiro.
Site estático (GitHub Pages) + banco Supabase com login. **Este repositório contém só o código — nenhum dado de aluno.**

## App dos alunos

- `app/`: telas que o aluno abre no celular (GitHub Pages). Não têm dados: tudo vem do servidor depois do login.
- `servidor/app.gs`: servidor, no mesmo projeto do Google Apps Script do check-in por QR.
- `servidor/gerar_app.py` e `servidor/pedidos.py`: levam os dados do Gordex Studio para o app e trazem os pedidos de volta.
