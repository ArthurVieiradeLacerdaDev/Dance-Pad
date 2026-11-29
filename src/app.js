import { tracks } from './data/catalog.js';
import { prepareTrack, forgetTrack, getAudioContext } from './audio/audio.js';
import { generateChart, LEVELS } from './audio/analysis.js';
import { InputRouter } from './input/input.js';
import { MqttClient } from './input/mqtt-client.js';
import { Game, formatTime } from './game/game.js';
import {
  getSavedPlayerName, savePlayerName, loadLeaderboard, addLeaderboardEntry, clearLeaderboard,
  COMPETITION_TRACK_ID
} from './game/ranking.js';

const $ = id => document.getElementById(id);
let selected = tracks[0], filter = 'demo', difficulty = 'easy', game = null;
let gameMode = 'competition'; // 'competition' | 'free'
let prepared = null, chart = null, preview = null, previewGain = null, previewTimer = null, busy = false;
let selectionVersion = 0, importTarget = null;
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const hints = {
  easy: 'Uma seta por vez, com espaço para respirar.',
  normal: 'Mais passos, seguindo a pulsação principal.',
  hard: 'Ataques extras e setas mais próximas. Sem passos simultâneos.',
  progressive: '3 Fases Progressivas! Fase 1 (Aquecimento) → Fase 2 (🍬 Mediana / Bombom) → Fase 3 (🏆 Drop Insano)'
};

const descriptions = {
  demo: 'Três instrumentais originais para testar agora. Sem precisar baixar nada.',
  local: 'Os três áudios da equipe, agora com fases geradas automaticamente.',
  recommended: 'Sugestões para o público da feira. Selecione e carregue o arquivo de áudio para jogar.',
  imported: 'Seus áudios ficam nesta sessão do navegador. Exporte a fase para guardar o mapa.'
};

function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $('toast').hidden = true, 5500);
}

// -------------------------------------------------------------
// MQTT CLIENT INTEGRATION (Victor & AJ)
// -------------------------------------------------------------
const mqttClient = new MqttClient();
let mqttConfig = {
  url: 'wss://broker.hivemq.com:8884/mqtt',
  topic: 'str/ddr/passos',
  cmdTopic: 'str/ddr/comando'
};

try {
  const savedMqtt = localStorage.getItem('evil-dance-mqtt-config');
  if (savedMqtt) {
    const parsed = JSON.parse(savedMqtt);
    // Se estiver apontando para ws://localhost:9001 (que ainda não existe), ignora e força o HiveMQ público
    if (parsed.url && parsed.url !== 'ws://localhost:9001') {
      mqttConfig = { ...mqttConfig, ...parsed };
    } else {
      // Atualiza o localStorage para o HiveMQ público para evitar ficar desconectado
      localStorage.setItem('evil-dance-mqtt-config', JSON.stringify(mqttConfig));
    }
  }
} catch {}

function updateConnectionUI(state, detail = '') {
  const dot = $('status-dot');
  const text = $('connection-text');
  dot.className = `status-dot ${state}`;
  if (state === 'connected') {
    text.textContent = 'Tapete MQTT';
    dot.title = `Conectado ao broker: ${detail}`;
  } else if (state === 'connecting') {
    text.textContent = 'Conectando…';
    dot.title = detail;
  } else if (state === 'error') {
    text.textContent = 'Erro MQTT';
    dot.title = detail;
  } else {
    text.textContent = 'Modo teclado';
    dot.title = 'Desconectado do broker. Usando teclado local.';
  }
}

function updateEspHardwareUI(online, info = {}) {
  const dot = $('esp-status-dot');
  const text = $('esp-status-text');
  const liveText = $('esp-live-status-text');
  const liveDot = $('esp-live-dot');

  if (online) {
    if (dot) dot.style.background = '#22c55e';
    if (text) {
      text.textContent = 'ESP32: Online 🟢';
      text.style.color = '#22c55e';
    }
    if (liveText) {
      liveText.textContent = `🟢 Conectado ao Broker! IP: ${info.ip || 'OK'}`;
      liveText.style.color = '#22c55e';
    }
    if (liveDot) liveDot.style.background = '#22c55e';
  } else {
    if (dot) dot.style.background = '#94a3b8';
    if (text) {
      text.textContent = 'ESP32: Offline';
      text.style.color = '#94a3b8';
    }
    if (liveText) {
      liveText.textContent = '⚪ Aguardando ESP32 conectar ao Broker...';
      liveText.style.color = '#f59e0b';
    }
    if (liveDot) liveDot.style.background = '#64748b';
  }
}

mqttClient.addEventListener('status', ({ detail }) => {
  console.log(`%c[MQTT STATUS] 🔄 Estado: ${detail.state.toUpperCase()}`, 'color: #f1ca78; font-weight: bold;', detail.detail);
  updateConnectionUI(detail.state, detail.detail);
  if (detail.state !== 'connected') {
    updateEspHardwareUI(false);
  }
});

mqttClient.addEventListener('message', ({ detail }) => {
  if (detail.topic === 'str/ddr/status') {
    try {
      const data = typeof detail.payload === 'string' ? JSON.parse(detail.payload) : detail.payload;
      const isOnline = data.status === 'online';
      updateEspHardwareUI(isOnline, data);
      if (isOnline) {
        toast(`🎮 Tapete ESP32 Online! (IP: ${data.ip || 'OK'})`);
      }
    } catch {}
    return;
  }

  if (detail.topic === mqttConfig.topic) {
    updateEspHardwareUI(true, { ip: 'Ativo' });
    const accepted = input.receive(detail.payload);
    let parsedDir = '';
    try {
      const parsed = typeof detail.payload === 'string' ? JSON.parse(detail.payload) : detail.payload;
      parsedDir = parsed.seta || parsed.dir || parsed.direction || '';
    } catch {
      parsedDir = String(detail.payload).trim();
    }
    
    console.log(`%c[MQTT PASSO] 👟 Recebido no tópico de passos:`, 'color: #ea8fc8; font-weight: bold;', {
      direcao: parsedDir.toUpperCase(),
      payload: detail.payload,
      aceitoPeloJogo: accepted,
      estadoJogo: game ? game.state : 'fora de partida'
    });

    // Se estiver fora de partida, exibe aviso visual imediato na tela para teste
    if (!game || game.state !== 'playing') {
      toast(`👟 Pisada recebida do broker: ${parsedDir.toUpperCase()} (Conexão OK!)`);
    }
  }
});

// Auto-conectar ao carregar se configurado previamente
setTimeout(() => {
  try {
    mqttClient.connect({ url: mqttConfig.url, subscriptions: [mqttConfig.topic, 'str/ddr/status'] });
  } catch {}
}, 500);

// -------------------------------------------------------------
// LEADERBOARD RENDERING
// -------------------------------------------------------------
function renderLeaderboard() {
  const tbody = $('leaderboard-body');
  if (!tbody) return;
  tbody.replaceChildren();
  const list = loadLeaderboard();

  if (!list.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="7" class="muted" style="text-align:center; padding: 20px;">Nenhuma pontuação registrada ainda. Seja o primeiro a dançar!</td>';
    tbody.append(tr);
    return;
  }

  list.forEach((entry, i) => {
    const tr = document.createElement('tr');
    const rankClass = i === 0 ? 'rank-1' : i === 1 ? 'rank-2' : i === 2 ? 'rank-3' : '';
    const rankIcon = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}º`;
    const bombomHtml = entry.wonBombom ? '<span class="bombom-tag">🍬 Ganhou</span>' : '<span class="muted">—</span>';
    
    tr.innerHTML = `
      <td><span class="rank-badge ${rankClass}">${rankIcon}</span></td>
      <td><strong>${escapeHTML(entry.name)}</strong></td>
      <td class="muted">${escapeHTML(entry.trackTitle)} <small>(${entry.mode === 'competition' ? 'Desafio' : 'Livre'})</small></td>
      <td><strong style="color:var(--lime);">${entry.score.toLocaleString('pt-BR')}</strong></td>
      <td>${entry.accuracy}%</td>
      <td>${entry.bestCombo}×</td>
      <td>${bombomHtml}</td>
    `;
    tbody.append(tr);
  });
}

// -------------------------------------------------------------
// TRACKS & SELECTION
// -------------------------------------------------------------
function renderTracks() {
  const list = $('song-list'); list.replaceChildren();
  const visible = tracks.filter(track => track.category === filter);
  if (!visible.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state';
    empty.textContent = 'Seu próximo som pode estar aqui. Use “Importar áudio” para criar uma fase.'; list.append(empty);
  }
  visible.forEach(track => {
    const row = document.createElement('div'); row.className = 'song-row';
    const button = document.createElement('button'); button.className = `song-card${selected.id === track.id ? ' selected' : ''}`;
    button.setAttribute('aria-pressed', String(selected.id === track.id));
    button.setAttribute('aria-label', `Selecionar ${track.title}, ${track.artist}`);
    const title = escapeHTML(track.title), artist = escapeHTML(track.artist);
    button.innerHTML = `<span class="song-art cover-${track.cover}" aria-hidden="true"><small>EVIL DANCE / BR</small><strong>${escapeHTML(track.short || track.title).replaceAll('\n', '<br>')}</strong></span><span class="song-info"><span class="tag">${escapeHTML(track.file ? 'Áudio carregado' : track.tag)}</span><h3>${title}</h3><p>${artist}</p><span class="song-meta"><span>${escapeHTML(track.genre)}</span><span>${track.bpm ? Math.round(track.bpm) + ' BPM' : 'BPM automático'}</span><span>${track.duration ? formatTime(track.duration) : track.category === 'recommended' && !track.file ? 'Carregar áudio' : 'Auto map'}</span></span></span><span class="song-state${selected.id === track.id ? ' check' : ''}" aria-hidden="true">${selected.id === track.id ? '✓' : '<svg><use href="#i-play"/></svg>'}</span>`;
    button.addEventListener('click', () => {
      selectTrack(track);
      if (matchMedia('(max-width: 650px)').matches) $('setup-title').parentElement.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    }); row.append(button);
    if (track.reference) {
      const link = document.createElement('a'); link.className = 'recommendation-link';
      link.href = track.reference; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = `${track.referenceLabel} ↗`; row.append(link);
    }
    list.append(row);
  });
  $('filter-description').textContent = descriptions[filter];
  $('import-count').textContent = tracks.filter(track => track.category === 'imported').length;
}

function stopPreview() {
  clearTimeout(previewTimer);
  if (preview) { preview.onended = null; try { preview.stop(); } catch {} preview.disconnect(); preview = null; }
  if (previewGain) { previewGain.disconnect(); previewGain = null; }
  $('preview-button').textContent = 'Ouvir prévia';
}

function selectTrack(track) {
  if (busy) return;
  stopPreview(); selected = track; prepared = null; chart = null; selectionVersion++;
  $('setup-title').textContent = track.title; $('selected-artist').textContent = track.artist;
  $('selected-cover').className = `selected-cover cover-${track.cover}`;
  const cover = $('selected-cover'); cover.replaceChildren();
  const number = document.createElement('span'); number.className = 'cover-number'; number.textContent = `${track.number || 'BR'} / BRASIL EM MOVIMENTO`;
  const circles = document.createElement('div'); circles.className = 'cover-orbits';
  const title = document.createElement('span'); title.className = 'cover-title'; title.textContent = track.title;
  title.style.maxWidth = '220px';
  const bottom = document.createElement('span'); bottom.className = 'cover-bottom'; bottom.textContent = `${track.synth ? 'BASE ORIGINAL' : 'SUA SELEÇÃO'} · ${track.genre.toUpperCase()}`;
  cover.append(number, circles, title, bottom);
  $('track-bpm').textContent = track.bpm ? Math.round(track.bpm) : '—';
  $('track-duration').textContent = track.duration ? formatTime(track.duration) : '—';
  $('track-notes').textContent = '—'; $('analysis-status').textContent = track.description;
  const missing = track.category === 'recommended' && !track.file && !track.src;
  $('start-button').querySelector('span').textContent = missing ? 'Carregar áudio e jogar' : 'Vamos jogar';
  drawWaveform(); renderTracks();
}

function drawWaveform(waveform = prepared?.analysis.waveform) {
  const canvas = $('waveform'), dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 280, height = 54;
  canvas.width = width * dpr; canvas.height = height * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, width, height);
  if (!waveform) {
    ctx.strokeStyle = '#344537'; ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(0, height / 2); ctx.lineTo(width, height / 2); ctx.stroke(); return;
  }
  const bars = Math.floor(width / 5);
  for (let i = 0; i < bars; i++) {
    const value = waveform[Math.floor(i * waveform.length / bars)] || 0;
    const h = Math.max(2, value * 48);
    ctx.fillStyle = i < bars * .5 ? '#bcf36b' : '#6b8a55';
    ctx.fillRect(i * 5 + 1, (height - h) / 2, 2, h);
  }
}

function updateChart() {
  if (!prepared) return;
  const manualBpm = $('manual-bpm').value ? Number($('manual-bpm').value) : undefined;
  const duration = $('session-length').value === 'full' ? prepared.buffer.duration : 60;
  const targetDiff = gameMode === 'competition' ? 'progressive' : difficulty;
  chart = generateChart(prepared.analysis, { difficulty: targetDiff, duration, bpm: manualBpm });
  $('track-bpm').textContent = Math.round(chart.bpm); $('track-notes').textContent = chart.notes.length;
  $('track-duration').textContent = formatTime(prepared.buffer.duration);
  const confidence = prepared.analysis.confidence;
  $('analysis-status').textContent = `${chart.notes.length} passos prontos · ${Math.round(chart.bpm)} BPM ${manualBpm ? 'manual' : 'estimado'}${confidence < .3 ? ' · Revise o ritmo no ajuste fino.' : ' · Vamos nessa!'}`;
  drawWaveform();
}

async function ensurePrepared() {
  if (selected.category === 'recommended' && !selected.file && !selected.src) {
    importTarget = selected; $('audio-import').click(); return false;
  }
  const version = selectionVersion, track = selected;
  if (!prepared) {
    const result = await prepareTrack(track, status => { if (version === selectionVersion) $('analysis-status').textContent = status; });
    if (version !== selectionVersion) return false;
    prepared = result; track.bpm = result.analysis.bpm; track.duration = result.buffer.duration; renderTracks();
  }
  updateChart(); return true;
}

async function withBusy(action) {
  if (busy) return;
  busy = true;
  const controls = [$('start-button'), $('preview-button'), $('export-button'), $('import-button'), ...document.querySelectorAll('.filter,[data-difficulty]')];
  controls.forEach(control => control.disabled = true); $('setup-title').parentElement.setAttribute('aria-busy', 'true');
  try { await action(); }
  catch (error) { $('analysis-status').textContent = error.message; toast(error.message); }
  finally { busy = false; controls.forEach(control => control.disabled = false); $('setup-title').parentElement.setAttribute('aria-busy', 'false'); }
}

function showLibrary() {
  if (document.fullscreenElement === document.documentElement) document.exitFullscreen().catch(() => {});
  game?.destroy(); game = null; input.reset(); stopPreview();
  // Notifica o ESP32 para desligar o metrônomo do buzzer
  mqttClient.publish(mqttConfig.cmdTopic, { cmd: 'STOP' });
  $('results-dialog').close(); $('library').hidden = false; $('game-screen').hidden = true;
  document.body.classList.remove('playing'); $('pause-button').querySelector('span').textContent = 'Pausar';
  $('start-button').focus();
  renderLeaderboard();
}

async function startGame() {
  stopPreview();
  const playerName = $('player-name-input').value.trim() || 'Dançarino Anônimo';
  savePlayerName(playerName);

  await withBusy(async () => {
    await getAudioContext().resume();
    if (!await ensurePrepared()) return;
    game?.destroy(); $('results-dialog').close(); input.reset();
    $('library').hidden = true; $('game-screen').hidden = false; document.body.classList.add('playing');
    window.scrollTo(0, 0);

    // Notifica o ESP32 com o BPM para a Tarefa Periódica do Buzzer
    mqttClient.publish(mqttConfig.cmdTopic, { cmd: 'START', bpm: Math.round(chart.bpm) });

    game = new Game({
      buffer: prepared.buffer, analysis: prepared.analysis, chart, track: selected,
      offset: Number($('timing-offset').value) / 1000, onFinish: showResults,
      onPause: paused => {
        input.reset();
        $('pause-button').querySelector('span').textContent = paused ? 'Continuar' : 'Pausar';
        mqttClient.publish(mqttConfig.cmdTopic, { cmd: paused ? 'PAUSE' : 'RESUME' });
      }
    });
    try { await game.start(); $('pause-button').focus(); }
    catch (error) { showLibrary(); throw error; }
  });
}

function showResults(result) {
  input.reset();
  mqttClient.publish(mqttConfig.cmdTopic, { cmd: 'STOP' });
  const grade = result.accuracy >= 95 ? 'S' : result.accuracy >= 85 ? 'A' : result.accuracy >= 70 ? 'B' : result.accuracy >= 50 ? 'C' : 'D';
  $('result-grade').textContent = grade;
  $('result-title').textContent = result.accuracy >= 70 ? 'Você encontrou seu ritmo!' : 'Cada tentativa é um novo passo.';
  
  const currentDiffLabel = gameMode === 'competition' ? 'Desafio do Bombom' : LEVELS[difficulty].label;
  $('result-song').textContent = `${selected.title} · ${currentDiffLabel}`;
  $('result-score').textContent = result.points.toLocaleString('pt-BR');
  $('result-accuracy').textContent = `${result.accuracy.toFixed(1)}%`; $('result-combo').textContent = `${result.bestCombo}×`;
  
  const hits = result.perfect + result.good + result.ok;
  const advice = result.accuracy >= 95 ? 'Ritmo impecável!' : result.accuracy >= 85 ? 'Ótima partida!' : result.accuracy >= 70 ? 'Bom ritmo!' : 'Continue praticando!';
  $('result-summary').textContent = `Você acertou ${hits} de ${result.total} passos. ${advice}`;
  $('result-hits').textContent = `${result.perfect} perfeitos · ${result.good} muito bons · ${result.ok} quase · ${result.miss} perdidos · ${result.wrong} fora do tempo`;

  // Banner do bombom
  const bombomBanner = $('bombom-winner-banner');
  if (bombomBanner) {
    bombomBanner.hidden = !result.wonBombom;
  }

  // Salva no Ranking Geral
  const playerName = $('player-name-input').value.trim() || 'Dançarino Anônimo';
  addLeaderboardEntry({
    name: playerName,
    score: result.points,
    accuracy: result.accuracy,
    bestCombo: result.bestCombo,
    stageReached: result.stageReached || 1,
    wonBombom: result.wonBombom,
    mode: gameMode,
    trackTitle: selected.title
  });

  renderLeaderboard();
  $('results-dialog').showModal();
}

// -------------------------------------------------------------
// INPUT & ROUTING
// -------------------------------------------------------------
const input = new InputRouter({
  enabled: () => !!game && ['playing', 'paused'].includes(game.state),
  pause: () => togglePause(), exit: () => showLibrary()
});
input.addEventListener('press', ({ detail }) => game?.press(detail.direction));
input.addEventListener('release', ({ detail }) => game?.release(detail.direction));

async function togglePause() {
  try { await game?.togglePause(); } catch (error) { toast(`Não consegui retomar o áudio: ${error.message}`); }
}

// Global hook para compatibilidade e debug
window.dancePad = Object.freeze({
  receive: payload => input.receive(payload),
  get mode() { return mqttClient.connected ? 'mqtt' : 'keyboard'; },
  mqtt: mqttClient
});

// Em jogos de tapete / testes com broker externo, não pausar automaticamente ao perder o foco (blur)
// O jogador pode estar no tapete físico ou testando em outra janela/aba
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPreview();
});

const pointerDirections = new Map();
$('receptors').addEventListener('pointerdown', event => {
  const pad = event.target.closest('[data-direction]'); if (!pad) return;
  event.preventDefault(); pointerDirections.set(event.pointerId, pad.dataset.direction); pad.setPointerCapture(event.pointerId);
  input.press(pad.dataset.direction, `pointer-${event.pointerId}`);
});
window.addEventListener('pointerup', releasePointer); window.addEventListener('pointercancel', releasePointer);
function releasePointer(event) {
  const direction = pointerDirections.get(event.pointerId);
  if (direction) input.release(direction, `pointer-${event.pointerId}`);
  pointerDirections.delete(event.pointerId);
}

// -------------------------------------------------------------
// EVENT LISTENERS & SETUP
// -------------------------------------------------------------
$('start-button').addEventListener('click', startGame);
$('leave-game').addEventListener('click', showLibrary);

// Modo de Jogo: Competição vs Livre
$('mode-competition').addEventListener('click', () => {
  gameMode = 'competition';
  $('mode-competition').classList.add('active-comp');
  $('mode-competition').setAttribute('aria-pressed', 'true');
  $('mode-free').classList.remove('active-comp');
  $('mode-free').setAttribute('aria-pressed', 'false');
  $('difficulty-wrapper').style.display = 'none';
  $('competition-hint').style.display = 'flex';
  
  // Seleciona automaticamente a faixa de competição
  const compTrack = tracks.find(t => t.id === COMPETITION_TRACK_ID);
  if (compTrack && selected.id !== compTrack.id) selectTrack(compTrack);
  else updateChart();
});

$('mode-free').addEventListener('click', () => {
  gameMode = 'free';
  $('mode-free').classList.add('active-comp');
  $('mode-free').setAttribute('aria-pressed', 'true');
  $('mode-competition').classList.remove('active-comp');
  $('mode-competition').setAttribute('aria-pressed', 'false');
  $('difficulty-wrapper').style.display = 'block';
  $('competition-hint').style.display = 'none';
  updateChart();
});

// Nome do jogador salvo
$('player-name-input').value = getSavedPlayerName();
$('player-name-input').addEventListener('change', e => savePlayerName(e.target.value));

// Modal MQTT
async function openMqttModal() {
  $('mqtt-url-input').value = mqttConfig.url;
  $('mqtt-topic-input').value = mqttConfig.topic;
  $('mqtt-cmd-topic-input').value = mqttConfig.cmdTopic;

  // Carrega configurações salvas do ESP32
  try {
    const savedEsp = localStorage.getItem('evil-dance-esp-config');
    if (savedEsp) {
      const parsed = JSON.parse(savedEsp);
      if (parsed.ssid) $('esp-wifi-ssid').value = parsed.ssid;
      if (parsed.broker) $('esp-broker-ip').value = parsed.broker;
      if (parsed.topic) $('esp-topic').value = parsed.topic;
    }
  } catch {}

  // Auto-detecta IP local do servidor
  try {
    const res = await fetch('/api/info');
    if (res.ok) {
      const data = await res.json();
      if (data.localIp && !$('esp-broker-ip').value) {
        $('esp-broker-ip').value = data.localIp;
      }
    }
  } catch {}

  const modal = $('mqtt-modal');
  try {
    if (!modal.open) modal.showModal();
  } catch {
    modal.setAttribute('open', '');
  }
}

$('mqtt-settings-btn').addEventListener('click', openMqttModal);
$('connection-indicator').addEventListener('click', openMqttModal);
$('esp-hardware-indicator')?.addEventListener('click', openMqttModal);

$('mqtt-preset-hivemq')?.addEventListener('click', () => {
  $('mqtt-url-input').value = 'wss://broker.hivemq.com:8884/mqtt';
  $('esp-broker-ip').value = 'broker.hivemq.com';
});
$('mqtt-preset-local')?.addEventListener('click', async () => {
  $('mqtt-url-input').value = 'ws://localhost:9001';
  try {
    const res = await fetch('/api/info');
    if (res.ok) {
      const data = await res.json();
      if (data.localIp) $('esp-broker-ip').value = data.localIp;
    }
  } catch {}
});

// Botão Detectar Meu IP
$('esp-detect-ip-btn')?.addEventListener('click', async () => {
  try {
    $('esp-config-status').textContent = '🔍 Detectando IP da máquina...';
    const res = await fetch('/api/info');
    if (res.ok) {
      const data = await res.json();
      if (data.localIp) {
        $('esp-broker-ip').value = data.localIp;
        $('esp-config-status').textContent = `IP detectado: ${data.localIp} (Porta 1883)`;
        toast(`IP detectado: ${data.localIp}`);
      }
    }
  } catch {
    $('esp-config-status').textContent = 'Não foi possível detectar o IP automaticamente.';
  }
});

// Botão Copiar Comando Serial
$('esp-copy-cmd-btn')?.addEventListener('click', () => {
  const ssid = $('esp-wifi-ssid').value.trim();
  const pass = $('esp-wifi-pass').value.trim();
  const broker = $('esp-broker-ip').value.trim() || '127.0.0.1';
  const topic = $('esp-topic').value.trim() || 'str/ddr/passos';
  const payload = `CFG:{"ssid":"${ssid}","pass":"${pass}","broker":"${broker}","topic":"${topic}"}`;
  navigator.clipboard.writeText(payload).then(() => {
    $('esp-config-status').textContent = '📋 Comando copiado! Cole no Serial Monitor do Arduino IDE e dê Enter.';
    toast('Comando serial copiado!');
  }).catch(() => {
    prompt('Copie o comando para colar no Serial Monitor:', payload);
  });
});

// Botão Gravar no ESP32 via Web Serial USB
$('esp-save-usb-btn')?.addEventListener('click', async () => {
  const ssid = $('esp-wifi-ssid').value.trim();
  const pass = $('esp-wifi-pass').value.trim();
  const broker = $('esp-broker-ip').value.trim() || '127.0.0.1';
  const topic = $('esp-topic').value.trim() || 'str/ddr/passos';

  if (!ssid) {
    alert('Por favor, informe o nome da rede Wi-Fi (SSID).');
    $('esp-wifi-ssid').focus();
    return;
  }

  try {
    localStorage.setItem('evil-dance-esp-config', JSON.stringify({ ssid, broker, topic }));
  } catch {}

  const payload = `CFG:{"ssid":"${ssid}","pass":"${pass}","broker":"${broker}","topic":"${topic}"}\n`;

  if (!('serial' in navigator)) {
    navigator.clipboard.writeText(payload);
    $('esp-config-status').textContent = '⚠️ Web Serial não suportado neste navegador. Comando copiado! Cole no Serial Monitor.';
    return;
  }

  try {
    $('esp-config-status').textContent = '🔌 Selecione a porta COM do ESP32 na janela do navegador...';
    $('esp-config-status').style.color = '#38bdf8';
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });

    const encoder = new TextEncoder();
    const writer = port.writable.getWriter();
    await writer.write(encoder.encode(payload));
    writer.releaseLock();

    $('esp-config-status').textContent = `💾 Gravado na Flash! ESP32 conectando à rede "${ssid}"...`;
    $('esp-config-status').style.color = '#f59e0b';

    // Lê a resposta do ESP32 em tempo real para mostrar na tela se conectou ou falhou
    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = port.readable.pipeTo(textDecoder.writable);
    const reader = textDecoder.readable.getReader();

    let buffer = '';
    const timeout = Date.now() + 20000; // 20s de limite

    try {
      while (Date.now() < timeout) {
        const readPromise = reader.read();
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500));
        let readResult;
        try {
          readResult = await Promise.race([readPromise, timeoutPromise]);
        } catch {
          continue;
        }

        const { value, done } = readResult;
        if (done) break;
        if (value) {
          buffer += value;
          if (buffer.includes('STATUS:WIFI_CONNECTING') || buffer.includes('[Wi-Fi] Conectando')) {
            $('esp-config-status').textContent = `🔄 ESP32 conectando ao Wi-Fi "${ssid}"...`;
            $('esp-config-status').style.color = '#f59e0b';
          }
          if (buffer.includes('STATUS:WIFI_OK:') || buffer.includes('CONECTADO COM SUCESSO')) {
            const ipMatch = buffer.match(/STATUS:WIFI_OK:([0-9.]+)/) || buffer.match(/IP obtido pelo ESP32: ([0-9.]+)/);
            const ip = ipMatch ? ipMatch[1] : '';
            $('esp-config-status').textContent = `✅ Wi-Fi Conectado com sucesso! IP do ESP32: ${ip || 'OK'}`;
            $('esp-config-status').style.color = '#22c55e';
            updateEspHardwareUI(true, { ip });
            toast(`✅ ESP32 Conectado ao Wi-Fi! IP: ${ip || 'OK'}`);
            break;
          }
          if (buffer.includes('STATUS:WIFI_FAIL') || buffer.includes('FALHA NA CONEXÃO')) {
            $('esp-config-status').textContent = `❌ Falha ao conectar ao Wi-Fi "${ssid}". Verifique a senha ou use rede 2.4GHz!`;
            $('esp-config-status').style.color = '#ef4444';
            toast(`❌ Falha no Wi-Fi do ESP32`);
            break;
          }
        }
      }
    } finally {
      try {
        await reader.cancel();
        await readableStreamClosed.catch(() => {});
        await port.close();
      } catch {}
    }
  } catch (err) {
    if (err.name === 'NotFoundError') {
      $('esp-config-status').textContent = 'Nenhuma porta selecionada.';
    } else {
      $('esp-config-status').textContent = 'Erro ao enviar via USB: ' + (err.message || err);
    }
  }
});

$('mqtt-close-btn').addEventListener('click', () => $('mqtt-modal').close());
$('mqtt-modal').addEventListener('click', event => {
  if (event.target === $('mqtt-modal')) $('mqtt-modal').close();
});

$('mqtt-connect-btn').addEventListener('click', () => {
  mqttConfig.url = $('mqtt-url-input').value.trim() || 'ws://localhost:9001';
  mqttConfig.topic = $('mqtt-topic-input').value.trim() || 'str/ddr/passos';
  mqttConfig.cmdTopic = $('mqtt-cmd-topic-input').value.trim() || 'str/ddr/comando';
  try { localStorage.setItem('evil-dance-mqtt-config', JSON.stringify(mqttConfig)); } catch {}
  mqttClient.connect({ url: mqttConfig.url, subscriptions: [mqttConfig.topic, 'str/ddr/status'] });
  $('mqtt-modal').close();
  toast('Conectando ao broker MQTT...');
});

$('mqtt-disconnect-btn').addEventListener('click', () => {
  mqttClient.disconnect();
  $('mqtt-modal').close();
  toast('MQTT desconectado.');
});

// Limpar Leaderboard com confirmação
$('clear-leaderboard-btn')?.addEventListener('click', () => {
  if (confirm('Tem certeza que deseja zerar o placar da feira?')) {
    clearLeaderboard();
    renderLeaderboard();
    toast('Placar zerado.');
  }
});

const fullscreenButton = $('fullscreen-button');
function updateFullscreenButton() {
  const active = !!document.fullscreenElement;
  fullscreenButton.setAttribute('aria-pressed', String(active));
  fullscreenButton.querySelector('span').textContent = active ? 'Sair da tela cheia' : 'Tela cheia';
  fullscreenButton.title = active ? 'Sair da tela cheia' : 'Ativar tela cheia';
  fullscreenButton.setAttribute('aria-label', fullscreenButton.title);
}
fullscreenButton.disabled = !document.fullscreenEnabled;
updateFullscreenButton();
fullscreenButton.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { toast('Não foi possível ativar a tela cheia neste navegador.'); }
});
document.addEventListener('fullscreenchange', updateFullscreenButton);

$('pause-button').addEventListener('click', togglePause);
$('resume-button').addEventListener('click', togglePause);
$('result-back').addEventListener('click', showLibrary);
$('replay-button').addEventListener('click', startGame);
$('results-dialog').addEventListener('cancel', event => { event.preventDefault(); showLibrary(); });

$('preview-button').addEventListener('click', () => {
  if (preview) { stopPreview(); return; }
  withBusy(async () => {
    await getAudioContext().resume(); if (!await ensurePrepared()) return;
    preview = getAudioContext().createBufferSource(); preview.buffer = prepared.buffer;
    previewGain = getAudioContext().createGain(); previewGain.gain.value = .6; preview.connect(previewGain); previewGain.connect(getAudioContext().destination);
    preview.onended = stopPreview;
    preview.start(0, 0, Math.min(12, prepared.buffer.duration));
    $('preview-button').textContent = 'Parar prévia'; previewTimer = setTimeout(stopPreview, 12500);
  });
});

$('export-button').addEventListener('click', () => withBusy(async () => {
  if (!await ensurePrepared()) return;
  const { analysis } = prepared;
  const exportData = {
    ...chart, track: { title: selected.title, artist: selected.artist, src: selected.src || null, filename: selected.file?.name || null },
    timeMeaning: 'Seconds from audio start when the note reaches the target, before calibration offset.',
    analysis: {
      version: analysis.version, estimatedBpm: analysis.bpm, confidence: analysis.confidence,
      onsetCount: analysis.onsets.length, bands: { low: '43–200 Hz', mid: '200–2000 Hz', high: '2000–5512 Hz' },
      normalizedFluxShares: analysis.bands, onsets: analysis.onsets
    }, calibrationOffsetMs: Number($('timing-offset').value)
  };
  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url;
  link.download = `${selected.id}-${gameMode === 'competition' ? 'desafio' : difficulty}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Fase exportada com os passos e os dados da análise.');
}));

document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => {
  if (busy) return;
  filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(item => { const active = item === button; item.classList.toggle('active', active); item.setAttribute('aria-pressed', String(active)); });
  renderTracks();
}));

document.querySelectorAll('[data-difficulty]').forEach(button => button.addEventListener('click', () => {
  difficulty = button.dataset.difficulty;
  document.querySelectorAll('[data-difficulty]').forEach(item => { const active = item === button; item.classList.toggle('active', active); item.setAttribute('aria-pressed', String(active)); });
  $('difficulty-hint').textContent = hints[difficulty];
  try { updateChart(); } catch (error) { toast(error.message); }
}));

$('session-length').addEventListener('change', () => { try { updateChart(); } catch (error) { toast(error.message); } });
$('manual-bpm').addEventListener('change', () => { try { updateChart(); } catch (error) { toast(error.message); } });

let savedOffset = 0;
try { savedOffset = Math.min(250, Math.max(-250, Number(localStorage.getItem('evil-dance-offset')) || 0)); } catch {}
$('timing-offset').value = savedOffset; $('offset-value').textContent = `${savedOffset} ms`;
$('timing-offset').addEventListener('input', event => {
  $('offset-value').textContent = `${event.target.value} ms`;
  try { localStorage.setItem('evil-dance-offset', event.target.value); } catch {}
});

$('import-button').addEventListener('click', () => { importTarget = null; $('audio-import').click(); });
$('audio-import').addEventListener('change', async event => {
  const file = event.target.files[0]; event.target.value = ''; if (!file) return;
  if (file.size > 50 * 1024 * 1024) { toast('Escolha um áudio de até 50 MB.'); return; }
  if (busy) return;
  const target = importTarget; importTarget = null;
  const track = target || { id: crypto.randomUUID(), title: file.name.replace(/\.[^.]+$/, ''), artist: 'Seu áudio · nesta sessão', category: 'imported', genre: 'Importada', cover: 'local', tag: 'Seu som, seu mapa', description: 'Uma nova música para encontrar seu ritmo.' };
  track.file = file; forgetTrack(track.id); if (!target) tracks.push(track);
  filter = track.category;
  document.querySelectorAll('[data-filter]').forEach(item => { const active = item.dataset.filter === filter; item.classList.toggle('active', active); item.setAttribute('aria-pressed', String(active)); });
  selectTrack(track);
  await withBusy(async () => { if (await ensurePrepared()) toast('Áudio carregado. Sua fase está pronta para jogar.'); });
});
$('audio-import').addEventListener('cancel', () => { importTarget = null; });

$('nav-how').addEventListener('click', () => { if (game) showLibrary(); $('how-to').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); });
$('nav-library').addEventListener('click', () => { if (game) showLibrary(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
window.addEventListener('resize', () => drawWaveform());

// Inicialização
$('difficulty-wrapper').style.display = 'none'; // Inicia no Modo Competição
$('competition-hint').style.display = 'flex';
renderTracks();
drawWaveform();
renderLeaderboard();

// Easter egg do vídeo
document.querySelectorAll('.dance-easter-egg').forEach(container => {
  const video = container.querySelector('video');
  if (!video) return;
  container.addEventListener('pointerenter', async event => {
    if (event.pointerType === 'touch') return;
    try {
      video.currentTime = 0;
      await video.play();
      if (container.matches(':hover')) container.classList.add('show-original');
      else video.pause();
    } catch { container.classList.remove('show-original'); }
  });
  container.addEventListener('pointerleave', () => {
    container.classList.remove('show-original'); video.pause();
  });
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) document.querySelectorAll('.dance-easter-egg').forEach(container => {
    container.classList.remove('show-original'); container.querySelector('video')?.pause();
  });
});

if (location.protocol === 'file:') toast('Abra com npm start ou Live Server para carregar o áudio e gerar as fases.');
