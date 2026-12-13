# Amigo secreto da família Nogue

App simples (um único `index.html`, sem servidor) para sortear o amigo secreto.

1. **Participantes**: cadastre nomes e, se quiser, o WhatsApp de cada um (ou cole uma lista `Nome, telefone`).
2. **Sorteio**: ninguém tira a si mesmo. O sorteio usa `crypto.getRandomValues` e fica salvo no navegador.
3. **Revelação**: o app mostra o nome de quem é a vez; a pessoa toca em "Revelar" e vê quem tirou.
   Com WhatsApp, aparece o botão "Enviar pelo WhatsApp" (link `wa.me` com a mensagem pronta). Sem WhatsApp, o cartão serve para tirar print.
4. **Resultado**: lista e diagrama de quem tirou quem, com opções de copiar (texto/CSV) e baixar, para auditoria.

Para usar, abra o `index.html` no navegador (ou publique no GitHub Pages).
