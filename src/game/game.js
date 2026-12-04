import { AudioTransport } from '../audio/audio.js';
import { DIRECTIONS } from '../input/input.js';
import { createScore, judgeTiming, recordJudgment, accuracy, HIT_WINDOWS } from './scoring.js';

const $ = id => document.getElementById(id);
const GHOST_CLICK_LOCKOUT_MS = 320; // Ignora repique mecânico / clique fantasma na mesma seta após acionamento
export const formatTime = seconds => `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, '0')}`;
export function arrowMarkup() { return '<svg aria-hidden="true" viewBox="0 0 48 48"><use href="#i-arrow"/></svg>'; }

export class Game {
  constructor({ buffer, analysis, chart, track, offset = 0, onFinish, onPause }) {
    this.chart = chart; this.analysis = analysis; this.offset = offset;
    this.notes = chart.notes.map(note => ({ ...note, judged: false, el: null }));
    this.transport = new AudioTransport(buffer, chart.duration);
    this.score = createScore(); this.state = 'ready'; this.spawnIndex = 0; this.active = new Set();
    this.currentStage = 0;
    this.lastPressAt = {};
    this.onFinish = onFinish; this.onPause = onPause;
    this.board = $('game-board'); this.layer = $('notes-layer');
    this.board.classList.remove('stage-1', 'stage-2', 'stage-3');
    const stageBanner = $('stage-banner');
    if (stageBanner) { stageBanner.hidden = true; stageBanner.classList.remove('show'); }
    this.grid = $('beat-grid'); this.grid.replaceChildren();
    this.beatLines = Array.from({ length: 32 }, () => {
      const line = document.createElement('div'); line.className = 'beat-line'; this.grid.append(line); return line;
    });
    this.layer.replaceChildren(); $('receptors').replaceChildren();
    this.pads = {};
    DIRECTIONS.forEach(direction => {
      const pad = document.createElement('button');
      pad.className = `pad dir-${direction}`; pad.dataset.key = { LEFT: '←', UP: '↑', DOWN: '↓', RIGHT: '→' }[direction];
      pad.setAttribute('aria-label', { LEFT: 'Esquerda', UP: 'Cima', DOWN: 'Baixo', RIGHT: 'Direita' }[direction]);
      pad.dataset.direction = direction; pad.innerHTML = arrowMarkup();
      this.pads[direction] = pad; $('receptors').append(pad);
    });
    $('playing-title').textContent = track.title;
    $('game-length').textContent = formatTime(chart.duration);
    this.resize = () => {
      this.width = this.board.clientWidth; this.height = this.board.clientHeight;
      // Custom properties can contain clamp()/vw/dvh, not a numeric px value.
      // Measure the resolved elements so responsive/fullscreen sizes stay finite.
      const probe = document.createElement('div');
      probe.className = 'note'; probe.style.visibility = 'hidden';
      probe.setAttribute('aria-hidden', 'true'); this.layer.append(probe);
      this.size = parseFloat(getComputedStyle(probe).width); probe.remove();
      this.padSize = parseFloat(getComputedStyle(this.pads.UP).width);
      const bottom = parseFloat(getComputedStyle($('receptors')).bottom);
      this.target = this.height - bottom - this.padSize / 2;
      this.renderNotes(this.transport.time() - this.offset);
    };
    this.observer = new ResizeObserver(this.resize); this.observer.observe(this.board);
    this.resize(); this.updateHUD();
  }
  async start() {
    await this.transport.resume();
    if (this.state === 'ended') return;
    this.state = 'playing'; this.tick();
  }
  async resume() {
    if (this.state !== 'paused' || this.resuming) return;
    this.resuming = true;
    try {
      await this.transport.resume();
      if (this.state === 'ended') return;
      this.state = 'playing'; this.onPause(false); this.tick();
    }
    finally { this.resuming = false; }
  }
  pause() {
    if (this.state !== 'playing') return;
    this.transport.pause(); this.state = 'paused'; cancelAnimationFrame(this.frame);
    $('game-overlay').hidden = false; $('countdown-label').textContent = 'RESPIRE. A PISTA ESPERA.';
    $('countdown').textContent = 'Pausa'; $('countdown').style.fontSize = '55px';
    const cdDancers = $('countdown-dancers'); if (cdDancers) cdDancers.hidden = true;
    $('resume-button').hidden = false; this.onPause(true);
  }
  togglePause() { return this.state === 'paused' ? this.resume() : this.pause(); }
  tick = () => {
    if (this.state !== 'playing') return;
    const time = this.transport.time(), mapTime = time - this.offset;
    const counting = time < 0;
    $('game-overlay').hidden = !counting;
    $('resume-button').hidden = true;
    if (counting) {
      const cdDancers = $('countdown-dancers'); if (cdDancers) cdDancers.hidden = false;
      $('countdown-label').textContent = 'PREPARE-SE';
      $('countdown').textContent = Math.min(3, Math.ceil(-time)); $('countdown').style.fontSize = '';
    } else if (this.chart.isProgressive) {
      const stage = time < this.chart.duration * 0.30 ? 1 : time < this.chart.duration * 0.70 ? 2 : 3;
      if (stage !== this.currentStage) {
        this.currentStage = stage;
        this.announceStage(stage);
      }
    }
    while (this.spawnIndex < this.notes.length && this.notes[this.spawnIndex].time - this.chart.travel <= mapTime) {
      const note = this.notes[this.spawnIndex++];
      const el = document.createElement('div'); el.className = `note dir-${note.dir}`; el.innerHTML = arrowMarkup();
      el.setAttribute('aria-hidden', 'true'); this.layer.append(el); note.el = el; this.active.add(note);
    }
    for (const note of this.active) {
      if (mapTime - note.time > HIT_WINDOWS.ok) {
        this.consume(note); recordJudgment(this.score, 'miss'); this.feedback('miss'); this.updateHUD();
      }
    }
    this.renderNotes(mapTime);
    $('game-progress-fill').style.width = `${Math.min(100, Math.max(0, time) / this.chart.duration * 100)}%`;
    $('elapsed').textContent = formatTime(time);
    if (time >= this.chart.duration + .25) { this.finish(); return; }
    this.frame = requestAnimationFrame(this.tick);
  };
  renderNotes(mapTime) {
    const speed = (this.target + this.size / 2) / this.chart.travel;
    const period = 60 / this.chart.bpm;
    const phase = this.chart.phase ?? this.analysis.phase;
    const firstBeat = Math.floor((mapTime - phase) / period) - 1;
    this.beatLines.forEach((line, index) => {
      const beat = firstBeat + index;
      const y = this.target + (mapTime - (phase + beat * period)) * speed;
      line.hidden = beat < 0 || y < 0 || y > this.height;
      line.classList.toggle('measure-line', beat % 4 === 0);
      line.style.transform = `translate3d(0,${y}px,0)`;
    });
    for (const note of this.active) {
      const x = (DIRECTIONS.indexOf(note.dir) + .5) * this.width / 4 - this.size / 2;
      const y = this.target + (mapTime - note.time) * speed - this.size / 2;
      note.el.style.transform = `translate3d(${x}px,${y}px,0)`;
    }
  }
  press(direction) {
    const pad = this.pads[direction];
    if (!pad || this.state !== 'playing') return;
    pad.classList.add('active');
    clearTimeout(pad._activeTimer);
    pad._activeTimer = setTimeout(() => {
      pad._activeTimer = null;
      pad.classList.remove('active');
    }, 120);

    const time = this.transport.time(); if (time < 0) return;
    const now = performance.now();
    const mapTime = time - this.offset;
    let closest = null, distance = Infinity;
    for (const note of this.active) {
      const delta = Math.abs(mapTime - note.time);
      if (note.dir === direction && delta < distance) { closest = note; distance = delta; }
    }
    const judgment = closest && judgeTiming(distance);
    if (judgment) {
      this.lastPressAt[direction] = now;
      this.consume(closest); recordJudgment(this.score, judgment); this.feedback(judgment, (mapTime - closest.time) * 1000);
      pad.classList.remove('hit'); void pad.offsetWidth; pad.classList.add('hit');
      this.particles(direction);
    } else {
      // Se chegou outro pulso na mesma seta em menos de 320ms, é repique físico (clique fantasma) — ignora sem quebrar o combo
      if (now - (this.lastPressAt[direction] || 0) < GHOST_CLICK_LOCKOUT_MS) return;
      this.lastPressAt[direction] = now;
      recordJudgment(this.score, 'wrong'); this.feedback('wrong');
    }
    this.updateHUD();
  }
  release(direction) {
    const pad = this.pads[direction];
    if (!pad) return;
    if (pad._activeTimer) return; // Permite que o pulso visual de 120ms termine
    pad.classList.remove('active');
  }
  consume(note) { note.judged = true; note.el?.remove(); note.el = null; this.active.delete(note); }
  announceStage(stage) {
    const banner = $('stage-banner');
    if (!banner) return;
    const config = {
      1: { title: '🟢 FASE 1 · AQUECIMENTO', sub: 'PEGUE O RITMO DA MÚSICA', cls: 'stage-1' },
      2: { title: '🟡 FASE 2 · ACELERANDO!', sub: 'MAIS SETAS NA PISTA — MANTENHA O COMBO!', cls: 'stage-2' },
      3: { title: '🔥 FASE 3 · SPRINT FINAL!', sub: 'VELOCIDADE MÁXIMA — DÊ TUDO NO FINAL!', cls: 'stage-3' }
    }[stage];
    if (!config) return;
    this.board.classList.remove('stage-1', 'stage-2', 'stage-3');
    this.board.classList.add(config.cls);
    banner.className = `stage-banner ${config.cls}`;
    banner.innerHTML = `<strong>${config.title}</strong><small>${config.sub}</small>`;
    banner.hidden = false;
    void banner.offsetWidth;
    banner.classList.add('show');
    clearTimeout(this.stageTimer);
    this.stageTimer = setTimeout(() => {
      banner.classList.remove('show');
      banner.hidden = true;
    }, 2200);
  }
  feedback(type, error = 0) {
    const labels = { perfect: 'Perfeito!', good: 'Muito bem!', ok: 'Bom!', miss: 'Continue!', wrong: 'No ritmo!' };
    const colors = { perfect: '#22e564', good: '#2997ff', ok: '#ffd60a', miss: '#ff3b3b', wrong: '#e2e8f0' };
    const details = { miss: 'UMA NOVA SETA, UMA NOVA CHANCE', wrong: 'ESPERE A SETA ENCONTRAR O ALVO' };
    const el = $('judgment');
    el.replaceChildren(document.createTextNode(labels[type]));
    const detail = document.createElement('small');
    detail.textContent = details[type] || `${error < 0 ? 'ADIANTOU' : 'ATRASOU'} ${Math.abs(Math.round(error))} ms`;
    el.append(detail); el.style.color = colors[type]; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(this.feedbackTimer); this.feedbackTimer = setTimeout(() => el.classList.remove('show'), 750);
  }
  particles(direction) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const x = (DIRECTIONS.indexOf(direction) + .5) * this.width / 4, y = this.target;
    for (let i = 0; i < 8; i++) {
      const particle = document.createElement('i'); particle.className = `hit-particle dir-${direction}`;
      const angle = Math.PI * 2 * i / 8;
      particle.style.left = `${x}px`; particle.style.top = `${y}px`;
      particle.style.setProperty('--dx', `${Math.cos(angle) * 65}px`);
      particle.style.setProperty('--dy', `${Math.sin(angle) * 65}px`);
      this.board.append(particle); particle.addEventListener('animationend', () => particle.remove(), { once: true });
    }
  }
  updateHUD() {
    $('score').textContent = String(this.score.points).padStart(6, '0');
    $('combo').textContent = this.score.combo; $('best-combo').textContent = this.score.bestCombo;
    const value = accuracy(this.score); $('accuracy').textContent = value === null ? '—' : `${value.toFixed(1)}%`;
  }
  finish() {
    for (const note of this.notes) if (!note.judged) { note.judged = true; recordJudgment(this.score, 'miss'); }
    // Identifica maior estágio atingido em modo progressivo
    let stageReached = 1;
    if (this.chart.isProgressive) {
      const judgedNotes = this.notes.filter(n => n.judged && n.stage);
      if (judgedNotes.length) {
        stageReached = Math.max(...judgedNotes.map(n => n.stage));
      }
    }
    const result = {
      ...this.score,
      accuracy: accuracy(this.score) || 0,
      total: this.notes.length,
      stageReached,
      isProgressive: !!this.chart.isProgressive,
      wonBombom: this.chart.isProgressive ? (stageReached >= 2 && this.score.points >= 20000) : false
    };
    this.destroy(); this.onFinish(result);
  }
  destroy() {
    this.state = 'ended'; this.transport.dispose(); cancelAnimationFrame(this.frame); clearTimeout(this.feedbackTimer); clearTimeout(this.stageTimer);
    this.observer.disconnect(); this.layer.replaceChildren(); this.active.clear();
    this.grid.replaceChildren();
    this.board.classList.remove('stage-1', 'stage-2', 'stage-3');
    const stageBanner = $('stage-banner');
    if (stageBanner) { stageBanner.classList.remove('show'); stageBanner.hidden = true; }
    $('judgment').classList.remove('show');
    this.board.querySelectorAll('.hit-particle').forEach(el => el.remove());
    Object.values(this.pads).forEach(pad => pad.classList.remove('active', 'hit'));
  }
}
