Efeitos sonoros do jogo
=======================

**moeda.mp3** (opcional): toca toda vez que entra dinheiro no caixa, ou seja, quando um convidado paga numa
loja, no banheiro (se tiver preço), numa atração ou o ingresso do parque. Sem esse arquivo, o jogo usa um
som de moeda sintetizado.

- Nomes aceitos: `moeda.mp3`, `moeda.wav` ou `moeda.ogg` (nessa ordem de preferência).
- Duração: curta, de 0,2 a 1 segundo. Sons longos se sobrepõem quando muitos convidados pagam juntos.
- Dica: corte o silêncio do começo do arquivo, senão o som parece atrasado em relação ao texto "+$".
- O jogo varia levemente o tom a cada toque e deixa o som um pouco mais agudo nas compras grandes.
- Não precisa reiniciar o servidor: recarregue a página.
- Volume: `VOLUME_EFEITOS` em `public/js/config.js`. O botão 🔇 (som desligado) também silencia os efeitos.
- O texto flutuante ("+$5") não depende do som: ele aparece sempre.
