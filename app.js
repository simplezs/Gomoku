/* 五子棋 - 主控制器：状态机、Canvas 渲染、事件、计时、复盘、Worker 调度 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const canvas = $('boardCanvas');
  const ctx = canvas.getContext('2d');
  const R = window.GomokuRules;
  const S = window.GomokuStorage;
  const A = window.GomokuAudio;

  const PAD = 30;
  const CELL = (600 - PAD * 2) / (R.SIZE - 1); // 40
  const STARS = [[3, 3], [3, 11], [11, 3], [11, 11], [7, 7]];
  const DIFF_NAME = { easy: '入门', normal: '普通', hard: '困难', master: '大师' };
  const DUR = { easy: 80, normal: 180, hard: 400, master: 900 };
  const DEPTH = { easy: 2, normal: 3, hard: 4, master: 6 };
  const TOPN = { easy: 6, normal: 8, hard: 10, master: 12 };

  const state = {
    settings: S.loadSettings(),
    board: R.createBoard(),
    moves: [],
    result: null,
    phase: 'playing', // 'playing' | 'replay' | 'over'
    replayIndex: 0,
    clock: { enabled: false, limitMs: 0, remain: [0, 0], lastTickAt: 0 },
    aiThinking: false,
    requestId: 0,
    worker: null,
    hover: null,
    hint: null,
    forbiddenSet: new Set(),
    rotateNext: 1,
    timerId: null,
  };

  // ---------- 通用 ----------
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function fmtTime(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  function opponent(c) { return c === R.BLACK ? R.WHITE : R.BLACK; }
  function colorName(c) { return c === R.BLACK ? '黑方' : '白方'; }
  function colorKey(c) { return c === R.BLACK ? 'black' : 'white'; }

  function showModal(title, bodyHtml, onOk, okText = '确定') {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    $('modalOk').textContent = okText;
    $('modal').hidden = false;
    $('modalOk').onclick = () => { closeModal(); if (onOk) onOk(); };
  }
  function closeModal() { $('modal').hidden = true; $('modalOk').onclick = null; }
  $('modalClose').addEventListener('click', closeModal);
  $('modalCancel').addEventListener('click', closeModal);
  document.querySelector('.modal-backdrop').addEventListener('click', closeModal);

  // ---------- 主题与音效 ----------
  function applyTheme() {
    document.documentElement.dataset.theme = state.settings.theme;
    $('themeToggle').textContent = state.settings.theme === 'dark' ? '☀️' : '🌙';
    document.querySelector('meta[name="theme-color"]').content =
      state.settings.theme === 'dark' ? '#141821' : '#f9f3e8';
    draw();
  }
  $('themeToggle').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    S.setTheme(state.settings.theme);
    applyTheme();
  });
  function applyMute() {
    A.setMuted(state.settings.muted);
    $('muteToggle').textContent = state.settings.muted ? '🔇' : '🔊';
  }
  $('muteToggle').addEventListener('click', () => {
    state.settings.muted = !state.settings.muted;
    S.setMuted(state.settings.muted);
    applyMute();
    toast(state.settings.muted ? '已静音' : '音效已开启');
  });

  // ---------- Worker ----------
  function resetWorker() {
    state.requestId++;
    if (state.worker) { state.worker.terminate(); state.worker = null; }
    state.aiThinking = false;
    $('thinkingBadge').hidden = true;
  }
  function ensureWorker() {
    if (state.worker) return state.worker;
    try {
      state.worker = new Worker('ai-worker.js');
      state.worker.onmessage = (e) => onWorkerMessage(e.data);
      state.worker.onerror = () => {
        state.aiThinking = false;
        $('thinkingBadge').hidden = true;
        toast('AI 计算出错，请重试');
      };
    } catch (err) {
      state.worker = null;
    }
    return state.worker;
  }

  function onWorkerMessage(data) {
    if (!data || data.requestId !== state.requestId) return;
    state.aiThinking = false;
    $('thinkingBadge').hidden = true;
    if (data.type === 'error') {
      toast('AI 出错：' + data.message);
      return;
    }
    const m = data.move;
    if (!m || !Number.isInteger(m.r) || !Number.isInteger(m.c)) {
      toast('AI 未找到落点');
      return;
    }
    if (state.phase !== 'playing' || state.result) return;
    const aiColor = state.settings.mode === 'pve' ? opponent(state.settings.humanColor) : state.sideToMove;
    if (state.sideToMove !== aiColor) return; // 防止过期请求或状态漂移导致错方落子
    commitMove(m.r, m.c, aiColor);
  }

  function scheduleAI() {
    if (state.settings.mode !== 'pve' || state.phase !== 'playing' || state.result) return;
    const aiColor = opponent(state.settings.humanColor);
    if (state.sideToMove !== aiColor) return;
    resetWorker();
    const id = state.requestId;
    state.aiThinking = true;
    $('thinkingBadge').hidden = false;
    updateUI();

    const opts = {
      rule: state.settings.rule,
      difficulty: state.settings.difficulty,
      timeBudgetMs: DUR[state.settings.difficulty],
      forbiddenCheck: state.settings.rule === 'renju',
      maxDepth: DEPTH[state.settings.difficulty],
      topN: TOPN[state.settings.difficulty],
    };
    const w = ensureWorker();
    if (w) {
      w.postMessage({
        type: 'think', requestId: id,
        board: state.board, sideToMove: aiColor, opts,
      });
    } else {
      // 降级主线程：限制到最低预算
      setTimeout(() => {
        if (id !== state.requestId) return;
        try {
          const m = window.GomokuAI.chooseMove(state.board, aiColor, { ...opts, timeBudgetMs: 80 });
          onWorkerMessage({ type: 'result', requestId: id, move: m });
        } catch (err) {
          onWorkerMessage({ type: 'error', requestId: id, message: err.message });
        }
      }, 30);
    }
  }

  // ---------- 新局 / 状态 ----------
  function startNewGame(silent = false) {
    resetWorker();
    stopClock();
    state.board = R.createBoard();
    state.moves = [];
    state.result = null;
    state.phase = 'playing';
    state.replayIndex = 0;
    state.hint = null;
    state.hover = null;
    state.forbiddenSet = new Set();

    if (state.settings.mode === 'pve') {
      if (state.settings.color === 'rotate') {
        state.settings.humanColor = state.rotateNext;
        state.rotateNext = opponent(state.rotateNext);
      } else {
        state.settings.humanColor = Number(state.settings.color);
      }
      state.sideToMove = R.BLACK;
    } else {
      state.sideToMove = R.BLACK;
    }

    const limit = Number(state.settings.clock) || 0;
    state.clock = { enabled: limit > 0, limitMs: limit, remain: [limit, limit], lastTickAt: Date.now() };
    if (state.clock.enabled) startClock();
    S.clearResume();
    $('resultOverlay').hidden = true;
    $('replayBar').hidden = true;
    $('resumeBanner').hidden = true;
    updateForbiddenHints();
    updateUI();
    draw();
    if (!silent) toast('新局已开始');
    scheduleAI();
  }

  function updateForbiddenHints() {
    state.forbiddenSet = new Set();
    if (state.settings.rule !== 'renju' || state.phase !== 'playing' || state.result) return;
    if (state.settings.mode === 'pve' && state.settings.humanColor !== R.BLACK) return;
    if (state.sideToMove !== R.BLACK) return;
    for (let r = 0; r < R.SIZE; r++) {
      for (let c = 0; c < R.SIZE; c++) {
        if (state.board[r * R.SIZE + c] !== R.EMPTY) continue;
        const f = R.isForbidden(state.board, r, c, R.BLACK, 'renju');
        if (f.forbidden) state.forbiddenSet.add(r * R.SIZE + c);
      }
    }
  }

  // ---------- 落子 ----------
  function commitMove(r, c, color) {
    if (state.phase !== 'playing' || state.result) return false;
    if (r < 0 || r >= R.SIZE || c < 0 || c >= R.SIZE) return false;
    if (state.board[r * R.SIZE + c] !== R.EMPTY) return false;
    if (state.settings.rule === 'renju' && color === R.BLACK) {
      const f = R.isForbidden(state.board, r, c, R.BLACK, 'renju');
      if (f.forbidden) {
        A.play('forbidden');
        toast('禁手点：' + f.reasons.join('、'));
        return false;
      }
    }

    state.board = R.applyMove(state.board, r, c, color);
    const now = Date.now();
    const elapsed = state.clock.enabled ? state.clock.lastTickAt : now;
    state.moves.push({ r, c, color, ts: now, elapsedMs: 0 });
    state.hint = null;
    A.play('place');

    const chk = R.checkWin(state.board, r, c, color, state.settings.rule);
    if (chk.forbidden) {
      state.result = { winner: opponent(color), reason: chk.reason || 'forbidden', line: [] };
    } else if (chk.win) {
      state.result = { winner: color, reason: chk.reason || 'five', line: chk.line };
    } else if (R.isDraw(state.board)) {
      state.result = { winner: 0, reason: 'draw', line: [] };
    }

    if (state.result) {
      finishGame(state.result);
    } else {
      state.sideToMove = opponent(color);
      if (state.clock.enabled) state.clock.lastTickAt = now;
      updateForbiddenHints();
      updateUI();
      draw();
      saveResume();
      scheduleAI();
    }
    return true;
  }

  function finishGame(result) {
    stopClock();
    resetWorker();
    state.phase = 'over';
    state.result = result;
    S.clearResume();

    let humanOutcome = null;
    if (state.settings.mode === 'pve') {
      if (result.winner === 0) humanOutcome = 'draw';
      else humanOutcome = result.winner === state.settings.humanColor ? 'win' : 'lose';
      S.recordResult({ mode: 'pve', difficulty: state.settings.difficulty, outcome: humanOutcome });
    } else {
      humanOutcome = result.winner === 0 ? 'draw' : 'win';
    }
    A.play(humanOutcome === 'win' ? 'win' : humanOutcome === 'lose' ? 'lose' : 'place');

    const reasonText = {
      five: '五子连珠',
      overline: '长连禁手',
      double3: '三三禁手',
      double4: '四四禁手',
      forbidden: '禁手判负',
      timeout: '超时判负',
      draw: '棋盘已满，和棋',
    }[result.reason] || '对局结束';
    const humanWon = humanOutcome === 'win';
    $('resultIcon').textContent = result.winner === 0 ? '🤝' : (humanWon || state.settings.mode === 'pvp' ? '🎉' : '😔');
    $('resultTitle').textContent = result.winner === 0 ? '和棋' :
      (state.settings.mode === 'pvp' ? `${colorName(result.winner)}获胜` : (humanWon ? '你赢了！' : 'AI 获胜'));
    $('resultDesc').textContent = `${reasonText} · 共 ${state.moves.length} 手`;
    $('resultOverlay').hidden = false;
    updateUI();
    draw();
    renderStats();
  }

  function saveResume() {
    if (state.result || state.phase !== 'playing') return;
    S.saveResume({
      settings: state.settings,
      board: Array.from(state.board),
      moves: state.moves,
      result: state.result,
      sideToMove: state.sideToMove,
      clock: state.clock,
      rotateNext: state.rotateNext,
    });
  }

  // ---------- 计时 ----------
  function startClock() {
    stopClock();
    state.clock.lastTickAt = Date.now();
    state.timerId = setInterval(() => {
      if (!state.clock.enabled || state.phase !== 'playing' || state.result) return;
      const now = Date.now();
      const dt = now - state.clock.lastTickAt;
      state.clock.lastTickAt = now;
      const side = state.sideToMove - 1;
      state.clock.remain[side] = Math.max(0, state.clock.remain[side] - dt);
      updateClockUI();
      if (state.clock.remain[side] === 0) {
        const winner = opponent(state.sideToMove);
        finishGame({ winner, reason: 'timeout', line: [] });
      }
    }, 100);
  }
  function stopClock() {
    if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
  }
  function updateClockUI() {
    $('clockBlackTime').textContent = state.clock.enabled ? fmtTime(state.clock.remain[0]) : '--:--';
    $('clockWhiteTime').textContent = state.clock.enabled ? fmtTime(state.clock.remain[1]) : '--:--';
    const active = state.phase === 'playing' && !state.result ? state.sideToMove : 0;
    $('clockBlack').classList.toggle('active', active === R.BLACK);
    $('clockWhite').classList.toggle('active', active === R.WHITE);
    $('clockBlack').classList.toggle('low', state.clock.enabled && state.clock.remain[0] < 30000);
    $('clockWhite').classList.toggle('low', state.clock.enabled && state.clock.remain[1] < 30000);
  }

  // ---------- Canvas 绘制 ----------
  function draw() {
    const dark = state.settings.theme === 'dark';
    const wood = state.settings.skin === 'wood';
    // 背景
    ctx.fillStyle = wood
      ? (dark ? '#9a7345' : '#e3bd86')
      : (dark ? '#c9a773' : '#f2d9a8');
    ctx.fillRect(0, 0, 600, 600);
    if (wood) {
      ctx.save();
      ctx.globalAlpha = dark ? 0.12 : 0.16;
      for (let y = 0; y < 600; y += 6) {
        ctx.fillStyle = y % 12 === 0 ? '#6b4420' : '#fff3d6';
        ctx.fillRect(0, y, 600, 2);
      }
      ctx.restore();
    }

    // 网格线
    ctx.strokeStyle = dark ? 'rgba(60,40,20,.75)' : 'rgba(110,78,42,.75)';
    ctx.lineWidth = 1;
    for (let i = 0; i < R.SIZE; i++) {
      const p = PAD + i * CELL;
      ctx.beginPath(); ctx.moveTo(PAD, p); ctx.lineTo(600 - PAD, p); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p, PAD); ctx.lineTo(p, 600 - PAD); ctx.stroke();
    }
    // 星位
    ctx.fillStyle = dark ? '#4a3018' : '#6e4b26';
    for (const [r, c] of STARS) {
      ctx.beginPath(); ctx.arc(PAD + c * CELL, PAD + r * CELL, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    // 坐标
    ctx.fillStyle = dark ? 'rgba(50,32,16,.7)' : 'rgba(100,70,38,.7)';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < R.SIZE; i++) {
      ctx.fillText(String.fromCharCode(65 + i), PAD + i * CELL, 12);
      ctx.fillText(String(i + 1), 12, PAD + i * CELL);
    }

    // 展示棋盘（复盘时按 replayIndex 重放）
    const display = state.phase === 'replay' ? replayBoard() : state.board;
    const last = state.phase === 'replay'
      ? (state.replayIndex > 0 ? state.moves[state.replayIndex - 1] : null)
      : (state.moves.length ? state.moves[state.moves.length - 1] : null);

    for (let r = 0; r < R.SIZE; r++) {
      for (let c = 0; c < R.SIZE; c++) {
        const v = display[r * R.SIZE + c];
        if (v) drawStone(PAD + c * CELL, PAD + r * CELL, v, last && last.r === r && last.c === c);
      }
    }

    // 获胜连线
    if (state.result && state.result.line && state.result.line.length && state.phase !== 'replay') {
      const line = state.result.line;
      ctx.save();
      ctx.strokeStyle = 'rgba(224, 60, 40, .85)';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      line.forEach(([r, c], i) => {
        const x = PAD + c * CELL, y = PAD + r * CELL;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 禁手点标红
    if (state.phase === 'playing' && !state.result) {
      ctx.save();
      for (const idx of state.forbiddenSet) {
        const r = Math.floor(idx / R.SIZE), c = idx % R.SIZE;
        const x = PAD + c * CELL, y = PAD + r * CELL;
        ctx.strokeStyle = 'rgba(211, 77, 62, .75)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x - 6, y - 6); ctx.lineTo(x + 6, y + 6);
        ctx.moveTo(x + 6, y - 6); ctx.lineTo(x - 6, y + 6); ctx.stroke();
      }
      ctx.restore();
    }

    // 提示落点
    if (state.hint && state.phase === 'playing' && !state.result) {
      const x = PAD + state.hint.c * CELL, y = PAD + state.hint.r * CELL;
      ctx.save();
      ctx.strokeStyle = '#2f8f5b'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = 'rgba(47,143,91,.35)';
      ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // 悬停预览
    if (state.hover && state.phase === 'playing' && !state.result && !state.aiThinking) {
      const { r, c } = state.hover;
      const idx = r * R.SIZE + c;
      if (display[idx] === R.EMPTY) {
        const x = PAD + c * CELL, y = PAD + r * CELL;
        if (state.forbiddenSet.has(idx)) {
          ctx.save();
          ctx.strokeStyle = 'rgba(211,77,62,.9)'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.moveTo(x - 9, y - 9); ctx.lineTo(x + 9, y + 9);
          ctx.moveTo(x + 9, y - 9); ctx.lineTo(x - 9, y + 9); ctx.stroke();
          ctx.restore();
        } else {
          ctx.save(); ctx.globalAlpha = 0.45;
          drawStone(x, y, state.sideToMove, false);
          ctx.restore();
        }
      }
    }
  }

  function drawStone(x, y, color, isLast) {
    const r = CELL * 0.43;
    const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    if (color === R.BLACK) {
      grad.addColorStop(0, '#5a5a5a'); grad.addColorStop(1, '#121212');
    } else {
      grad.addColorStop(0, '#ffffff'); grad.addColorStop(1, '#d6d0c5');
    }
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = color === R.BLACK ? '#000' : '#aaa396';
    ctx.lineWidth = 0.8; ctx.stroke();
    if (isLast) {
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = color === R.BLACK ? '#f09952' : '#d34d3e';
      ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  function replayBoard() {
    const b = R.createBoard();
    for (let i = 0; i < state.replayIndex && i < state.moves.length; i++) {
      const m = state.moves[i];
      b[m.r * R.SIZE + m.c] = m.color;
    }
    return b;
  }

  // ---------- UI 更新 ----------
  function updateUI() {
    applyClockVisibility();
    updateClockUI();
    $('stepInfo').textContent = `第 ${state.phase === 'replay' ? state.replayIndex : state.moves.length} 手`;
    const cur = state.phase === 'replay'
      ? (state.replayIndex > 0 ? state.moves[state.replayIndex - 1].color : R.BLACK)
      : state.sideToMove;
    $('turnStone').className = 'stone-dot ' + colorKey(cur);
    let turn = state.phase === 'replay' ? '复盘浏览' :
      (state.result ? '对局结束' : `${colorName(cur)}落子`);
    if (state.settings.mode === 'pve' && state.phase === 'playing' && !state.result) {
      turn += (cur === state.settings.humanColor ? '（你）' : '（AI）');
    }
    $('turnText').textContent = turn;
    $('thinkingBadge').hidden = !state.aiThinking;

    const playing = state.phase === 'playing' && !state.result;
    $('undoBtn').disabled = !playing || state.aiThinking;
    $('hintBtn').disabled = !playing || state.aiThinking || (state.settings.mode === 'pvp');
    $('resignBtn').disabled = !playing;
    $('saveRecordBtn').disabled = state.moves.length === 0;
    $('replayBar').hidden = state.phase !== 'replay';
    if (state.phase === 'replay') $('replayPos').textContent = `${state.replayIndex} / ${state.moves.length}`;

    // 设置控件状态与模式相关显示
    $('modeSelect').value = state.settings.mode;
    $('ruleSelect').value = state.settings.rule;
    $('difficultySelect').value = state.settings.difficulty;
    $('colorSelect').value = state.settings.color;
    $('clockSelect').value = String(state.settings.clock);
    $('skinSelect').value = state.settings.skin;
    const isPve = state.settings.mode === 'pve';
    $('difficultyField').hidden = !isPve;
    $('colorField').hidden = !isPve;
  }

  function applyClockVisibility() {
    // 时钟始终显示，未启用时显示 --:--
  }

  function renderStats() {
    const st = S.loadStats();
    $('statsBox').innerHTML = `
      <div class="stat-item"><div class="stat-num">${st.win}</div><div class="stat-label">胜</div></div>
      <div class="stat-item"><div class="stat-num">${st.lose}</div><div class="stat-label">负</div></div>
      <div class="stat-item"><div class="stat-num">${st.draw}</div><div class="stat-label">平</div></div>
      <div class="stats-detail">共 ${st.total} 局 · 当前连胜 ${st.streak} · 最高连胜 ${st.bestStreak}<br>` +
      Object.keys(DIFF_NAME).map((k) => {
        const d = st.byDifficulty[k] || { win: 0, lose: 0, draw: 0 };
        return `${DIFF_NAME[k]} ${d.win}胜${d.lose}负${d.draw}平`;
      }).join(' · ') + '</div>';
  }

  function renderRecords() {
    const list = S.loadRecords();
    $('recordList').innerHTML = list.length ? list.map((rec) => `
      <div class="record-item" data-id="${rec.id}">
        <div class="record-info">
          <div class="record-name">${rec.name || '未命名对局'}</div>
          <div class="record-meta">${rec.moves.length} 手 · ${rec.rule === 'renju' ? '连珠' : '自由'} · ${new Date(rec.createdAt).toLocaleDateString('zh-CN')}</div>
        </div>
        <button class="btn btn-sm" type="button" data-act="load">复盘</button>
        <button class="btn btn-sm" type="button" data-act="del">✕</button>
      </div>`).join('') : '<p class="hint">暂无保存的棋谱</p>';
  }

  // ---------- 交互 ----------
  function canvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width * 600;
    const y = (e.clientY - rect.top) / rect.height * 600;
    const c = Math.round((x - PAD) / CELL);
    const r = Math.round((y - PAD) / CELL);
    if (r < 0 || r >= R.SIZE || c < 0 || c >= R.SIZE) return null;
    if (Math.abs(x - (PAD + c * CELL)) > CELL * 0.48 || Math.abs(y - (PAD + r * CELL)) > CELL * 0.48) return null;
    return { r, c };
  }

  canvas.addEventListener('mousemove', (e) => {
    if (state.phase !== 'playing' || state.result || state.aiThinking) return;
    const p = canvasPos(e);
    if ((p?.r !== state.hover?.r) || (p?.c !== state.hover?.c)) {
      state.hover = p;
      draw();
    }
  });
  canvas.addEventListener('mouseleave', () => { state.hover = null; draw(); });
  canvas.addEventListener('click', (e) => {
    if (state.phase !== 'playing' || state.result) return;
    if (state.aiThinking) { toast('AI 正在思考，请稍候'); return; }
    const p = canvasPos(e);
    if (!p) return;
    if (state.settings.mode === 'pve' && state.sideToMove !== state.settings.humanColor) return;
    commitMove(p.r, p.c, state.sideToMove);
  });

  $('newGameBtn').addEventListener('click', () => startNewGame());
  $('resultNewBtn').addEventListener('click', () => startNewGame());
  $('resultReplayBtn').addEventListener('click', () => enterReplay());

  $('undoBtn').addEventListener('click', () => {
    if (state.phase !== 'playing' || state.result) return;
    resetWorker();
    let steps = 1;
    if (state.settings.mode === 'pve') {
      // 若轮到玩家且 AI 已落子，退 2 手；否则退 1 手
      steps = state.moves.length >= 2 && state.sideToMove === state.settings.humanColor ? 2 : 1;
    }
    steps = Math.min(steps, state.moves.length);
    if (!steps) return;
    const b = R.createBoard();
    const kept = state.moves.slice(0, state.moves.length - steps);
    for (const m of kept) b[m.r * R.SIZE + m.c] = m.color;
    state.board = b;
    state.moves = kept;
    state.result = null;
    state.sideToMove = kept.length ? opponent(kept[kept.length - 1].color) : R.BLACK;
    state.hint = null;
    if (state.clock.enabled) state.clock.lastTickAt = Date.now();
    updateForbiddenHints();
    updateUI();
    draw();
    saveResume();
    toast(`已悔棋 ${steps} 手`);
    scheduleAI();
  });

  $('hintBtn').addEventListener('click', () => {
    if (state.phase !== 'playing' || state.result || state.aiThinking) return;
    if (state.settings.mode !== 'pve') { toast('提示仅用于人机模式'); return; }
    try {
      const m = window.GomokuAI.chooseMove(state.board, state.sideToMove, {
        rule: state.settings.rule, difficulty: 'normal', timeBudgetMs: 150, forbiddenCheck: true,
      });
      if (m && m.r != null) { state.hint = { r: m.r, c: m.c }; draw(); toast('已高亮推荐落点'); }
      else toast('暂无推荐');
    } catch (err) { toast('提示计算失败'); }
  });

  $('resignBtn').addEventListener('click', () => {
    if (state.phase !== 'playing' || state.result) return;
    const loser = state.settings.mode === 'pve' ? state.settings.humanColor : state.sideToMove;
    finishGame({ winner: opponent(loser), reason: 'resign', line: [] });
  });

  // 设置变更（需确认新局）
  function settingsChange(id, key, msg) {
    $(id).addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === state.settings[key]) return;
      const apply = () => {
        state.settings[key] = val;
        S.saveSettings(state.settings);
        startNewGame(true);
        toast(msg || '设置已更新，已开始新局');
      };
      if (state.moves.length > 0 && !state.result) {
        showModal('切换设置', '<p>切换此项将开始新的一局，当前对局进度会丢失，确定继续吗？</p>', apply, '确定切换');
      } else apply();
    });
  }
  settingsChange('modeSelect', 'mode', '已切换对局模式');
  settingsChange('ruleSelect', 'rule', '已切换规则体系');
  settingsChange('difficultySelect', 'difficulty', '已切换 AI 难度');
  settingsChange('colorSelect', 'color', '已切换执子');
  settingsChange('clockSelect', 'clock', '已切换计时设置');
  $('skinSelect').addEventListener('change', (e) => {
    state.settings.skin = e.target.value;
    S.saveSettings(state.settings);
    draw();
  });

  // 复盘
  function enterReplay() {
    if (!state.moves.length) { toast('尚无棋步可复盘'); return; }
    resetWorker();
    stopClock();
    state.phase = 'replay';
    state.replayIndex = state.moves.length;
    $('resultOverlay').hidden = true;
    updateUI();
    draw();
  }
  $('replayFirst').addEventListener('click', () => { state.replayIndex = 0; updateUI(); draw(); });
  $('replayPrev').addEventListener('click', () => { state.replayIndex = Math.max(0, state.replayIndex - 1); updateUI(); draw(); });
  $('replayNext').addEventListener('click', () => { state.replayIndex = Math.min(state.moves.length, state.replayIndex + 1); updateUI(); draw(); });
  $('replayLast').addEventListener('click', () => { state.replayIndex = state.moves.length; updateUI(); draw(); });
  $('replayExit').addEventListener('click', () => {
    state.phase = state.result ? 'over' : 'playing';
    updateUI(); draw();
    if (state.phase === 'over') $('resultOverlay').hidden = false;
    if (state.clock.enabled && state.phase === 'playing' && !state.result) startClock();
  });

  // 棋谱保存与载入
  $('saveRecordBtn').addEventListener('click', () => {
    if (!state.moves.length) return;
    const res = S.saveRecord({
      name: `${state.settings.mode === 'pve' ? '人机' : '双人'} · ${state.settings.rule === 'renju' ? '连珠' : '自由'} · ${DIFF_NAME[state.settings.difficulty] || ''}`,
      mode: state.settings.mode,
      rule: state.settings.rule,
      difficulty: state.settings.difficulty,
      humanColor: state.settings.humanColor,
      moves: state.moves,
      result: state.result,
      createdAt: Date.now(),
      durationMs: state.moves.reduce((a, m) => a + (m.elapsedMs || 0), 0),
    });
    renderRecords();
    toast(`棋谱已保存（共 ${res.records.length} 局，最多 20 局）`);
  });

  $('recordList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const item = b.closest('.record-item');
    const id = item.dataset.id;
    if (b.dataset.act === 'del') {
      S.deleteRecord(id);
      renderRecords();
      toast('已删除棋谱');
    } else if (b.dataset.act === 'load') {
      const rec = S.loadRecords().find((x) => x.id === id);
      if (!rec) return;
      resetWorker(); stopClock(); S.clearResume();
      state.settings = { ...state.settings, ...(rec.settings || {}), mode: rec.mode, rule: rec.rule, difficulty: rec.difficulty };
      S.saveSettings(state.settings);
      state.board = R.createBoard();
      for (const m of rec.moves) state.board[m.r * R.SIZE + m.c] = m.color;
      state.moves = rec.moves.slice();
      state.result = rec.result || null;
      state.sideToMove = state.moves.length ? opponent(state.moves[state.moves.length - 1].color) : R.BLACK;
      state.phase = rec.result ? 'over' : 'playing';
      state.replayIndex = state.moves.length;
      $('resultOverlay').hidden = true;
      updateForbiddenHints();
      updateUI(); draw(); renderRecords();
      enterReplay();
      toast('棋谱已载入，可逐步复盘');
    }
  });

  $('resetStatsBtn').addEventListener('click', () => {
    showModal('重置战绩', '<p>确定清空所有战绩统计吗？此操作不可撤销。</p>', () => {
      S.resetStats(); renderStats(); toast('战绩已重置');
    }, '确定重置');
  });

  // 断点续玩
  $('resumeYes').addEventListener('click', () => {
    const data = S.loadResume();
    if (!data) { $('resumeBanner').hidden = true; return; }
    state.settings = { ...state.settings, ...(data.settings || {}) };
    S.saveSettings(state.settings);
    state.board = R.fromArray ? R.fromArray(data.board) : Int8Array.from(data.board);
    state.moves = data.moves || [];
    state.result = data.result || null;
    state.sideToMove = data.sideToMove || R.BLACK;
    state.clock = data.clock || state.clock;
    state.rotateNext = data.rotateNext || state.rotateNext;
    state.phase = 'playing';
    $('resumeBanner').hidden = true;
    if (state.clock.enabled) startClock();
    updateForbiddenHints(); updateUI(); draw();
    toast('已恢复上次对局');
    scheduleAI();
  });
  $('resumeNo').addEventListener('click', () => {
    S.clearResume();
    $('resumeBanner').hidden = true;
    startNewGame(true);
  });

  // ---------- 启动 ----------
  function init() {
    state.settings = Object.assign({}, S.loadSettings(), state.settings);
    state.settings.theme = S.getTheme() || state.settings.theme || 'light';
    state.settings.muted = S.getMuted();
    applyTheme();
    applyMute();
    updateUI();
    renderStats();
    renderRecords();
    draw();
    if (S.loadResume()) $('resumeBanner').hidden = false;
  }
  init();
})();
