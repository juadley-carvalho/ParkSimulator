// tests/smoke.js — teste de fumaça do Parque de Diversões.   Uso:  npm test
//
// Sobe o servidor numa porta livre (com os saves numa pasta temporária), abre o jogo no jsdom (um navegador
// simulado: sem janela, sem GPU) e confere as áreas de maior risco: API de saves, carga da página, modo livre,
// simulação de 5 meses, estilo visual (retrô), dinheiro que entra (texto flutuante e som), construção e rotação, salvar/carregar, cenários, quebra e conserto e o desenho de
// todas as atrações em todas as rotações.
//
// Como o jogo é feito de scripts clássicos com escopo global, o teste "dirige" o jogo chamando as próprias
// funções dele (simular, construir, aplicar...) por window.eval, sem esperar o relógio real: o
// requestAnimationFrame é desligado e o tempo do jogo avança só quando o teste manda.
//
// O canvas é falso (um Proxy que aceita qualquer chamada): ele só garante que desenhar() não lança
// exceção. Para CONFERIR o visual, abra o jogo no navegador.

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const RAIZ = path.resolve(__dirname, '..');
const esperar = ms => new Promise(r => setTimeout(r, ms));

// ---------- mini executor de testes ----------
let total = 0, falhas = 0;
function ok(nome, condicao, detalhe = '') {
  total++;
  if (!condicao) falhas++;
  console.log(`  ${condicao ? 'ok   ' : 'FALHA'} ${nome}${!condicao || detalhe ? ` → ${detalhe}` : ''}`);
}
async function secao(titulo, fn) {
  console.log(`\n${titulo}`);
  try { await fn(); } catch (e) { total++; falhas++; console.log(`  FALHA exceção na seção: ${(e && e.stack) || e}`); }
}

// ---------- servidor ----------
async function portaLivre() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}
async function subirServidor() {
  const porta = await portaLivre();
  const pastaSaves = fs.mkdtempSync(path.join(os.tmpdir(), 'parque-teste-'));
  const proc = spawn(process.execPath, ['server.js'], { cwd: RAIZ, env: { ...process.env, PORT: String(porta), SAVES_DIR: pastaSaves }, stdio: 'ignore' });
  const base = `http://localhost:${porta}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/')).ok) return { base, proc, pastaSaves }; } catch { /* ainda subindo */ }
    await esperar(200);
  }
  proc.kill();
  throw new Error('o servidor não subiu');
}

// ---------- jogo no jsdom ----------
let ultimoSetTransform = null;   // o que desenhar() pediu ao canvas: confere a escala do estilo visual
let textosDesenhados = [];      // cada fillText: texto, posição, fonte e transparência NO MOMENTO de desenhar
const ctxEstado = { font: '', globalAlpha: 1 };
function ctxFalso() {   // aceita qualquer chamada e qualquer propriedade; measureText devolve uma largura
  const f = new Proxy(function () {}, {
    get: (_, nome) => {
      if (nome === 'measureText') return () => ({ width: 40 });
      if (nome === 'setTransform') return (...a) => { ultimoSetTransform = a; return f; };
      if (nome === 'fillText') return (texto, x, y) => { textosDesenhados.push({ texto, x, y, fonte: ctxEstado.font, alfa: ctxEstado.globalAlpha }); return f; };
      return f;
    },
    set: (_, nome, valor) => { if (nome in ctxEstado) ctxEstado[nome] = valor; return true; },
    apply: () => f,
  });
  return f;
}

async function abrirJogo(base) {
  const problemas = [];   // erros de JS, console.error e console.warn do jogo
  const alertas = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => problemas.push(`erro: ${String((e.detail && e.detail.stack) || e.message).split('\n')[0]}`));
  vc.on('error', (...a) => problemas.push(`console.error: ${a.join(' ')}`));
  vc.on('warn', (...a) => problemas.push(`console.warn: ${a.join(' ')}`));
  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      const ctx = ctxFalso();
      w.HTMLCanvasElement.prototype.getContext = () => ctx;
      w.fetch = (url, opcoes) => fetch(new URL(url, base), opcoes);   // o jsdom não tem fetch
      w.requestAnimationFrame = () => 0;                               // o tempo só anda quando o teste manda
      w.confirm = () => true;
      w.alert = m => alertas.push(String(m));
      Object.assign(w.HTMLMediaElement.prototype, { play: () => Promise.resolve(), pause() {}, load() {} });
      w.addEventListener('unhandledrejection', e => problemas.push(`promessa rejeitada: ${e.reason}`));
    },
  });
  const w = dom.window;
  const run = codigo => w.eval(codigo);
  for (let i = 0; i < 100 && run("typeof fase === 'undefined' || document.querySelectorAll('#listaCenarios > *').length === 0"); i++) await esperar(100);

  // Funções auxiliares DENTRO do jogo (têm acesso ao escopo global dele)
  run(`
    window.__passo = (n, dt = 0.1) => { for (let i = 0; i < n; i++) simular(dt); };
    window.__achaLivre = (chave, rot = 0, aPartirDe = 0) => {       // primeiro lugar onde a construção é permitida
      for (let gy = aPartirDe; gy < MAPA; gy++) for (let gx = 0; gx < MAPA; gx++) if (podeConstruir(chave, gx, gy, rot)) return { gx, gy };
      return null;
    };
    window.__nan = () => {                                           // valores numéricos inválidos no estado
      const ruins = [], olha = (o, nome) => { for (const k in o) if (typeof o[k] === 'number' && !Number.isFinite(o[k])) ruins.push(nome + '.' + k); };
      olha(fin, 'fin'); olha(avaliacao, 'avaliacao'); olha(stats, 'stats');
      convidados.forEach(g => { olha(g, 'convidado'); olha(g.n, 'convidado.n'); });
      funcionarios.forEach(f => olha(f, 'funcionario'));
      for (const a of atracoes.values()) olha(a, 'atracao');
      return ruins;
    };
    window.__invariantes = () => {                                   // estados que não podem existir
      const e = [];
      for (const a of atracoes.values()) {
        a.fila.forEach(g => { if (g.estado !== 'esperando') e.push('fila com convidado ' + g.estado); if (!convidados.includes(g)) e.push('fila com fantasma'); });
        a.passageiros.forEach(g => { if (g.estado !== 'brincando') e.push('passageiro ' + g.estado); if (!convidados.includes(g)) e.push('passageiro fantasma'); });
      }
      const nasAtracoes = new Set([...atracoes.values()].flatMap(a => [...a.fila, ...a.passageiros]));
      convidados.forEach(g => {
        if ((g.estado === 'esperando' || g.estado === 'brincando') && !nasAtracoes.has(g)) e.push('convidado preso em ' + g.estado);
        if (g.estado === 'usando' && !(g.uso && g.uso.def)) e.push('usando sem serviço');
      });
      return e;
    };
    window.__foto = () => JSON.stringify({                           // resumo comparável do estado (para salvar/carregar)
      MAPA, mapa, objetos, rotacoes: [...rotacoes], gestao: [...gestao],
      fin: { caixa: fin.caixa, divida: fin.divida, juros: fin.juros, mes: fin.mes, tMes: +fin.tMes.toFixed(3) },
      conv: convidados.length, func: funcionarios.map(f => [f.funcao, f.nome]), tempo: +tempo.toFixed(3), sairam: stats.sairam,
      atr: [...atracoes].map(([k, a]) => [k, a.fase, a.fila.length, a.passageiros.length, a.quebrada, +a.desgaste.toFixed(3)]),
    });
  `);
  return { w, run, problemas, alertas, fechar: () => w.close() };
}

// ---------- os testes ----------
(async () => {
  const servidor = await subirServidor();
  const { base } = servidor;
  process.on('exit', () => { try { servidor.proc.kill(); } catch { /* já encerrou */ } });
  const json = async (rota, opcoes) => { const r = await fetch(base + rota, opcoes); let corpo = null; try { corpo = await r.json(); } catch { /* sem corpo */ } return { status: r.status, corpo }; };
  const put = (id, corpo) => json('/api/saves/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });

  await secao('Servidor e API', async () => {
    const pagina = await fetch(base + '/');
    ok('a página inicial responde', pagina.ok && (await pagina.text()).includes('<canvas'));
    ok('lista de saves começa vazia', JSON.stringify((await json('/api/saves')).corpo) === '[]');
    ok('id com "../" é recusado (400)', (await json('/api/saves/..%2F..%2Fetc')).status === 400);
    ok('save inexistente = 404', (await json('/api/saves/nao-existe')).status === 404);
    ok('corpo inválido = 400', (await put('x', { a: 1 })).status === 400);
    ok('rota desconhecida em /api = 404 em JSON', (await json('/api/xyz')).status === 404);
    const sons = await json('/api/sons');
    ok('/api/sons lista só arquivos de áudio (não o LEIA-ME)', sons.status === 200 && Array.isArray(sons.corpo) && !sons.corpo.includes('LEIA-ME.md'), JSON.stringify(sons.corpo));
    const pastaSons = path.join(RAIZ, 'public', 'sons');
    const temporarios = ['zz-teste.mp3', 'zz-teste.WAV', 'zz-teste.txt'].map(n => path.join(pastaSons, n));
    try {
      temporarios.forEach(f => fs.writeFileSync(f, 'x'));
      const lista = (await json('/api/sons')).corpo;
      ok('...inclui .mp3 e .wav (qualquer caixa) e ignora outros tipos', lista.includes('zz-teste.mp3') && lista.includes('zz-teste.WAV') && !lista.includes('zz-teste.txt'), JSON.stringify(lista));
    } finally { temporarios.forEach(f => fs.rmSync(f, { force: true })); }
    const musicas = await json('/api/musicas');
    ok('/api/musicas devolve uma lista', musicas.status === 200 && Array.isArray(musicas.corpo));
  });

  const jogo = await abrirJogo(base);
  const { run, w } = jogo;

  await secao('Carga da página', async () => {
    ok('nenhum erro de JavaScript ao carregar', jogo.problemas.length === 0, jogo.problemas.join(' | '));
    ok('começa na tela inicial (fase "menu")', run("fase === 'menu' && document.getElementById('modalInicio').classList.contains('aberto')"));
    ok('todos os cenários aparecem na lista', run("document.querySelectorAll('#listaCenarios > *').length") === run('CENARIOS.length'), `${run('CENARIOS.length')} esperados`);
  });

  await secao('Modo livre', async () => {
    run("document.getElementById('btnModoLivre').click()");
    ok('o jogo começa (fase "jogando", mapa 24×24)', run("fase === 'jogando' && MAPA === 24"));
    ok('a entrada fica sobre um caminho', run("ehCaminho(ENTRADA.gx, ENTRADA.gy)"));
    ok('o parque inicial foi construído pelas regras do jogador', run('atracoes.size > 0 && gestao.size > 0') && jogo.problemas.length === 0, jogo.problemas.join(' | '));
    ok('a barra tem um cartão para cada objeto do catálogo', run("Object.keys(OBJETOS).every(k => ITENS_BARRA.some(i => i.camada === 'objeto' && i.chave === k))"));
  });

  await secao('Simulação de 5 meses (modo livre)', async () => {
    run('__passo(15000)');   // 15 000 passos de 0,1 s = 1 500 s de jogo = 5 meses
    ok('o relógio andou até o 5º mês', run('fin.mes') >= 5, `mês ${run('fin.mes')}`);
    ok('nenhum valor numérico inválido (NaN/Infinity)', run('__nan().length') === 0, JSON.stringify(run('__nan().slice(0, 5)')));
    ok('nenhum estado incoerente de convidados/filas', run('__invariantes().length') === 0, JSON.stringify(run('__invariantes().slice(0, 5)')));
    ok('convidados chegaram e também saíram', run('convidados.length > 0 && stats.sairam > 0'), `${run('convidados.length')} no parque, ${run('stats.sairam')} saíram`);
    ok('houve receita nos objetos', run('[...gestao.values()].reduce((s, d) => s + d.receita, 0) > 0'));
    ok('a avaliação fica entre 0 e 999', run('avaliacao.nota >= 0 && avaliacao.nota <= 999'), `nota ${run('Math.round(avaliacao.nota)')}`);
    ok('o balanço do mês foi registrado', run('!!fin.balanco && Number.isFinite(fin.balanco.receita)'));
    run('desenhar()');
    ok('desenhar() não lança exceção', jogo.problemas.length === 0, jogo.problemas.join(' | '));
  });

  await secao('Estilo visual (original e retrô)', async () => {
    run('novoJogoLivre()');
    const ids = run('ESTILOS_VISUAIS.map(e => e.id)');
    ok('o original é o padrão (primeiro da lista, escala 1)', ids[0] === 'original' && run('ESTILOS_VISUAIS[0].escala') === 1 && run('escalaPixel') === 1);
    ok('há pelo menos um estilo retrô', ids.length >= 2 && run('ESTILOS_VISUAIS.some(e => e.escala > 1)'));
    // pontos de tela que o mouse "aponta": não podem mudar com o estilo (câmera e mouse ficam em pixels de tela)
    run("window.__celulas = () => JSON.stringify([[100, 100], [400, 300], [640, 500], [900, 120]].map(([x, y]) => telaParaGrade(x, y)))");
    const celulasOriginal = run('__celulas()');
    // espia o contorno de 1 px entre os tiles (some no retrô, onde viraria pontilhado)
    run("window.__poligonoOriginal = poligono; window.__cores = new Set(); window.poligono = (p, cor, contorno) => { window.__cores.add(cor); if (contorno === 'rgba(0,0,0,0.12)') window.__contornos++; return window.__poligonoOriginal(p, cor, contorno); }");
    const cv = w.document.getElementById('tela');
    for (const id of ids) {
      const e = run(`ESTILOS_VISUAIS.find(e => e.id === '${id}')`);
      run(`aplicarEstiloVisual('${id}')`);
      run('window.__contornos = 0; window.__cores = new Set(); desenhar()');
      const fator = run('fatorCanvas()');
      ok(`${id}: o canvas tem 1/${e.escala} da resolução da tela`, cv.width === Math.round(w.innerWidth * fator) && Math.abs(fator * e.escala - (w.devicePixelRatio || 1)) < 1e-9, `${cv.width}×${cv.height}`);
      ok(`${id}: desenhar() usa o mesmo fator na transformação`, !!ultimoSetTransform && Math.abs(ultimoSetTransform[0] - fator) < 1e-9 && Math.abs(ultimoSetTransform[3] - fator) < 1e-9);
      ok(`${id}: as classes do canvas (pixelado, paleta-retro) seguem a escala`, cv.classList.contains('pixelado') === (e.escala > 1) && cv.classList.contains('paleta-retro') === (e.escala > 1 && e.paleta));
      ok(`${id}: o contorno entre tiles ${e.escala > 1 ? 'some' : 'continua'}`, (run('__contornos') > 0) === (e.escala === 1), `${run('__contornos')} chamadas`);
      const usadas = run('[...__cores]'), esperadas = run(e.escala > 1 ? 'TIPOS.GRAMA.corRetro' : 'TIPOS.GRAMA.cor');
      ok(`${id}: a grama usa o par de tons do estilo (${e.escala > 1 ? 'corRetro' : 'cor'})`, esperadas.every(c => usadas.includes(c)), usadas.slice(0, 4).join(' '));
      ok(`${id}: o mouse continua apontando para os mesmos tiles`, run('__celulas()') === celulasOriginal);
      ok(`${id}: a escolha fica salva`, w.localStorage.getItem(run('CHAVE_ESTILO')) === id);
    }
    // O filtro #retro (index.html) reduz os níveis de cor. O quadriculado só aparece se cada par `corRetro` continuar
    // distinto DEPOIS do filtro; simulamos o filtro lendo as tabelas do próprio HTML (feFuncDiscrete).
    const tabelas = ['R', 'G', 'B'].map(c => w.document.querySelector(`#retro feFunc${c}`).getAttribute('tableValues').trim().split(/\s+/).map(Number));
    const filtrado = hex => [1, 3, 5].map((i, canal) => { const n = tabelas[canal].length; return tabelas[canal][Math.min(Math.floor(parseInt(hex.slice(i, i + 2), 16) / 255 * n), n - 1)]; }).join();
    const pares = run('Object.entries(TIPOS).map(([k, t]) => [k, t.corRetro])');
    ok('todo terreno tem um par corRetro', pares.every(([, par]) => Array.isArray(par) && par.length === 2), pares.map(([k]) => k).join(', '));
    ok('depois do filtro de paleta os dois tons de cada terreno continuam distintos (o quadriculado aparece)', pares.every(([, [a, b]]) => filtrado(a) !== filtrado(b)), pares.map(([k, [a, b]]) => `${k}: ${filtrado(a)} / ${filtrado(b)}`).join(' | '));
    ok('...e os terrenos continuam distintos entre si', new Set(pares.flatMap(([, [a, b]]) => [filtrado(a), filtrado(b)])).size === pares.length * 2);
    run("aplicarEstiloVisual('original')");
    const vistos = [];
    for (let i = 0; i < ids.length; i++) { run("document.getElementById('btnEstilo').click()"); vistos.push(run('estiloAtual().id')); }
    ok('o botão 🎨 percorre os estilos em ciclo e volta ao original', vistos.join() === [...ids.slice(1), ids[0]].join(), vistos.join());
    ok('o botão (compacto) mostra o ícone e a dica diz o estilo atual e o próximo', run("document.getElementById('btnEstilo').textContent").startsWith('🎨') && run("document.getElementById('btnEstilo').title").includes(run('estiloAtual().nome')) && run("document.getElementById('btnEstilo').title").includes('clique'));
    // robustez: valor desconhecido e localStorage bloqueado (modo privado, política do navegador)
    w.localStorage.setItem(run('CHAVE_ESTILO'), 'estilo-que-nao-existe');
    ok('valor salvo desconhecido cai no padrão', run('estiloSalvo()') === 'original');
    const desconhecido = run("(() => { try { aplicarEstiloVisual('estilo-que-nao-existe'); return escalaPixel; } catch (e) { return 'erro: ' + e.message; } })()");
    ok('aplicar um estilo desconhecido usa o padrão, sem erro', desconhecido === 1, String(desconhecido));
    run("window.__st = { g: Storage.prototype.getItem, s: Storage.prototype.setItem }; Storage.prototype.getItem = () => { throw new Error('bloqueado'); }; Storage.prototype.setItem = () => { throw new Error('bloqueado'); }");
    const bloqueado = run("(() => { try { aplicarEstiloVisual('retro3'); return estiloSalvo() === 'original' && escalaPixel === 3; } catch (e) { return 'erro: ' + e.message; } })()");
    ok('localStorage bloqueado não derruba o estilo (vale só na sessão)', bloqueado === true, String(bloqueado));
    run("Storage.prototype.getItem = __st.g; Storage.prototype.setItem = __st.s; window.poligono = window.__poligonoOriginal; aplicarEstiloVisual('original')");
    ok('nenhum erro durante a troca de estilos', jogo.problemas.length === 0, jogo.problemas.join(' | '));
  });

  await secao('Dinheiro que entra no caixa: texto flutuante', async () => {
    run('novoJogoLivre()');
    run('semear(1, [ENTRADA.gx, ENTRADA.gy]); window.__g = convidados[0]; __g.dinheiro = 1e6;');
    run(`window.__sons = []; window.__tocarOriginal = tocarMoeda; window.tocarMoeda = p => { __sons.push(p); return true; };
         window.__avanca = s => { tempoReal += s; atualizarGanhos(); };
         window.__achaObjeto = fn => { for (const k of gestao.keys()) { const [x, y] = k.split(',').map(Number); if (fn(OBJETOS[objetos[y][x]])) return { gx: x, gy: y, chave: objetos[y][x] }; } return null; };
         window.__zera = () => { limparGanhos(); __sons.length = 0; };`);
    const JANELA = run('GANHO.janela'), DUR = run('GANHO.duracao');
    const atr = run("(() => { const k = [...atracoes.keys()][0]; const [gx, gy] = k.split(',').map(Number); return { gx, gy, chave: objetos[gy][gx] }; })()");
    const loja = run('__achaObjeto(o => o && o.servicos && o.servicos.comida)');
    const banheiro = run('__achaObjeto(o => o && o.servicos && o.servicos.banheiro)');
    const banco = run('__achaObjeto(o => o && o.servicos && o.servicos.descanso)');
    ok('o parque inicial tem atração, loja, banheiro e banco para testar', !!atr && !!loja && !!banheiro && !!banco);
    const ancora = o => `{ gx: ${o.gx}, gy: ${o.gy} }`;

    // 1) uma compra numa atração
    run('__zera()');
    run(`pagar(__g, ${ancora(atr)}, 'diversao', 5)`);
    ok('o lote só fecha depois da janela (nada aparece no mesmo instante)', run('ganhos.textos.length') === 0 && run('ganhos.pendentes.size') === 1);
    run(`__avanca(${JANELA + 0.01})`);
    const texto = run('ganhos.textos[0]');
    ok('atração: aparece "+$5" e toca um som com o valor', run('ganhos.textos.length') === 1 && texto.rotulo === '+$5' && run('__sons.length') === 1 && run('__sons[0].valor') === 5 && run('__sons[0].quantidade') === 1);
    const esperado = run(`(() => { const { w, h } = tamanhoDe('${atr.chave}', rotacaoDe(${atr.gx}, ${atr.gy})); const c = gradeParaMundo(${atr.gx} + w / 2, ${atr.gy} + h / 2); return { x: c.x, y: c.y, alt: OBJETOS['${atr.chave}'].altura || 70 }; })()`);
    ok('o texto nasce no centro da pegada da atração, na altura do rótulo da fila', Math.abs(texto.x - esperado.x) < 1e-6 && Math.abs(texto.y - esperado.y) < 1e-6 && texto.alt === esperado.alt, `alt ${texto.alt}`);

    // 2) o embarque de uma atração cheia: 12 pagamentos no mesmo instante viram UM texto e UM som
    run('__zera()');
    run(`for (let i = 0; i < 12; i++) pagar(__g, ${ancora(atr)}, 'diversao', 8)`);
    run(`__avanca(${JANELA + 0.01})`);
    ok('12 pagamentos juntos viram um texto "+$96" e um som de arpejo', run('ganhos.textos.length') === 1 && run('ganhos.textos[0].rotulo') === '+$96' && run('__sons.length') === 1 && run('__sons[0].quantidade') === 12 && run('nivelDoGanho(96, 12)') === 3);

    // 3) lugares e serviços diferentes: loja (2 serviços no mesmo lote, com centavos), banheiro com preço, atração
    run('__zera()');
    run(`gestao.get('${banheiro.gx},${banheiro.gy}').precos.banheiro = 1`);
    run(`pagar(__g, ${ancora(atr)}, 'diversao', 5); pagar(__g, ${ancora(loja)}, 'comida', 4); pagar(__g, ${ancora(loja)}, 'bebida', 2.5); pagar(__g, ${ancora(banheiro)}, 'banheiro', 1)`);
    run(`__avanca(${JANELA + 0.01})`);
    const rotulos = run('ganhos.textos.map(t => t.rotulo).sort()');
    ok('loja, banheiro (com preço) e atração: um texto por lugar, valores somados e formatados', rotulos.join() === '+$1,+$5,+$6,50' && run('__sons.length') === 3, rotulos.join(' '));

    // 4) grátis não faz nada
    run('__zera()');
    run(`pagar(__g, ${ancora(banco)}, 'descanso', 0); registrarGanho(0, null); registrarGanho(-3, null)`);
    run(`__avanca(${JANELA + 0.01})`);
    ok('serviço grátis (preço 0) não gera texto nem som', run('ganhos.textos.length') === 0 && run('ganhos.pendentes.size') === 0 && run('__sons.length') === 0);

    // 5) ingresso do parque: sobre o portão
    run('__zera(); parque.precoEntrada = 3; pagarEntrada(__g)');
    run(`__avanca(${JANELA + 0.01})`);
    const portao = run('(() => { const c = gradeParaMundo(ENTRADA.gx + 0.5, ENTRADA.gy + 0.5); return { x: c.x, y: c.y }; })()');
    const tp = run('ganhos.textos[0]');
    ok('ingresso do parque: "+$3" sobre o portão e um som', !!tp && tp.rotulo === '+$3' && Math.abs(tp.x - portao.x) < 1e-6 && Math.abs(tp.y - portao.y) < 1e-6 && run('__sons.length') === 1 && run('__sons[0].valor') === 3);
    run('__zera(); parque.precoEntrada = 0; pagarEntrada(__g)'); run(`__avanca(${JANELA + 0.01})`);
    ok('ingresso grátis não gera nada', run('ganhos.textos.length') === 0 && run('__sons.length') === 0);

    // 5b) o som acompanha a posição na tela: lado esquerdo/direito e mais baixo fora da vista
    const zoomAntes = run('camera.zoom'), camX = run('camera.x'), camY = run('camera.y');
    const sonoro = (sx) => { run(`camera.zoom = 1; camera.x = ${sx} - ${esperado.x}; camera.y = innerHeight / 2 - (${esperado.y} - ${esperado.alt} / 2)`); run('__zera()'); run(`pagar(__g, ${ancora(atr)}, 'diversao', 5); __avanca(${JANELA + 0.01})`); return run('__sons[0]'); };
    const esq = sonoro(100), dir = sonoro(run('innerWidth') - 100), fora = sonoro(-5000);
    ok('objeto à esquerda da tela: som no canal esquerdo; à direita: no direito (volume normal)', esq.pan < -0.3 && dir.pan > 0.3 && esq.volume === 1 && dir.volume === 1, `pan ${esq.pan.toFixed(2)} / ${dir.pan.toFixed(2)}`);
    ok('fora da tela o som existe, mas mais baixo', fora.volume < 1 && fora.volume > 0, `volume ${fora.volume}`);
    run(`camera.zoom = ${zoomAntes}; camera.x = ${camX}; camera.y = ${camY}`);

    // 6) o texto dura GANHO.duracao (2 s) e some
    run('__zera()'); run(`pagar(__g, ${ancora(atr)}, 'diversao', 5); __avanca(${JANELA + 0.01})`);
    const nasc = run('ganhos.textos[0].nascimento');
    run(`tempoReal = ${nasc + DUR - 0.01}; atualizarGanhos()`);
    ok(`o texto ainda está na tela perto de ${DUR} s`, run('ganhos.textos.length') === 1);
    run(`tempoReal = ${nasc + DUR + 0.01}; atualizarGanhos()`);
    ok(`...e some logo depois de ${DUR} s`, run('ganhos.textos.length') === 0);

    // 7) vários textos seguidos sobre o mesmo lugar: limite, posições diferentes e nenhum centavo se perde
    run('__zera()');
    for (let i = 0; i < 6; i++) { run(`pagar(__g, ${ancora(atr)}, 'diversao', 2); __avanca(${JANELA + 0.01})`); }
    const doLugar = run('ganhos.textos');
    ok(`no máximo ${run('GANHO.maxPorLugar')} textos sobre o mesmo lugar ao mesmo tempo`, doLugar.length === run('GANHO.maxPorLugar'), `${doLugar.length} textos`);
    ok('...a soma dos textos é tudo o que foi pago (o excesso se junta ao mais novo)', doLugar.reduce((s, x) => s + x.valor, 0) === 12);
    ok('...e os três primeiros ficam à esquerda, ao centro e à direita (não se sobrepõem)', new Set(doLugar.slice(0, 3).map(x => x.dx)).size === 3, doLugar.slice(0, 3).map(x => x.dx).join());

    // 8) conservação: com a simulação real, TODO dinheiro que entra faz som (e a soma bate com a receita)
    run('novoJogoLivre()');
    run('semear(1, [ENTRADA.gx, ENTRADA.gy])');
    run('__zera(); window.__receita = () => [...gestao.values()].reduce((s, d) => s + d.receita, 0) + fin.entradasMes; window.__maxTextos = 0;');
    const receita0 = run('__receita()');
    run(`for (let i = 0; i < 2500; i++) { simular(0.1); tempoReal += 0.1; atualizarGanhos(); __maxTextos = Math.max(__maxTextos, ganhos.textos.length); } __avanca(1)`);   // 250 s de jogo no ritmo do loop
    const entrou = run('__receita()') - receita0, somaSons = run('__sons.reduce((s, p) => s + p.valor, 0)');
    ok('simulação de 250 s: a soma dos sons é igual à receita (lojas, atrações, banheiros e ingressos)', entrou > 0 && Math.abs(somaSons - entrou) < 0.01, `entrou $${entrou.toFixed(2)}, sons somam $${somaSons.toFixed(2)} em ${run('__sons.length')} sons`);
    ok('...e nunca há mais textos que o limite', run('__maxTextos') <= run('GANHO.maxTotal'), `máximo ao mesmo tempo: ${run('__maxTextos')}`);

    // 9) desenho: fonte do jogo em negrito, animação (estouro, sobe, some) e adaptação ao zoom e ao estilo retrô
    run('limparGanhos()');
    run(`ganhos.textos.push(...[0.05, 0.5, 1.0, 1.9, 2.5].map((idade, i) => ({ chave: 'x' + i, x: 100 * i, y: 50, alt: 80, valor: 5, rotulo: '+$5', nascimento: tempoReal - idade, dx: 0, fase: 0 })))`);
    const tam = d => parseFloat(/(\d+(?:\.\d+)?)px/.exec(d.fonte)[1]);
    const desenhado = () => { textosDesenhados = []; run('desenhar()'); return textosDesenhados.filter(x => x.texto === '+$5'); };
    const zoom0 = run('camera.zoom'); run('camera.zoom = 1');   // fixa o zoom: o tamanho do texto depende dele
    let d = desenhado();
    ok('textos de 0,05 / 0,5 / 1,0 / 1,9 s são desenhados; o de 2,5 s (vencido) não', d.length === 4, `${d.length} desenhados`);
    ok('usa a fonte do jogo em negrito', d.every(x => x.fonte.startsWith('700 ') && x.fonte.includes(run('FONTE_JOGO'))), d[0].fonte);
    ok('animação: aparece (transparência < 1), fica opaco, e some perto do fim', d[0].alfa > 0 && d[0].alfa < 1 && d[1].alfa === 1 && d[2].alfa === 1 && d[3].alfa > 0 && d[3].alfa < 0.5, d.map(x => x.alfa.toFixed(2)).join(' '));
    ok('animação: sobe sem parar (y diminui com a idade)', d[0].y > d[1].y && d[1].y > d[2].y && d[2].y > d[3].y);
    // o "estouro" (primeiros 0,18 s): nasce pequeno, passa do tamanho normal e assenta nele
    run('limparGanhos()');
    run(`ganhos.textos.push(...[0.01, 0.11, 0.5, 1.0].map((idade, i) => ({ chave: 'y' + i, x: 100 * i, y: 50, alt: 80, valor: 5, rotulo: '+$5', nascimento: tempoReal - idade, dx: 0, fase: 0 })))`);
    d = desenhado();
    ok('animação: "estouro" no começo (nasce pequeno, passa do tamanho normal e assenta)', tam(d[0]) < tam(d[2]) * 0.8 && tam(d[1]) > tam(d[2]) * 1.05 && Math.abs(tam(d[2]) - tam(d[3])) < 1e-9, `${tam(d[0])} → ${tam(d[1])} → ${tam(d[2])}px`);
    const base = tam(d[2]);   // tamanho normal, com zoom 1
    run('camera.zoom = 0.3'); let longe = tam(desenhado()[2]); run('camera.zoom = 3'); let perto = tam(desenhado()[2]); run('camera.zoom = 1');
    ok('de longe o texto cresce (legível) e de perto encolhe, com limites', longe / base > 1.7 && longe / base <= 1.81 && perto / base < 0.9 && perto / base > 0.8, `longe ×${(longe / base).toFixed(2)}, perto ×${(perto / base).toFixed(2)}`);
    run("aplicarEstiloVisual('retro3')"); const retro = tam(desenhado()[2]); run("aplicarEstiloVisual('original')"); run(`camera.zoom = ${zoom0}`);
    ok('no estilo retrô 3× o texto é maior (o canvas tem menos pixels)', retro / base > 1.6 && retro / base < 1.8, `×${(retro / base).toFixed(2)}`);

    // 10) novo parque ou save carregado apagam os textos do anterior
    run("registrarGanho(9, null); __avanca(0.3)");
    ok('há texto na tela antes de limpar', run('ganhos.textos.length') > 0);
    run('registrarGanho(9, null)');
    run('limparParque()');
    ok('limparParque (novo jogo/cenário) apaga textos e lotes pendentes', run('ganhos.textos.length') === 0 && run('ganhos.pendentes.size') === 0);
    run('window.tocarMoeda = window.__tocarOriginal');
    ok('nenhum erro durante os ganhos', jogo.problemas.length === 0, jogo.problemas.join(' | '));
  });

  await secao('Efeitos sonoros: som de moeda', async () => {
    // áudio falso: conta os nós criados e guarda o que foi configurado (o jsdom não tem Web Audio)
    run(`window.__nos = { osc: 0, fonte: 0, gains: [], pans: [], filtros: [], fundamentais: [] };
         class FakeParam { constructor(v = 0) { this.value = v; } setValueAtTime() { return this; } exponentialRampToValueAtTime() { return this; } linearRampToValueAtTime() { return this; } }
         const no = (extra = {}) => ({ connect(x) { return x; }, disconnect() {}, ...extra });
         window.FakeAudioContext = class {
           constructor() { this.currentTime = 0; this.state = 'running'; this.destination = no(); this.sampleRate = 44100; }
           resume() { return Promise.resolve(); }
           createOscillator() { __nos.osc++; const frequency = new FakeParam(); return no({ type: '', frequency, start() { __nos.fundamentais.push(frequency.value); }, stop() {} }); }
           createGain() { const n = no({ gain: new FakeParam(1) }); __nos.gains.push(n); return n; }
           createBiquadFilter() { const n = no({ type: '', frequency: new FakeParam() }); __nos.filtros.push(n); return n; }
           createStereoPanner() { const n = no({ pan: new FakeParam() }); __nos.pans.push(n); return n; }
           createBufferSource() { __nos.fonte++; return no({ buffer: null, playbackRate: new FakeParam(1), start() {} }); }
           decodeAudioData() { return Promise.resolve({ duration: 0.5, fake: true }); }
         };
         window.__modoOriginal = musica.modo; window.__reinicia = () => { efeitos.ctx = null; efeitos.saida = null; efeitos.fins = []; efeitos.ultimo = -1; efeitos.buffer = null; efeitos.tentouArquivo = false; };`);
    const osc = () => run('__nos.osc');
    const toca = (p, avancar = 1) => { run(`efeitos.ctx && (efeitos.ctx.currentTime += ${avancar})`); return run(`tocarMoeda(${JSON.stringify(p)})`); };

    run('__reinicia(); delete window.AudioContext; delete window.webkitAudioContext; musica.modo = "sintetizada"');
    ok('sem AudioContext no navegador: tocarMoeda devolve false, sem erro', run("(() => { try { return tocarMoeda({ valor: 5 }); } catch (e) { return 'erro ' + e.message; } })()") === false);

    run('__reinicia(); window.AudioContext = FakeAudioContext; musica.modo = "desligada"');
    ok('modo 🔇 (som desligado): não toca e nem cria nó de áudio', run('tocarMoeda({ valor: 50, quantidade: 12 })') === false && osc() === 0);
    run('musica.modo = "sintetizada"');
    ok('com a música sintetizada ligada, toca', toca({ valor: 2 }) === true);
    run('musica.modo = "mp3"'); ok('com a música em mp3, toca também', toca({ valor: 2 }) === true);

    // três níveis de riqueza: tink + (fundamental + parcial) por nota
    let a = osc(); toca({ valor: 2 }); const n1 = osc() - a;
    a = osc(); toca({ valor: 10 }); const n2 = osc() - a;
    a = osc(); toca({ valor: 30 }); const n3 = osc() - a;
    a = osc(); toca({ valor: 2, quantidade: 6 }); const n3b = osc() - a;
    ok('compra pequena = 1 nota; média = 2 notas (quinta); grande = arpejo de 4 notas', n1 === 3 && n2 === 5 && n3 === 9, `osciladores: ${n1}, ${n2}, ${n3}`);
    ok('6 ou mais pagamentos juntos também tocam o arpejo, mesmo com valor baixo', n3b === 9);
    ok('os níveis dependem dos limites de SOM_MOEDA.niveis', run('[nivelDoGanho(5.99), nivelDoGanho(6), nivelDoGanho(24.99), nivelDoGanho(25), nivelDoGanho(1, 5), nivelDoGanho(1, 6)]').join() === '1,2,2,3,1,3');

    // limites: intervalo mínimo entre sons e número de vozes
    run('efeitos.fins = []; efeitos.ultimo = -1');
    const mesmo = [toca({ valor: 2 }, 5), toca({ valor: 2 }, 0), toca({ valor: 2 }, 0.08)];
    ok('dois sons no mesmo instante: o segundo é descartado; depois do intervalo mínimo toca de novo', mesmo.join() === 'true,false,true', mesmo.join());
    run('efeitos.fins = []; efeitos.ultimo = -1');
    const seq = []; for (let i = 0; i < 9; i++) seq.push(toca({ valor: 100 }, i === 0 ? 5 : 0.071));
    ok('no máximo 8 sons ao mesmo tempo (o 9º é descartado)', seq.filter(Boolean).length === 8 && seq[8] === false, seq.map(Number).join(''));

    // posição na tela e volume chegam à cadeia de áudio
    run('efeitos.fins = []; efeitos.ultimo = -1'); const g0 = run('__nos.gains.length');
    toca({ valor: 2, pan: -0.5, volume: 0.4 }, 5);
    ok('a posição (pan) e o volume do evento chegam à cadeia de áudio', run('__nos.pans.at(-1).pan.value') === -0.5 && run('__nos.gains[' + g0 + '].gain.value') === 0.4);
    ok('o volume geral dos efeitos é VOLUME_EFEITOS e há filtro passa-baixa', run('efeitos.saida.gain.value') === run('VOLUME_EFEITOS') && run("__nos.filtros.at(-1).type") === 'lowpass');
    run('efeitos.fins = []; efeitos.ultimo = -1; __nos.fundamentais.length = 0');
    for (let i = 0; i < 12; i++) toca({ valor: 2 }, 1);
    const notas = run('__nos.fundamentais.filter(f => [784, 880, 988, 1175].includes(f))');
    ok('a nota muda a cada toque (sem repetição seguida) e vem da escala fixa', notas.length === 12 && notas.every((f, i) => i === 0 || f !== notas[i - 1]), notas.join(' '));

    // arquivo do jogador (moeda.mp3): usado no lugar do sintetizado
    run('efeitos.buffer = { duration: 0.5 }; efeitos.fins = []'); const o0 = osc(), f0 = run('__nos.fonte');
    toca({ valor: 2 }, 5);
    ok('com public/sons/moeda.* carregado, toca o arquivo e não sintetiza', run('__nos.fonte') === f0 + 1 && osc() === o0);
    run('efeitos.buffer = null');

    // carregamento do arquivo pela API (fetch simulado)
    run(`window.__fetchOriginal = window.fetch; window.__pedidos = [];
         window.__resp = (corpo, ok = true) => ({ ok, json: async () => corpo, arrayBuffer: async () => new ArrayBuffer(8) });
         window.__com = lista => { window.fetch = async u => { __pedidos.push(String(u)); return __resp(String(u).includes('/api/sons') ? lista : null); }; };`);
    run('__reinicia(); __com([])'); await run('carregarSomMoeda()');
    ok('sem arquivo em public/sons: fica o sintetizado', run('efeitos.buffer') === null);
    run("__reinicia(); __pedidos.length = 0; __com(['moeda.wav', 'moeda.mp3'])"); await run('carregarSomMoeda()');
    ok('com moeda.mp3 e moeda.wav, prefere o mp3 e o decodifica', !!run('efeitos.buffer') && run('__pedidos.at(-1)').includes('sons/moeda.mp3'), run('__pedidos.join(" ")'));
    run("__reinicia(); __pedidos.length = 0; __com(['outro.mp3', 'moeda.ogg'])"); await run('carregarSomMoeda()');
    ok('aceita moeda.ogg quando é o único', run('__pedidos.at(-1)').includes('sons/moeda.ogg') && !!run('efeitos.buffer'));
    run("__reinicia(); window.fetch = async () => { throw new Error('sem rede'); }");
    ok('falha de rede ao procurar o arquivo não derruba nada', (await run("carregarSomMoeda().then(() => 'ok', e => 'erro ' + e.message)")) === 'ok' && run('efeitos.buffer') === null);
    run("__reinicia(); window.fetch = async u => __resp(String(u).includes('/api/sons') ? ['moeda.mp3'] : null, !String(u).includes('/api/sons') ? false : true)");
    await run('carregarSomMoeda()');
    ok('arquivo que o servidor não entrega (404) deixa o sintetizado', run('efeitos.buffer') === null);
    run('window.fetch = window.__fetchOriginal');

    // a primeira interação do jogador prepara o áudio (o navegador só libera depois de um clique ou tecla)
    run('__reinicia(); iniciarEfeitos(); window.fetch = async () => __resp([])');
    w.document.body.dispatchEvent(new w.Event('pointerdown', { bubbles: true }));
    await esperar(50);
    ok('o primeiro clique cria o contexto de áudio e procura o arquivo de moeda', run('!!efeitos.ctx && efeitos.tentouArquivo'));
    run('window.fetch = window.__fetchOriginal; __reinicia(); delete window.AudioContext; musica.modo = window.__modoOriginal');
    ok('nenhum erro nos efeitos sonoros', jogo.problemas.length === 0, jogo.problemas.join(' | '));
  });

  await secao('Construção, custos, regras e rotação', async () => {
    run('novoJogoLivre(32)');
    run('window.__constroi = (chave, gx, gy, rot = 0) => { ferramenta = { camada: "objeto", chave }; rotacaoAtual = rot; aplicar(gx, gy); }');
    run('window.__demole = (gx, gy) => { ferramenta = { camada: "remover", chave: "X" }; aplicar(gx, gy); }');
    const l = run("__achaLivre('ARVORE')");
    const caixa0 = run('fin.caixa');
    run(`__constroi('ARVORE', ${l.gx}, ${l.gy})`);
    ok('construir cobra o custo', run(`!!objetoEm(${l.gx}, ${l.gy})`) && caixa0 - run('fin.caixa') === run("custoDe('ARVORE')"));
    run(`__demole(${l.gx}, ${l.gy})`);
    ok('demolir remove e devolve a fração do custo', run(`!objetoEm(${l.gx}, ${l.gy})`) && Math.abs(run('fin.caixa') - (caixa0 - run("custoDe('ARVORE')") * (1 - run('REEMBOLSO')))) < 0.01);
    run('fin.caixa = 0');
    run(`__constroi('ARVORE', ${l.gx}, ${l.gy})`);
    ok('sem saldo não constrói', run(`!objetoEm(${l.gx}, ${l.gy})`));
    run('fin.caixa = 1e6');

    // terreno x objeto
    run(`__constroi('ARVORE', ${l.gx}, ${l.gy})`);
    run(`ferramenta = { camada: 'terreno', chave: 'CAMINHO' }; aplicar(${l.gx}, ${l.gy})`);
    ok('não se troca o chão sob um objeto', run(`!!objetoEm(${l.gx}, ${l.gy}) && mapa[${l.gy}][${l.gx}] !== 'CAMINHO'`));
    run(`__demole(${l.gx}, ${l.gy})`);
    run("ferramenta = { camada: 'terreno', chave: 'GRAMA' }; aplicar(ENTRADA.gx, ENTRADA.gy)");
    ok('a entrada não pode ser alterada', run('ehCaminho(ENTRADA.gx, ENTRADA.gy)'));

    // rotação: a tecla Z cicla 0 → 1 → 2 → 3 → 0 e só vale para atrações
    const tecla = (alvo, opcoes = {}) => alvo.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', bubbles: true, ...opcoes }));
    run("ferramenta = { camada: 'objeto', chave: 'RODA_GIGANTE' }; rotacaoAtual = 0");
    const giros = []; for (let i = 0; i < 4; i++) { tecla(w.document.body); giros.push(run('rotacaoAtual')); }
    ok('Z gira 90° por vez e volta ao início (1, 2, 3, 0)', giros.join() === '1,2,3,0', giros.join());
    tecla(w.document.body, { ctrlKey: true }); tecla(w.document.getElementById('inNomeSave'));
    ok('Ctrl+Z e Z dentro de campo de texto não giram', run('rotacaoAtual') === 0);
    run("ferramenta = { camada: 'objeto', chave: 'ARVORE' }"); tecla(w.document.body);
    ok('objetos que não são atrações não giram', run('rotacaoAtual') === 0);

    // a pegada acompanha a rotação (rot ímpar troca largura e profundidade) e a demolição leva tudo
    for (const chave of ['RODA_GIGANTE', 'NAVIO_PIRATA', 'MONTANHA_RUSSA', 'TREM']) {
      for (const rot of [0, 1, 2, 3]) {
        const tam = run(`OBJETOS['${chave}'].tam`);                   // fonte independente da função tamanhoDe
        const [ww, hh] = rot % 2 ? [tam.h, tam.w] : [tam.w, tam.h];   // rot ímpar troca largura e profundidade
        const p = run(`__achaLivre('${chave}', ${rot})`);
        if (!p) { ok(`${chave} rot ${rot}: há lugar no mapa de teste`, false); continue; }
        run(`__constroi('${chave}', ${p.gx}, ${p.gy}, ${rot})`);
        const celulas = []; for (let j = 0; j < hh; j++) for (let i = 0; i < ww; i++) celulas.push(`objetoEm(${p.gx + i}, ${p.gy + j})`);
        const ocupada = run(`[${celulas.join(',')}].every(o => o && o.gx === ${p.gx} && o.gy === ${p.gy})`)
          && run(`!objetoEm(${p.gx + ww}, ${p.gy}) && !objetoEm(${p.gx}, ${p.gy + hh})`);   // e nada além da pegada esperada
        const girada = run(`rotacaoDe(${p.gx}, ${p.gy})`) === rot;
        run(`__demole(${p.gx + ww - 1}, ${p.gy + hh - 1})`);   // demolir pela célula do canto oposto
        const vazia = run(`[${celulas.join(',')}].every(o => !o) && !rotacoes.has(chaveAtr(${p.gx}, ${p.gy})) && !gestao.has(chaveAtr(${p.gx}, ${p.gy}))`);
        ok(`${chave} rot ${rot} (${ww}×${hh}): constrói, guarda a rotação e a demolição limpa tudo`, ocupada && girada && vazia);
      }
    }
  });

  await secao('Salvar e carregar', async () => {
    run('novoJogoLivre()');
    const girada = run("__achaLivre('NAVIO_PIRATA', 3)");
    run(`__constroi('NAVIO_PIRATA', ${girada.gx}, ${girada.gy}, 3)`);   // uma atração girada 270° entra no save
    run('__passo(6000)');   // 2 meses: convidados, filas e funcionários em andamento
    const antes = run('__foto()');
    const id = await run("salvarEm('Teste de fumaça')");
    ok('o id do save vem do nome (sem acento nem espaço)', id === 'teste-de-fumaca', id);
    ok('o save aparece na API', (await json('/api/saves')).corpo.some(s => s.id === id));
    run('__passo(1500)');
    run("ferramenta = { camada: 'terreno', chave: 'AGUA' }; aplicar(1, 1); aplicar(2, 1)");
    ok('o estado mudou depois do save', run('__foto()') !== antes);
    run('registrarGanho(7, null); tempoReal += GANHO.janela + 0.01; atualizarGanhos()');   // há um texto flutuando
    await run(`carregarDe('${id}')`);
    ok('carregar restaura mapa, objetos, finanças, convidados, filas e funcionários', run('__foto()') === antes);
    ok('...e apaga os textos flutuantes do parque anterior', run('ganhos.textos.length') === 0 && run('ganhos.pendentes.size') === 0);
    ok('...inclusive a rotação da atração girada', run(`rotacaoDe(${girada.gx}, ${girada.gy})`) === 3);
    ok('nenhum estado incoerente depois de carregar', run('__invariantes().length') === 0 && run('__nan().length') === 0);
    run('__passo(2000); desenhar()');
    ok('o jogo continua normal depois de carregar', run('__invariantes().length') === 0 && run('__nan().length') === 0 && jogo.problemas.length === 0, jogo.problemas.join(' | '));

    // saves inválidos não podem estragar o parque atual
    const bom = (await json('/api/saves/' + id)).corpo;
    const tenta = async nome => { const s = run('__foto()'); let erro = null; try { await run(`carregarDe('${nome}')`); } catch (e) { erro = e.message; } return { erro, intacto: run('__foto()') === s }; };
    await put('mapa-quebrado', { ...bom, estado: { ...bom.estado, mapa: [['GRAMA']] } });
    let r = await tenta('mapa-quebrado'); ok('save com mapa de tamanho errado é recusado e o jogo fica intacto', !!r.erro && r.intacto, r.erro);
    await put('futuro', { ...bom, versao: 99 });
    r = await tenta('futuro'); ok('save de versão futura é recusado', !!r.erro && r.intacto, r.erro);
    await put('lixo', { versao: 2, estado: { mapa: 5 } });
    r = await tenta('lixo'); ok('save sem forma de mapa é recusado', !!r.erro && r.intacto, r.erro);
    const sujo = JSON.parse(JSON.stringify(bom.estado));
    sujo.mapa[0][0] = 'LAVA'; sujo.objetos[0][0] = 'OBJETO_QUE_NAO_EXISTE'; sujo.convidados.push({ x: 'abc' });
    await put('sujo', { ...bom, estado: sujo });
    r = await tenta('sujo'); ok('chaves desconhecidas e convidado inválido são saneados, sem erro', r.erro === null, r.erro);
    ok('...terreno desconhecido virou grama, objeto desconhecido sumiu', run("mapa[0][0] === 'GRAMA' && objetos[0][0] === null"));
    run('__passo(500)');
    ok('...e o jogo segue rodando', run('__invariantes().length') === 0 && run('__nan().length') === 0);

    // mapa de outro tamanho: o save de 24×24 reabre mesmo com o jogo atual em 32×32
    run('novoJogoLivre(32)');
    ok('jogo atual em 32×32', run('MAPA') === 32);
    await run(`carregarDe('${id}')`);
    ok('carregar um save de 24×24 redimensiona o mapa', run('MAPA') === 24 && run('__foto()') === antes);
    fs.writeFileSync(path.join(servidor.pastaSaves, 'estragado.json'), '{ isto não é json');
    ok('arquivo de save corrompido é ignorado na listagem', (await json('/api/saves')).status === 200);
  });

  await secao('Cenários', async () => {
    const ids = run('CENARIOS');
    for (const id of ids) {
      run(`window.__def = null; window.__erroDef = null; buscarCenario('${id}').then(d => { window.__def = d; }).catch(e => { window.__erroDef = e.message; })`);
      for (let i = 0; i < 50 && !run('window.__def || window.__erroDef'); i++) await esperar(100);
      ok(`${id}: o arquivo é válido e carrega`, run('!!window.__def'), run('window.__erroDef') || '');
      if (!run('window.__def')) continue;
      const avisosAntes = jogo.problemas.length;
      run(`iniciarCenario('${id}', window.__def)`);
      ok(`${id}: começa com objetivo, caixa e todos os objetos no lugar`, run("fase === 'jogando' && partida.modo === 'cenario' && !!tipoDoObjetivo()") && jogo.problemas.length === avisosAntes, jogo.problemas.slice(avisosAntes).join(' | '));
      run('__passo(3000)');   // 1 mês
      ok(`${id}: 1 mês de simulação sem valores inválidos e com progresso calculável`, run('__nan().length') === 0 && Number.isFinite(run('tipoDoObjetivo().atual()')));
    }
    // fim de cenário: sem fazer nada, o prazo estoura e o jogo precisa terminar (vitória ou derrota), sem travar
    run("window.__def = null; buscarCenario('primeiro-parque').then(d => { window.__def = d; }).catch(() => {})");
    for (let i = 0; i < 50 && !run('window.__def'); i++) await esperar(100);
    run("iniciarCenario('primeiro-parque', window.__def)");
    const prazo = run('partida.objetivo.prazo');
    for (let i = 0; i < prazo + 2 && run("fase === 'jogando'"); i++) run('__passo(3000)');
    ok('quando o prazo acaba o cenário termina (vitória ou derrota)', ['vitoria', 'derrota'].includes(run('fase')), `fase: ${run('fase')}`);
    ok('...e a janela de fim abre', run("document.getElementById('modalFim').classList.contains('aberto')"));
  });

  await secao('Defeitos e mecânicos', async () => {
    run('novoJogoLivre()');
    run('__passo(600)');
    const [chave] = run('[...atracoes.keys()]');
    run(`window.__a = atracoes.get('${chave}'); quebrar(window.__a)`);
    ok('quebrar para a atração e desfaz a fila', run('__a.quebrada === true && __a.fila.length === 0'));
    run('contratarFuncionario("mecanico", ENTRADA.gx, ENTRADA.gy)');
    let consertou = false, segundos = 0;
    for (; segundos < 600 && !consertou; segundos += 10) { run('__passo(100)'); consertou = run('__a.quebrada === false'); }   // 100 passos = 10 s de jogo
    ok('o mecânico chega pelo caminho e conserta', consertou, `consertado em até ${segundos} s de jogo`);
    ok('o conserto dá garantia de corridas sem quebrar', run('__a.consertos >= 1 && __a.garantia > 0'));
    ok('nenhum estado incoerente', run('__invariantes().length') === 0 && run('__nan().length') === 0);
  });

  await secao('Desenho de todas as atrações em todas as rotações', async () => {
    run('novoJogoLivre(64)');
    // uma poça grande de água para os brinquedos aquáticos; o resto é grama livre
    run("for (let gy = 36; gy < 62; gy++) for (let gx = 36; gx < 62; gx++) mapa[gy][gx] = 'AGUA'");
    run('fin.caixa = 1e9');
    const naoCaberam = [];
    for (const chave of run('Object.keys(OBJETOS)')) {
      const giros = run(`rotacionavel('${chave}')`) ? [0, 1, 2, 3] : [0];
      for (const rot of giros) {
        const p = run(`__achaLivre('${chave}', ${rot})`);
        if (p) run(`construir('${chave}', ${p.gx}, ${p.gy}, ${rot})`); else naoCaberam.push(`${chave}/${rot}`);
      }
    }
    ok('todos os objetos (e rotações) cabem no mapa de teste', naoCaberam.length === 0, naoCaberam.join(', '));
    run('semear(60, [ENTRADA.gx, ENTRADA.gy])');
    for (const zoom of [0.3, 1, 2.5]) run(`camera.zoom = ${zoom}; __passo(300); desenhar()`);   // de longe (boneco simples) a bem de perto
    ok('desenhar() funciona com todos os objetos, convidados e vários zooms', jogo.problemas.length === 0, jogo.problemas.join(' | '));
    ok('nenhum alerta (alert) inesperado', jogo.alertas.length === 0, jogo.alertas.join(' | '));
  });

  jogo.fechar();
  console.log(`\n${total - falhas} de ${total} verificações passaram${falhas ? `, ${falhas} FALHARAM` : ''}.`);
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('Erro no teste:', e); process.exit(1); });
