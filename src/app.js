import { tracks } from './data/catalog.js';
import { prepareTrack, forgetTrack, getAudioContext } from './audio/audio.js';
import { generateChart, LEVELS } from './audio/analysis.js';
import { InputRouter } from './input/input.js';
import { MqttClient } from './input/mqtt-client.js';
import { Game, formatTime } from './game/game.js';
import {
  getSavedPlayerName, savePlayerName, loadLeaderboard, addLeaderboardEntry, clearLeaderboard,
  getCompetitionTrackId, setCompetitionTrackId
} from './game/ranking.js';

const $ = id => document.getElementById(id);
let competitionTrackId = getCompetitionTrackId();
let selected = tracks.find(t => t.id === competitionTrackId) || tracks[0];
let filter = 'local', difficulty = 'easy', game = null;
let gameMode = 'competition'; // 'competition' | 'free'
let prepared = null, chart = null, preview = null, previewGain = null, previewTimer = null, busy = false;
let selectionVersion = 0, importTarget = null;
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const hints = {
  easy: 'Uma seta por vez, com espaço para respirar.',
  normal: 'Ritmo constante, acompanhando a batida principal.',
  hard: 'Ritmo acelerado com ataques extras. Sem passos simultâneos.',
  progressive: '3 estágios progressivos: Aquecimento → Ritmo → Sprint Final.'
};

const descriptions = {
  local: 'Músicas salvas prontas para jogar — ou arraste qualquer MP3/WAV para cá para importar.',
  imported: 'Suas músicas importadas nesta sessão. Você também pode arrastar arquivos MP3/WAV/OGG direto para esta lista.'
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
    text.textContent = 'Controlador MQTT';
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
        toast(`🎮 Controlador ESP32 Online! (IP: ${data.ip || 'OK'})`);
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
      toast(`⚡ Comando recebido do ESP32: ${parsedDir.toUpperCase()} (Conexão OK!)`);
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
  const firstSlot = $('leaderboard-first-slot');
  const runners = $('leaderboard-runners');
  if (!tbody) return;
  tbody.replaceChildren();
  const list = loadLeaderboard().filter(entry => !entry.mode || entry.mode === 'competition');

  if (firstSlot) {
    firstSlot.replaceChildren();
    if (list.length >= 1) {
      const first = list[0];
      firstSlot.hidden = false;
      const card = document.createElement('div');
      card.className = 'podium-card podium-1';
      card.innerHTML = `
        <span class="podium-rank">🥇 1º LUGAR · LÍDER DA FEIRA</span>
        <strong class="podium-name">${escapeHTML(first.name)}</strong>
        <span class="podium-score">${first.score.toLocaleString('pt-BR')} pts</span>
        <span class="podium-meta">${first.accuracy}% precisão · Combo ${first.bestCombo}×</span>
      `;
      firstSlot.append(card);
    } else {
      firstSlot.hidden = true;
    }
  }

  if (runners) {
    runners.replaceChildren();
    if (list.length >= 2) {
      runners.hidden = false;
      const medals = ['🥈 2º LUGAR', '🥉 3º LUGAR'];
      list.slice(1, 3).forEach((entry, idx) => {
        const card = document.createElement('div');
        card.className = `podium-card podium-${idx + 2}`;
        card.innerHTML = `
          <span class="podium-rank">${medals[idx]}</span>
          <strong class="podium-name">${escapeHTML(entry.name)}</strong>
          <span class="podium-score">${entry.score.toLocaleString('pt-BR')} pts</span>
          <span class="podium-meta">${entry.accuracy}% precisão · Combo ${entry.bestCombo}×</span>
        `;
        runners.append(card);
      });
    } else {
      runners.hidden = true;
    }
  }

  const tableWrap = tbody.closest('table')?.parentElement;

  if (!list.length) {
    if (tableWrap) tableWrap.hidden = false;
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="5" class="muted" style="text-align:center; padding: 24px; font-size: 15px;">Nenhuma pontuação registrada ainda. Jogue o Modo Competição para entrar no placar!</td>';
    tbody.append(tr);
    return;
  }

  const rest = list.slice(3);
  if (!rest.length) {
    if (tableWrap) tableWrap.hidden = true;
    return;
  }

  if (tableWrap) tableWrap.hidden = false;
  rest.forEach((entry, i) => {
    const pos = i + 4;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="rank-badge">${pos}º</span></td>
      <td><strong>${escapeHTML(entry.name)}</strong></td>
      <td><strong style="color:#22e564;">${entry.score.toLocaleString('pt-BR')}</strong></td>
      <td>${entry.accuracy}%</td>
      <td>${entry.bestCombo}×</td>
    `;
    tbody.append(tr);
  });
}

// -------------------------------------------------------------
// TRACKS & SELECTION
// -------------------------------------------------------------
function updateChallengeTrackButton() {
  const btn = $('set-challenge-track-btn');
  if (!btn) return;
  const isOfficial = selected.id === competitionTrackId;
  btn.textContent = isOfficial ? '🏆 Esta é a Música do Desafio' : '⭐ Definir como Música do Desafio';
  btn.classList.toggle('is-official', isOfficial);
}

function renderTracks() {
  const list = $('song-list'); list.replaceChildren();
  const visible = tracks.filter(track => track.category === filter);
  if (!visible.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state';
    empty.innerHTML = 'Nenhuma música importada ainda.<br><small>Clique em <strong>Importar música</strong> ou arraste um arquivo MP3/WAV/OGG para cá.</small>';
    list.append(empty);
  }
  visible.forEach(track => {
    const row = document.createElement('div'); row.className = 'song-row';
    const button = document.createElement('button'); button.className = `song-card${selected.id === track.id ? ' selected' : ''}`;
    button.setAttribute('aria-pressed', String(selected.id === track.id));
    button.setAttribute('aria-label', `Selecionar ${track.title}, ${track.artist}`);
    const title = escapeHTML(track.title), artist = escapeHTML(track.artist);
    const isChallenge = track.id === competitionTrackId;
    const challengePill = isChallenge ? '<span class="challenge-pill">🏆 MÚSICA DO DESAFIO</span>' : '';
    button.innerHTML = `<span class="song-art cover-${track.cover}" aria-hidden="true"><small>EVIL DANCE</small><strong>${escapeHTML(track.short || track.title).replaceAll('\n', '<br>')}</strong></span><span class="song-info"><span class="tag">${escapeHTML(track.file ? 'Áudio importado' : track.tag)}</span>${challengePill}<h3>${title}</h3><p>${artist}</p><span class="song-meta"><span>${escapeHTML(track.genre)}</span><span>${track.bpm ? Math.round(track.bpm) + ' BPM' : 'BPM automático'}</span><span>${track.duration ? formatTime(track.duration) : 'Auto map'}</span></span></span><span class="song-state${selected.id === track.id ? ' check' : ''}" aria-hidden="true">${selected.id === track.id ? '✓' : '<svg><use href="#i-play"/></svg>'}</span>`;
    button.addEventListener('click', () => {
      selectTrack(track);
      if (matchMedia('(max-width: 650px)').matches) $('setup-title').parentElement.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    }); row.append(button);
    list.append(row);
  });
  $('filter-description').textContent = descriptions[filter] || descriptions.local;
  const savedCountEl = $('saved-count');
  if (savedCountEl) savedCountEl.textContent = tracks.filter(track => track.category === 'local').length;
  $('import-count').textContent = tracks.filter(track => track.category === 'imported').length;
  updateChallengeTrackButton();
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
  const playerName = $('player-name-input').value.trim() || 'Jogador';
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
  
  const currentDiffLabel = gameMode === 'competition' ? 'Modo Competição' : LEVELS[difficulty].label;
  $('result-song').textContent = `${selected.title} · ${currentDiffLabel}`;
  $('result-score').textContent = result.points.toLocaleString('pt-BR');
  $('result-accuracy').textContent = `${result.accuracy.toFixed(1)}%`; $('result-combo').textContent = `${result.bestCombo}×`;
  
  const hits = result.perfect + result.good + result.ok;
  const advice = result.accuracy >= 95 ? 'Ritmo impecável!' : result.accuracy >= 85 ? 'Ótima partida!' : result.accuracy >= 70 ? 'Bom ritmo!' : 'Continue praticando!';
  $('result-summary').textContent = `Você acertou ${hits} de ${result.total} passos. ${advice}`;
  $('result-hits').textContent = `${result.perfect} perfeitos · ${result.good} muito bons · ${result.ok} quase · ${result.miss} perdidos · ${result.wrong} fora do tempo`;

  // Salva no Ranking Geral apenas no Modo Competição e mostra animação de posição
  const rankShowcase = $('result-rank-showcase');
  const rankBanner = $('result-rank-banner');
  const miniRanking = $('result-mini-ranking');

  if (gameMode === 'competition') {
    const playerName = $('player-name-input').value.trim() || 'Jogador';
    const saved = addLeaderboardEntry({
      name: playerName,
      score: result.points,
      accuracy: result.accuracy,
      bestCombo: result.bestCombo,
      stageReached: result.stageReached || 1,
      wonBombom: false,
      mode: 'competition',
      trackTitle: selected.title
    });

    if (rankShowcase && rankBanner && miniRanking) {
      const compList = saved.list.filter(e => !e.mode || e.mode === 'competition');
      const rank = compList.findIndex(e => e.id === saved.entry.id) + 1;
      const tierClass = rank === 1 ? 'rank-gold' : rank === 2 ? 'rank-silver' : rank === 3 ? 'rank-bronze' : 'rank-normal';
      const headline = rank === 1
        ? '🥇 1º LUGAR · NOVO RECORDE!'
        : rank === 2
          ? '🥈 2º LUGAR NO RANKING!'
          : rank === 3
            ? '🥉 3º LUGAR NO PÓDIO!'
            : `🏆 ${rank}º LUGAR NO RANKING`;

      rankBanner.className = `result-rank-banner ${tierClass}`;
      rankBanner.innerHTML = `<strong>${headline}</strong><small>${escapeHTML(saved.entry.name)} · de ${compList.length} ${compList.length === 1 ? 'jogador' : 'jogadores'}</small>`;

      // Monta prévia animada com Top 3 + linha do próprio jogador (se estiver abaixo do Top 3)
      miniRanking.replaceChildren();
      const previewItems = compList.slice(0, 3).map((item, idx) => ({ item, pos: idx + 1 }));
      if (rank > 3) {
        previewItems.push({ item: saved.entry, pos: rank, isGap: rank > 4 });
      }
      previewItems.forEach(({ item, pos, isGap }, i) => {
        if (isGap) {
          const sep = document.createElement('div');
          sep.className = 'mini-rank-sep';
          sep.textContent = '• • •';
          miniRanking.append(sep);
        }
        const row = document.createElement('div');
        const isCurrent = item.id === saved.entry.id;
        row.className = `mini-rank-row${isCurrent ? ' is-current' : ''}`;
        row.style.animationDelay = `${0.12 + i * 0.1}s`;
        const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : `${pos}º`;
        row.innerHTML = `
          <span class="mini-rank-pos">${medal}</span>
          <span class="mini-rank-name">${escapeHTML(item.name)}${isCurrent ? ' <em>(Você)</em>' : ''}</span>
          <strong class="mini-rank-score">${item.score.toLocaleString('pt-BR')} pts</strong>
        `;
        miniRanking.append(row);
      });

      rankShowcase.hidden = false;
    }
  } else if (rankShowcase) {
    rankShowcase.hidden = true;
  }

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
  
  // Seleciona automaticamente a faixa oficial do Modo Competição
  const compTrack = tracks.find(t => t.id === competitionTrackId) || tracks[0];
  if (compTrack && selected.id !== compTrack.id) {
    filter = compTrack.category;
    document.querySelectorAll('[data-filter]').forEach(item => {
      const active = item.dataset.filter === filter;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    selectTrack(compTrack);
  } else {
    updateChart();
  }
});

$('set-challenge-track-btn')?.addEventListener('click', () => {
  competitionTrackId = selected.id;
  setCompetitionTrackId(selected.id);
  renderTracks();
  toast(`🏆 "${selected.title}" definida como Música do Desafio!`);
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

  // Auto-detecta IP local atual do servidor (sempre atualiza se era IP de rede local antiga)
  try {
    const res = await fetch('/api/info', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const currentVal = $('esp-broker-ip').value.trim();
      const isOldLocalIp = !currentVal || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1)/.test(currentVal);
      if (data.localIp && data.localIp !== '127.0.0.1' && isOldLocalIp) {
        $('esp-broker-ip').value = data.localIp;
      }
      if (data.localIp && $('esp-config-status')) {
        $('esp-config-status').textContent = `📡 IP atual desta máquina: ${data.localIp}`;
        $('esp-config-status').style.color = '#38bdf8';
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
    $('esp-config-status').style.color = '#38bdf8';
    const res = await fetch('/api/info', { cache: 'no-store' });
    if (!res.ok) throw new Error('Servidor /api/info indisponível');
    const data = await res.json();
    if (data.localIp && data.localIp !== '127.0.0.1') {
      $('esp-broker-ip').value = data.localIp;
      $('esp-config-status').textContent = `✅ IP detectado: ${data.localIp} (Porta 1883)`;
      $('esp-config-status').style.color = '#22c55e';
      toast(`IP detectado: ${data.localIp}`);
    } else {
      $('esp-config-status').textContent = '⚠️ Sem Wi-Fi ativo detectado (127.0.0.1). Conecte o notebook ao Wi-Fi/Hotspot.';
      $('esp-config-status').style.color = '#f59e0b';
    }
  } catch {
    $('esp-config-status').textContent = '❌ Não foi possível detectar o IP. Abra o jogo pelo servidor (npm start em http://localhost:4173).';
    $('esp-config-status').style.color = '#ef4444';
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

    // Libera DTR/RTS para não travar o ESP32 em reset e aguarda o boot (~2s) antes de enviar
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch {}

    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = port.readable.pipeTo(textDecoder.writable);
    const reader = textDecoder.readable.getReader();

    $('esp-config-status').textContent = '⏳ Aguardando ESP32 iniciar após abrir a porta USB (2s)...';
    $('esp-config-status').style.color = '#f59e0b';
    await new Promise(r => setTimeout(r, 2200));

    const sendPayload = async () => {
      const encoder = new TextEncoder();
      const writer = port.writable.getWriter();
      try {
        await writer.write(encoder.encode('\n' + payload));
      } finally {
        writer.releaseLock();
      }
    };

    await sendPayload();

    $('esp-config-status').textContent = `💾 Enviado! ESP32 gravando e conectando à rede "${ssid}"...`;
    $('esp-config-status').style.color = '#f59e0b';

    // Lê a resposta do ESP32 em tempo real (com 1 reenvio automático se não acusar recebimento em 3.5s)
    let buffer = '';
    let retried = false;
    const sentAt = Date.now();
    const timeout = Date.now() + 22000;

    try {
      while (Date.now() < timeout) {
        if (!retried && Date.now() - sentAt > 3500 && !buffer.includes('Nova configuração recebida') && !buffer.includes('STATUS:WIFI_')) {
          retried = true;
          $('esp-config-status').textContent = `🔁 Reenviando configuração para o ESP32...`;
          await sendPayload();
        }

        const readPromise = reader.read();
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500));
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
    } else if (/open|busy|access/i.test(err.message || '')) {
      $('esp-config-status').textContent = '❌ Porta COM ocupada! Feche o Serial Monitor da Arduino IDE e tente novamente.';
      $('esp-config-status').style.color = '#ef4444';
    } else {
      $('esp-config-status').textContent = 'Erro ao enviar via USB: ' + (err.message || err);
      $('esp-config-status').style.color = '#ef4444';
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

async function importAudioFile(file) {
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) { toast('Escolha um áudio de até 50 MB.'); return; }
  if (busy) return;
  const target = importTarget; importTarget = null;
  const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Música importada';
  const track = target || {
    id: `imp-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    title: cleanTitle,
    artist: 'Importada nesta sessão',
    category: 'imported',
    genre: 'Importada',
    cover: 'local',
    short: cleanTitle.slice(0, 14).toUpperCase(),
    tag: 'Importada',
    description: 'Áudio importado pronto para gerar mapa automático.'
  };
  track.file = file;
  forgetTrack(track.id);
  if (!target) tracks.unshift(track);
  filter = 'imported';
  document.querySelectorAll('[data-filter]').forEach(item => {
    const active = item.dataset.filter === filter;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  selectTrack(track);
  await withBusy(async () => {
    if (await ensurePrepared()) toast(`✅ "${track.title}" importada e pronta para jogar!`);
  });
}

$('import-button').addEventListener('click', () => { importTarget = null; $('audio-import').click(); });
$('audio-import').addEventListener('change', async event => {
  const file = event.target.files[0]; event.target.value = '';
  await importAudioFile(file);
});
$('audio-import').addEventListener('cancel', () => { importTarget = null; });

// Suporte a arrastar e soltar (Drag & Drop) MP3/WAV/OGG direto na lista de músicas
const musicLibraryEl = document.querySelector('.music-library');
if (musicLibraryEl) {
  ['dragenter', 'dragover'].forEach(evt => musicLibraryEl.addEventListener(evt, e => {
    e.preventDefault();
    $('song-list')?.classList.add('drag-over');
  }));
  ['dragleave', 'drop'].forEach(evt => musicLibraryEl.addEventListener(evt, e => {
    e.preventDefault();
    $('song-list')?.classList.remove('drag-over');
  }));
  musicLibraryEl.addEventListener('drop', async e => {
    const file = e.dataTransfer?.files?.[0];
    if (file) await importAudioFile(file);
  });
}

$('nav-how').addEventListener('click', () => { if (game) showLibrary(); $('how-to').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); });
$('nav-library').addEventListener('click', () => { if (game) showLibrary(); setRankingSpotlight(false); window.scrollTo({ top: 0, behavior: 'smooth' }); });
$('nav-ranking')?.addEventListener('click', () => { if (game) showLibrary(); $('leaderboard-section')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); });

function setRankingSpotlight(active) {
  const section = $('leaderboard-section');
  const btn = $('ranking-fullscreen-btn');
  if (!section || !btn) return;
  section.classList.toggle('leaderboard-spotlight', active);
  document.body.style.overflow = active ? 'hidden' : '';
  btn.textContent = active ? '🎮 Voltar para o Jogo' : '📺 Destacar na Tela';
}

$('ranking-fullscreen-btn')?.addEventListener('click', () => {
  const section = $('leaderboard-section');
  const willActivate = !section.classList.contains('leaderboard-spotlight');
  setRankingSpotlight(willActivate);
  if (willActivate && document.fullscreenEnabled && !document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else if (!willActivate && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
});

// Toggle para mostrar/ocultar a animação grande no rodapé do Ranking
const RANKING_ART_KEY = 'evil-dance-ranking-art';
function updateRankingArtVisibility(visible) {
  const art = $('leaderboard-dancers');
  const stage = $('leaderboard-top-stage');
  const btn = $('ranking-toggle-art-btn');
  if (art) art.hidden = !visible;
  if (stage) stage.classList.toggle('art-hidden', !visible);
  if (btn) btn.textContent = visible ? '🕺 Ocultar animação' : '🕺 Mostrar animação';
  try { localStorage.setItem(RANKING_ART_KEY, visible ? '1' : '0'); } catch {}
}
let rankingArtVisible = true;
try {
  const savedArt = localStorage.getItem(RANKING_ART_KEY);
  if (savedArt === '0') rankingArtVisible = false;
} catch {}
updateRankingArtVisibility(rankingArtVisible);

$('ranking-toggle-art-btn')?.addEventListener('click', () => {
  rankingArtVisible = !rankingArtVisible;
  updateRankingArtVisibility(rankingArtVisible);
});

window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('leaderboard-section')?.classList.contains('leaderboard-spotlight')) {
    setRankingSpotlight(false);
  }
});
window.addEventListener('resize', () => drawWaveform());

// Inicialização
$('difficulty-wrapper').style.display = 'none'; // Inicia no Modo Competição
$('competition-hint').style.display = 'flex';
selectTrack(selected);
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
