/* ============================================================
   efeitos.js — efeitos sonoros curtos (por ora, só o som de dinheiro entrando no caixa)
   Depende de: config.js (VOLUME_EFEITOS, SOM_MOEDA), musica.js (musica.modo)
   ============================================================ */

// Dois caminhos para o mesmo som: um arquivo de public/sons (moeda.mp3, .wav ou .ogg: o jogador pode pôr o seu,
// veja public/sons/LEIA-ME.md) ou, sem arquivo, um "sino de moeda" sintetizado aqui mesmo. Os efeitos têm um
// AudioContext só deles (a música sintetizada tem o dela e o .mp3 usa <audio>), então o som não depende de qual
// música está tocando. Só o modo 🔇 da música (som desligado) os silencia.
const efeitos = { ctx: null, saida: null, buffer: null, ultimo: -1, fins: [], ultimaNota: -1, tentouArquivo: false };

// Notas da mesma escala (sol, lá, si, ré): qualquer uma soa bem junto da música e a troca evita a repetição enjoativa
const NOTAS_MOEDA = [784, 880, 988, 1175];
// Razões sobre a nota base: compra pequena = 1 nota; média = a nota e a quinta; grande = arpejo subindo
const ACORDES_MOEDA = { 1: [1], 2: [1, 1.5], 3: [1, 1.25, 1.5, 2] };

// Quão "rico" é o som: cresce com o valor e com a quantidade de pagamentos juntos (lote de uma atração cheia)
function nivelDoGanho(valor, quantidade = 1) {
  if (quantidade >= 6 || valor >= SOM_MOEDA.niveis[1]) return 3;
  return valor >= SOM_MOEDA.niveis[0] ? 2 : 1;
}

// O navegador só libera o áudio depois de um clique ou tecla; por isso o contexto nasce sob demanda
function contextoEfeitos() {
  if (efeitos.ctx) return efeitos.ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { efeitos.ctx = new AC(); } catch { return null; }
  efeitos.saida = efeitos.ctx.createGain();
  efeitos.saida.gain.value = VOLUME_EFEITOS;
  efeitos.saida.connect(efeitos.ctx.destination);
  return efeitos.ctx;
}

// Uma nota de sino: a fundamental (seno) mais um parcial "inarmônico" (2,76x) bem baixo, que dá o brilho de metal.
// Começa em 4 ms (sem estalo) e cai exponencialmente (o ouvido ouve a queda como natural).
function notaDeSino(ctx, destino, t, freq, pico, dur) {
  for (const [razao, peso, d] of [[1, 1, dur], [2.76, 0.22, dur * 0.5]]) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq * razao;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(pico * peso, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g); g.connect(destino);
    o.start(t); o.stop(t + d + 0.02);
  }
}

// Agenda o som de moeda em `destino` a partir de `quando` e devolve quanto ele dura (s)
function sintetizarMoeda(ctx, destino, quando, nivel, base) {
  const razoes = ACORDES_MOEDA[nivel] || ACORDES_MOEDA[1];
  const passo = nivel === 3 ? 0.055 : 0.07;                       // s entre as notas
  const dur = nivel === 1 ? 0.30 : nivel === 2 ? 0.38 : 0.50;     // duração de cada nota
  const pico = nivel === 1 ? 0.32 : 0.28;                          // mais notas somam: cada uma um pouco mais baixa
  // "tink" metálico: uma batida curtíssima e aguda que cai de tom, para o som ter ataque de moeda
  const tink = ctx.createOscillator(), g = ctx.createGain();
  tink.type = 'sine';
  tink.frequency.setValueAtTime(3400, quando);
  tink.frequency.exponentialRampToValueAtTime(2000, quando + 0.02);
  g.gain.setValueAtTime(0.0001, quando);
  g.gain.exponentialRampToValueAtTime(0.10, quando + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, quando + 0.03);
  tink.connect(g); g.connect(destino);
  tink.start(quando); tink.stop(quando + 0.04);
  razoes.forEach((r, i) => notaDeSino(ctx, destino, quando + i * passo, base * r, pico, dur));
  return (razoes.length - 1) * passo + dur + 0.05;
}

// Toca o som de dinheiro entrando. `pan` (-1 esquerda ... 1 direita) e `volume` (0 a 1) vêm da posição na tela
// (ver ganhos.js). Devolve false se não tocou (som desligado, sem áudio, ou limite de sons por segundo).
function tocarMoeda({ valor, quantidade = 1, pan = 0, volume = 1 }) {
  if (musica.modo === 'desligada') return false;
  const ctx = contextoEfeitos();
  if (!ctx) return false;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const agora = ctx.currentTime;
  efeitos.fins = efeitos.fins.filter(f => f > agora);   // vozes que ainda estão soando
  // Com centenas de convidados pagando, tocar tudo viraria ruído: no máximo ~14 sons por segundo e 8 ao mesmo
  // tempo. O texto flutuante aparece sempre; só o som é limitado.
  if (agora - efeitos.ultimo < SOM_MOEDA.intervaloMin || efeitos.fins.length >= SOM_MOEDA.vozesMax) return false;
  efeitos.ultimo = agora;
  const nivel = nivelDoGanho(valor, quantidade);

  // Cadeia: sons -> filtro (tira o agudo áspero) -> volume do evento -> posição esquerda/direita -> saída geral
  const filtro = ctx.createBiquadFilter();
  filtro.type = 'lowpass'; filtro.frequency.value = 5000;
  const ganho = ctx.createGain();
  ganho.gain.value = volume;
  filtro.connect(ganho);
  let ponta = ganho;
  if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; ganho.connect(p); ponta = p; }
  ponta.connect(efeitos.saida);

  let duracao;
  if (efeitos.buffer) {   // arquivo do jogador: um pouco mais agudo nas compras grandes, com leve variação
    const fonte = ctx.createBufferSource();
    fonte.buffer = efeitos.buffer;
    fonte.playbackRate.value = 1 + (nivel - 1) * 0.06 + (Math.random() - 0.5) * 0.04;
    fonte.connect(ganho);
    fonte.start(agora);
    duracao = efeitos.buffer.duration / fonte.playbackRate.value;
  } else {
    let i;
    do { i = Math.floor(Math.random() * NOTAS_MOEDA.length); } while (i === efeitos.ultimaNota && NOTAS_MOEDA.length > 1);
    efeitos.ultimaNota = i;
    duracao = sintetizarMoeda(ctx, filtro, agora, nivel, NOTAS_MOEDA[i]);
  }
  efeitos.fins.push(agora + duracao);
  return true;
}

// Procura public/sons/moeda.(mp3|wav|ogg) pela API e decodifica. Sem arquivo (ou com arquivo ruim), fica o sintetizado.
async function carregarSomMoeda() {
  if (efeitos.tentouArquivo) return;
  efeitos.tentouArquivo = true;
  try {
    const r = await fetch('/api/sons');
    if (!r.ok) return;
    const existentes = await r.json();
    const nome = SOM_MOEDA.arquivos.find(n => existentes.includes(n));
    if (!nome) return;
    const resp = await fetch('sons/' + encodeURIComponent(nome));
    if (!resp.ok) return;
    const ctx = contextoEfeitos();
    if (ctx) efeitos.buffer = await ctx.decodeAudioData(await resp.arrayBuffer());
  } catch { /* arquivo corrompido, formato que o navegador não abre ou servidor fora do ar */ }
}

function prepararEfeitos() {
  const ctx = contextoEfeitos();
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  carregarSomMoeda();
}

// Chamada em main.js: prepara o áudio na primeira interação (clique ou tecla) para o 1º som não atrasar
function iniciarEfeitos() {
  addEventListener('pointerdown', prepararEfeitos, { once: true, capture: true });
  addEventListener('keydown', prepararEfeitos, { once: true, capture: true });
}
