/* ============================================================
   ganhos.js — o dinheiro que entra no caixa vira som e um texto flutuante ("+$5")
   Depende de: config.js (GANHO), estado.js, objetos.js, efeitos.js, utils.js
   ============================================================ */

// Todo pagamento de convidado (pagar e pagarEntrada, em financas.js) chama registrarGanho. Pagamentos no MESMO
// lugar dentro de GANHO.janela viram um lote só: no embarque da montanha-russa, 12 passageiros pagam no mesmo
// instante e aparece "+$96" com um som, em vez de 12 textos empilhados. O relógio aqui é o REAL (tempoReal):
// o efeito dura o mesmo em qualquer velocidade e termina de animar com o jogo pausado.
// Nada disto entra no save: são só efeitos de tela.

function textoGanho(valor) {
  return '+' + (Number.isInteger(valor) ? moedaCurta(valor) : moeda(valor));
}

// Onde o dinheiro entrou, em coordenadas do mundo: o centro da pegada do objeto (ancora) ou o portão (ancora = null).
// `alt` é a altura do objeto (a mesma do rótulo da fila): o texto nasce na metade dela e sobe, ficando abaixo do rótulo.
function posicaoDoGanho(ancora) {
  if (!ancora) {
    const c = gradeParaMundo(ENTRADA.gx + 0.5, ENTRADA.gy + 0.5);
    return { chave: 'portao', x: c.x, y: c.y, alt: 90 };
  }
  const o = objetoEm(ancora.gx, ancora.gy);   // pode ser null se o objeto foi demolido no meio do lote
  const { w, h } = o ? tamanhoDe(o.chave, rotacaoDe(o.gx, o.gy)) : { w: 1, h: 1 };
  const c = gradeParaMundo(ancora.gx + w / 2, ancora.gy + h / 2);
  return { chave: chaveAtr(ancora.gx, ancora.gy), x: c.x, y: c.y, alt: (o && OBJETOS[o.chave].altura) || 70 };
}

function registrarGanho(valor, ancora) {
  if (!(valor > 0)) return;   // serviço grátis: nada entra no caixa, então nada de som nem texto
  const pos = posicaoDoGanho(ancora);
  const lote = ganhos.pendentes.get(pos.chave);
  if (lote) { lote.valor = arred(lote.valor + valor); lote.n++; return; }
  ganhos.pendentes.set(pos.chave, { ...pos, valor, n: 1, abertura: tempoReal });
}

// A janela do lote fechou: cria o texto (ou soma ao mais novo, se já há muitos sobre o mesmo lugar) e toca o som
function fecharLote(l) {
  const doLugar = ganhos.textos.filter(t => t.chave === l.chave);
  if (doLugar.length >= GANHO.maxPorLugar) {
    const t = doLugar[doLugar.length - 1];
    t.valor = arred(t.valor + l.valor); t.rotulo = textoGanho(t.valor);
  } else {
    const n = ganhos.slots.get(l.chave) || 0;
    ganhos.slots.set(l.chave, n + 1);
    ganhos.textos.push({
      chave: l.chave, x: l.x, y: l.y, alt: l.alt, valor: l.valor, rotulo: textoGanho(l.valor), nascimento: tempoReal,
      dx: [0, -22, 22][n % 3],                  // textos seguidos no mesmo lugar não se sobrepõem: esquerda, centro, direita
      fase: Math.random() * Math.PI * 2,        // cada texto balança num ritmo próprio
    });
    if (ganhos.textos.length > GANHO.maxTotal) ganhos.textos.shift();
  }
  // Som: a posição na tela dá o lado (esquerda/direita) e deixa mais baixo o que acontece fora da vista
  const sx = camera.x + l.x * camera.zoom, sy = camera.y + (l.y - l.alt / 2) * camera.zoom;
  const dentro = sx >= 0 && sx <= innerWidth && sy >= 0 && sy <= innerHeight;
  const pan = Math.max(-1, Math.min(1, (sx - innerWidth / 2) / (innerWidth / 2))) * 0.6;
  tocarMoeda({ valor: l.valor, quantidade: l.n, pan, volume: dentro ? 1 : 0.4 });
}

// Chamada a cada quadro (main.js): fecha os lotes vencidos e recolhe os textos que já terminaram
function atualizarGanhos() {
  for (const [chave, l] of ganhos.pendentes)
    if (tempoReal - l.abertura >= GANHO.janela) { ganhos.pendentes.delete(chave); fecharLote(l); }
  for (let i = ganhos.textos.length - 1; i >= 0; i--)
    if (tempoReal - ganhos.textos[i].nascimento > GANHO.duracao) ganhos.textos.splice(i, 1);
  if (!ganhos.textos.length) ganhos.slots.clear();
}

function limparGanhos() {
  ganhos.pendentes.clear(); ganhos.textos.length = 0; ganhos.slots.clear();
}
