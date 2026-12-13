# Amigo secreto da família Nogue

Página única (`public/index.html`) servida por um servidor Node pequeno (`server.js`), com o sorteio guardado no Postgres.

## Como funciona

1. **Entrada do juiz**: só quem tem a senha (`JUDGE_PASSWORD`) organiza o sorteio. Funciona em qualquer aparelho.
2. **Participantes**: nomes e WhatsApp opcional (ou cole uma lista `Nome, telefone`).
3. **Sorteio**: feito no servidor com `crypto.randomInt`. Ninguém tira a si mesmo.
4. **Revelação**, de dois jeitos:
   - no aparelho do juiz: "Vez de FULANO", a pessoa toca em Revelar e vê o cartão (com botão de WhatsApp e de imagem);
   - por link individual (`/r/<código>`): o link tem só um código, o resultado fica no servidor.
5. **Acompanhamento**: o juiz vê quem já recebeu o link, quem abriu e quem já sabe quem tirou, sem ver os pares.
6. **Editar participantes**: corrigir nome ou telefone mantém o sorteio. Adicionar ou tirar alguém pede um sorteio novo.
7. **Refazer o sorteio**: sorteia de novo com as mesmas pessoas. Os links antigos deixam de funcionar.
8. **Resultado (só o juiz)**: escondido. Toque 5 vezes no título (ou abra com `#juiz`). Tem lista, diagrama, cópia e download em CSV.
   Sorteios antigos continuam no banco (`archived_at` preenchido) para auditoria.

## Rodar

Variáveis de ambiente:

| Variável | Obrigatória | O que é |
| --- | --- | --- |
| `DATABASE_URL` | sim | Conexão do Postgres, ex.: `postgres://user:senha@host:5432/banco` |
| `JUDGE_PASSWORD` | sim | Senha do juiz |
| `PORT` | não | Porta HTTP (padrão `3000`) |
| `DATABASE_SSL` | não | `true` para conectar com SSL |

```sh
npm install
DATABASE_URL=postgres://... JUDGE_PASSWORD=... npm start
```

As tabelas (`santa_draws` e `santa_participants`) são criadas sozinhas na primeira vez.

## Coolify

1. No recurso do app, troque o build pack de **Static** para **Dockerfile** (o `Dockerfile` está na raiz).
2. Porta exposta: `3000`.
3. Em Environment Variables, coloque `DATABASE_URL` (use a URL interna do Postgres que já roda no Coolify) e `JUDGE_PASSWORD`.
4. Faça o deploy. O health check fica em `/health`.
