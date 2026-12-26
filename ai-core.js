/* GomokuAI - pure browser JS Gomoku search engine.
 * Depends only on the global GomokuRules object (rules.js).
 * Exposes global GomokuAI.chooseMove(board, sideToMove, opts).
 */
(function (root) {
  'use strict';

  var SIZE = 15;
  var CELLS = 225;
  var EMPTY = 0;
  var BLACK = 1;
  var WHITE = 2;
  var DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

  var WIN_SCORE = 10000000;
  var INF = WIN_SCORE * 4;
  /* Pattern value by number of own stones in a 5-cell window. */
  var P = [0, 12, 150, 2600, 90000, WIN_SCORE];
  var DEF_WEIGHT = 1.12;

  var DIFFICULTY = {
    easy:   { budget: 80,  maxDepth: 2, topN: 6,  vcf: false },
    normal: { budget: 180, maxDepth: 3, topN: 8,  vcf: false },
    hard:   { budget: 400, maxDepth: 4, topN: 10, vcf: false },
    master: { budget: 900, maxDepth: 6, topN: 12, vcf: true  }
  };

  /* Precompute every 5-cell window on every line and the windows touching each cell. */
  var WINDOWS = [];
  var CELL_WINDOWS = new Array(CELLS);
  (function buildWindows() {
    var i, r, c, d, k, dr, dc, w, wi;
    for (i = 0; i < CELLS; i++) CELL_WINDOWS[i] = [];
    for (r = 0; r < SIZE; r++) {
      for (c = 0; c < SIZE; c++) {
        for (d = 0; d < 4; d++) {
          dr = DIRS[d][0];
          dc = DIRS[d][1];
          var er = r + dr * 4;
          var ec = c + dc * 4;
          if (er < 0 || er >= SIZE || ec < 0 || ec >= SIZE) continue;
          w = new Int16Array(5);
          for (k = 0; k < 5; k++) w[k] = (r + dr * k) * SIZE + (c + dc * k);
          wi = WINDOWS.length;
          WINDOWS.push(w);
          for (k = 0; k < 5; k++) CELL_WINDOWS[w[k]].push(wi);
        }
      }
    }
  })();

  var PATTERN_NAMES = {
    'five': WIN_SCORE, 'win': WIN_SCORE, '连五': WIN_SCORE, '五连': WIN_SCORE,
    'openfour': 100000, 'open_four': 100000, '活四': 100000,
    'four': 20000, 'rushfour': 20000, 'deadfour': 20000, '冲四': 20000, '眠四': 20000,
    'openthree': 5000, 'open_three': 5000, '活三': 5000,
    'three': 1000, 'sleepthree': 1000, '眠三': 1000,
    'opentwo': 300, 'openthree_': 300, '活二': 300,
    'two': 100, 'sleeptwo': 100, '眠二': 100,
    'one': 10, '活一': 10
  };

  function now() {
    return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
      ? performance.now() : Date.now();
  }

  function getRules() {
    var g = (typeof globalThis !== 'undefined') ? globalThis
      : (typeof window !== 'undefined') ? window
      : (typeof self !== 'undefined') ? self : {};
    return g.GomokuRules || (typeof window !== 'undefined' ? window.GomokuRules : null);
  }

  function patternNameScore(name) {
    if (!name) return 0;
    var key = String(name).toLowerCase();
    for (var k in PATTERN_NAMES) {
      if (!Object.prototype.hasOwnProperty.call(PATTERN_NAMES, k)) continue;
      if (key === k || key.indexOf(k) >= 0) return PATTERN_NAMES[k];
    }
    return 0;
  }

  /* classifyPoint may return a number, a pattern name, or an object with score/type. */
  function extractScore(info) {
    if (typeof info === 'number') return isFinite(info) ? info : 0;
    if (typeof info === 'string') return patternNameScore(info);
    if (info && typeof info === 'object') {
      if (typeof info.attack === 'number' && typeof info.defense === 'number' &&
          isFinite(info.attack) && isFinite(info.defense)) return info.attack + info.defense;
      var keys = ['score', 'value', 'points', 'weight', 'total', 'rank'];
      for (var i = 0; i < keys.length; i++) {
        var v = info[keys[i]];
        if (typeof v === 'number' && isFinite(v)) return v;
      }
      var name = patternNameScore(info.type || info.name || info.pattern || info.kind);
      if (name) return name;
      /* Some rules engines expose boolean pattern flags instead of a numeric score. */
      var flags = ['five', 'openFour', 'open_four', 'four', 'openThree', 'open_three',
                   'three', 'openTwo', 'open_two', 'two'];
      for (var f = 0; f < flags.length; f++) {
        if (info[flags[f]]) return patternNameScore(flags[f]);
      }
      if (typeof info.attack === 'object') return extractScore(info.attack);
      if (typeof info.defense === 'object') return extractScore(info.defense);
    }
    return 0;
  }

  function isForbidden(board, idx, color, ctx) {
    /* Renju legality for black is always enforced, independent of forbiddenCheck
     * (which only controls whether forbidden points are exploited in evaluation). */
    if (ctx.rule !== 'renju' || color !== BLACK || !ctx.rules ||
        typeof ctx.rules.isForbidden !== 'function') return false;
    if (board[idx] !== EMPTY) return false;
    try {
      var res = ctx.rules.isForbidden(board, (idx / SIZE) | 0, idx % SIZE, color, ctx.rule);
      if (!res) return false;
      return typeof res === 'boolean' ? res : !!res.forbidden;
    } catch (e) {
      return false;
    }
  }

  function checkWinAt(board, idx, color, ctx) {
    var r = (idx / SIZE) | 0;
    var c = idx % SIZE;
    if (ctx.rules && typeof ctx.rules.checkWin === 'function') {
      try {
        var res = ctx.rules.checkWin(board, r, c, color, ctx.rule);
        if (res && typeof res.win === 'boolean') return res.win && !res.forbidden;
      } catch (e) { /* fall back to local detection */ }
    }
    for (var d = 0; d < 4; d++) {
      var cnt = 1;
      var dr = DIRS[d][0];
      var dc = DIRS[d][1];
      for (var s = -1; s <= 1; s += 2) {
        var rr = r + dr * s;
        var cc = c + dc * s;
        while (rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE && board[rr * SIZE + cc] === color) {
          cnt++;
          rr += dr * s;
          cc += dc * s;
        }
      }
      if (ctx.rule === 'renju' && color === BLACK) {
        if (cnt === 5) return true;
      } else if (cnt >= 5) {
        return true;
      }
    }
    return false;
  }

  function isWinningMove(board, idx, color, ctx) {
    if (board[idx] !== EMPTY) return false;
    if (isForbidden(board, idx, color, ctx)) return false;
    board[idx] = color;
    var win = checkWinAt(board, idx, color, ctx);
    board[idx] = EMPTY;
    return win;
  }

  /* Normalize GomokuRules.candidates(board, 2) results ([r,c], {r,c}, or index). */
  function rawCandidates(board, rules) {
    var out = [];
    var seen = new Uint8Array(CELLS);
    if (rules && typeof rules.candidates === 'function') {
      try {
        var list = rules.candidates(board, 2);
        if (list && list.length) {
          for (var i = 0; i < list.length; i++) {
            var p = list[i];
            var idx = -1;
            if (typeof p === 'number') {
              idx = p | 0;
            } else if (Array.isArray(p)) {
              if (p.length < 2) continue;
              var ar = p[0] | 0, ac = p[1] | 0;
              if (ar < 0 || ar >= SIZE || ac < 0 || ac >= SIZE) continue;
              idx = ar * SIZE + ac;
            } else if (p && typeof p === 'object') {
              var rr = p.r !== undefined ? p.r : p.row;
              var cc = p.c !== undefined ? p.c : p.col;
              if (rr === undefined || cc === undefined) continue;
              rr = rr | 0; cc = cc | 0;
              if (rr < 0 || rr >= SIZE || cc < 0 || cc >= SIZE) continue;
              idx = rr * SIZE + cc;
            } else {
              continue;
            }
            if (idx >= 0 && idx < CELLS && board[idx] === EMPTY && !seen[idx]) {
              seen[idx] = 1;
              out.push(idx);
            }
          }
        }
      } catch (e) { /* fall back to local generation */ }
    }
    if (out.length === 0) {
      var hasStone = false;
      for (var j = 0; j < CELLS; j++) {
        if (board[j] !== EMPTY) { hasStone = true; break; }
      }
      if (!hasStone) return [7 * SIZE + 7];
      for (var r = 0; r < SIZE; r++) {
        for (var c = 0; c < SIZE; c++) {
          if (board[r * SIZE + c] !== EMPTY) continue;
          var near = false;
          for (var dr = -2; dr <= 2 && !near; dr++) {
            for (var dc = -2; dc <= 2; dc++) {
              var nr = r + dr, nc = c + dc;
              if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] !== EMPTY) {
                near = true;
                break;
              }
            }
          }
          if (near) { var id = r * SIZE + c; seen[id] = 1; out.push(id); }
        }
      }
    }
    return out;
  }

  function checkTime(ctx) {
    if (ctx.timedOut) return;
    if (now() - ctx.start >= ctx.budget) ctx.timedOut = true;
  }

  function tick(ctx) {
    ctx.nodes++;
    if ((ctx.nodes & 255) === 0) checkTime(ctx);
  }

  /* Forbidden points for black are treated as occupied by white during evaluation,
   * so black cannot build through them and white can exploit them. */
  function makeForbiddenMask(board, ctx) {
    if (!ctx.forbiddenCheck || ctx.rule !== 'renju' || !ctx.rules ||
        typeof ctx.rules.isForbidden !== 'function') return null;
    var mask = new Uint8Array(CELLS);
    var raw = rawCandidates(board, ctx.rules);
    for (var i = 0; i < raw.length; i++) {
      if ((i & 31) === 0) checkTime(ctx);
      if (ctx.timedOut) break;
      if (isForbidden(board, raw[i], BLACK, ctx)) mask[raw[i]] = 1;
    }
    return mask;
  }

  function windowScoreForColor(board, w, color, mask) {
    var own = 0, opp = 0;
    for (var k = 0; k < 5; k++) {
      var v = board[w[k]];
      if (v === color) own++;
      else if (v !== EMPTY) opp++;
      else if (mask && color === BLACK && mask[w[k]]) opp++;
    }
    if (own > 0 && opp > 0) return 0;
    return P[own] || 0;
  }

  function pointHeuristic(board, idx, color, mask) {
    var ws = CELL_WINDOWS[idx];
    var s = 0;
    for (var i = 0; i < ws.length; i++) s += windowScoreForColor(board, WINDOWS[ws[i]], color, mask);
    return s;
  }

  function evaluate(board, color, mask) {
    var evalBoard = board;
    if (mask) {
      evalBoard = new Int8Array(board);
      for (var i = 0; i < CELLS; i++) {
        if (mask[i] && evalBoard[i] === EMPTY) evalBoard[i] = WHITE;
      }
    }
    var score = 0;
    for (var wi = 0; wi < WINDOWS.length; wi++) {
      var w = WINDOWS[wi];
      var own = 0, opp = 0;
      for (var k = 0; k < 5; k++) {
        var v = evalBoard[w[k]];
        if (v === color) own++;
        else if (v !== EMPTY) opp++;
      }
      if (own > 0 && opp > 0) continue;
      if (own > 0) score += P[own];
      else if (opp > 0) score -= P[opp] * DEF_WEIGHT;
    }
    var center = 0;
    for (var j = 0; j < CELLS; j++) {
      var stone = board[j];
      if (stone === EMPTY) continue;
      var bias = 14 - (((j / SIZE) | 0) > 7 ? ((j / SIZE) | 0) - 7 : 7 - ((j / SIZE) | 0))
                     - ((j % SIZE) > 7 ? (j % SIZE) - 7 : 7 - (j % SIZE));
      center += (stone === color ? bias : -bias);
    }
    score += center * 3;
    if (score > WIN_SCORE - 1000) score = WIN_SCORE - 1000;
    if (score < -WIN_SCORE + 1000) score = -WIN_SCORE + 1000;
    return score;
  }

  /* Candidate scoring: classifyPoint for attack and defense + local 5-window heuristic. */
  function orderMoves(board, color, raw, topN, ctx, ply, prefilter) {
    var opp = color === BLACK ? WHITE : BLACK;
    var rules = ctx.rules;
    var pre = [];
    var i, idx, r, c, ca, cd, ha, hd, s;
    for (i = 0; i < raw.length; i++) {
      idx = raw[i];
      if (board[idx] !== EMPTY) continue;
      if ((i & 31) === 0) checkTime(ctx);
      if (ctx.timedOut) break;
      ha = pointHeuristic(board, idx, color, ctx.mask);
      hd = pointHeuristic(board, idx, opp, ctx.mask);
      pre.push({ idx: idx, h: ha * 1.1 + hd, ha: ha, hd: hd });
    }
    if (prefilter && pre.length > prefilter) {
      pre.sort(function (a, b) { return b.h - a.h; });
      pre.length = prefilter;
    }
    var scored = [];
    for (i = 0; i < pre.length; i++) {
      idx = pre[i].idx;
      r = (idx / SIZE) | 0;
      c = idx % SIZE;
      ca = 0;
      cd = 0;
      if (rules && typeof rules.classifyPoint === 'function') {
        try {
          ca = extractScore(rules.classifyPoint(board, r, c, color));
          cd = extractScore(rules.classifyPoint(board, r, c, opp));
        } catch (e) { ca = 0; cd = 0; }
      }
      s = ca * 10 + cd * 9 + pre[i].h + (ctx.mask && color === BLACK && ctx.mask[idx] ? -1e9 : 0);
      scored.push({ idx: idx, s: s });
    }
    scored.sort(function (a, b) { return b.s - a.s; });
    var out = [];
    for (i = 0; i < scored.length && out.length < topN; i++) {
      idx = scored[i].idx;
      if (isForbidden(board, idx, color, ctx)) continue;
      out.push(idx);
    }
    return out;
  }

  function findWinningPoints(board, color, ctx, raw, limit) {
    var found = [];
    for (var i = 0; i < raw.length; i++) {
      var idx = raw[i];
      if (board[idx] !== EMPTY) continue;
      if ((i & 31) === 0) checkTime(ctx);
      if (ctx.timedOut) break;
      if (isWinningMove(board, idx, color, ctx)) {
        found.push(idx);
        if (limit && found.length >= limit) break;
      }
    }
    return found;
  }

  function negamax(board, depth, alpha, beta, color, ply, ctx) {
    tick(ctx);
    if (ctx.timedOut) return 0;
    if (depth <= 0) {
      return evaluate(board, color, ctx.mask);
    }
    var raw = rawCandidates(board, ctx.rules);
    var topN = Math.max(4, ctx.topN - Math.min(ply, 4));
    var ordered = orderMoves(board, color, raw, topN, ctx, ply, topN * 2 + 6);
    for (var i = 0; i < ordered.length; i++) {
      if (isWinningMove(board, ordered[i], color, ctx)) return WIN_SCORE - ply;
    }
    var opp = color === BLACK ? WHITE : BLACK;
    var best = -INF;
    for (var j = 0; j < ordered.length; j++) {
      var idx = ordered[j];
      board[idx] = color;
      var sc = -negamax(board, depth - 1, -beta, -alpha, opp, ply + 1, ctx);
      board[idx] = EMPTY;
      if (ctx.timedOut) return 0;
      if (sc > best) best = sc;
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    if (best === -INF) return evaluate(board, color, ctx.mask);
    return best;
  }

  /* VCF: force the opponent to block successive fours until we make five. */
  function findVCF(board, color, ctx, ply, maxPly) {
    if (ctx.timedOut || ply > maxPly) return -1;
    tick(ctx);
    var raw = rawCandidates(board, ctx.rules);
    var wins = findWinningPoints(board, color, ctx, raw, 1);
    if (wins.length > 0) return wins[0];
    if (ply >= maxPly) return -1;
    var opp = color === BLACK ? WHITE : BLACK;
    var ordered = orderMoves(board, color, raw, 8, ctx, ply, 16);
    for (var i = 0; i < ordered.length; i++) {
      tick(ctx);
      if (ctx.timedOut) break;
      var m = ordered[i];
      board[m] = color;
      var raw2 = rawCandidates(board, ctx.rules);
      var ourWins = findWinningPoints(board, color, ctx, raw2, 2);
      var oppWin = findWinningPoints(board, opp, ctx, raw2, 1);
      board[m] = EMPTY;
      if (ourWins.length === 0 || oppWin.length > 0) continue;
      if (ourWins.length >= 2) return m; /* double four: unstoppable */
      var block = ourWins[0];
      if (isForbidden(board, block, opp, ctx)) return m; /* opponent cannot block */
      board[m] = color;
      board[block] = opp;
      var next = findVCF(board, color, ctx, ply + 2, maxPly);
      board[block] = EMPTY;
      board[m] = EMPTY;
      if (next >= 0) return m;
      if (ctx.timedOut) break;
    }
    return -1;
  }

  function chooseMove(board, sideToMove, opts) {
    var start = now();
    opts = opts || {};
    var rules = getRules();
    var cfg = DIFFICULTY[opts.difficulty] || DIFFICULTY.normal;
    var budget = (typeof opts.timeBudgetMs === 'number' && isFinite(opts.timeBudgetMs) && opts.timeBudgetMs > 0)
      ? opts.timeBudgetMs : cfg.budget;
    var aiColor = sideToMove === WHITE ? WHITE : BLACK;
    var opp = aiColor === BLACK ? WHITE : BLACK;

    var work = new Int8Array(CELLS);
    if (board && (board.length !== undefined)) {
      var n = Math.min(CELLS, board.length);
      for (var k = 0; k < n; k++) work[k] = board[k] | 0;
    }

    var ctx = {
      rules: rules,
      rule: opts.rule === 'renju' ? 'renju' : 'free',
      forbiddenCheck: !!opts.forbiddenCheck,
      aiColor: aiColor,
      topN: cfg.topN,
      budget: budget,
      start: start,
      nodes: 0,
      timedOut: false,
      mask: null
    };

    function finish(idx, score, depth) {
      return {
        r: idx >= 0 ? ((idx / SIZE) | 0) : -1,
        c: idx >= 0 ? (idx % SIZE) : -1,
        score: score,
        depth: depth,
        nodes: ctx.nodes,
        elapsedMs: Math.round((now() - start) * 10) / 10
      };
    }

    var raw = rawCandidates(work, rules);
    ctx.mask = makeForbiddenMask(work, ctx);
    if (ctx.timedOut) {
      return finish(raw.length ? raw[0] : 7 * SIZE + 7, 0, 0);
    }

    /* 1. Immediate win. */
    var winIdx = findWinningPoints(work, aiColor, ctx, raw, 1)[0];
    if (winIdx !== undefined) return finish(winIdx, WIN_SCORE, 0);

    /* 2. Block opponent's immediate win. */
    var threats = findWinningPoints(work, opp, ctx, raw, 0);
    if (threats.length > 0) {
      var blockIdx = -1;
      var blockScore = -INF;
      for (var t = 0; t < threats.length; t++) {
        if (isForbidden(work, threats[t], aiColor, ctx)) continue;
        var hs = pointHeuristic(work, threats[t], aiColor, ctx.mask) +
                 pointHeuristic(work, threats[t], opp, ctx.mask);
        if (hs > blockScore) { blockScore = hs; blockIdx = threats[t]; }
      }
      if (blockIdx >= 0) {
        work[blockIdx] = aiColor;
        var ev = evaluate(work, aiColor, ctx.mask);
        work[blockIdx] = EMPTY;
        return finish(blockIdx, ev, 0);
      }
    }

    var ordered = orderMoves(work, aiColor, raw, cfg.topN, ctx, 0, 0);
    if (ordered.length === 0) return finish(-1, 0, 0);

    var bestIdx = ordered[0];
    var bestScore = evaluate(work, aiColor, ctx.mask);
    var bestDepth = 0;

    /* 3. Iterative deepening alpha-beta under a hard time budget. */
    for (var depth = 1; depth <= cfg.maxDepth; depth++) {
      checkTime(ctx);
      if (ctx.timedOut) break;
      var alpha = -INF;
      var beta = INF;
      var iterBest = -INF;
      var iterIdx = -1;
      var iterScores = [];
      for (var m = 0; m < ordered.length; m++) {
        tick(ctx);
        if (ctx.timedOut) break;
        var idx = ordered[m];
        work[idx] = aiColor;
        var sc = -negamax(work, depth - 1, -beta, -alpha, opp, 1, ctx);
        work[idx] = EMPTY;
        if (ctx.timedOut) break;
        iterScores.push({ idx: idx, sc: sc });
        if (sc > iterBest) { iterBest = sc; iterIdx = idx; }
        if (sc > alpha) alpha = sc;
      }
      if (ctx.timedOut) break;
      if (iterIdx >= 0) {
        bestIdx = iterIdx;
        bestScore = iterBest;
        bestDepth = depth;
        iterScores.sort(function (a, b) { return b.sc - a.sc; });
        ordered = [];
        for (var q = 0; q < iterScores.length; q++) ordered.push(iterScores[q].idx);
      }
      if (bestScore >= WIN_SCORE - 100) break;
    }

    /* 4. Master VCF threat search when time remains. */
    if (cfg.vcf && !ctx.timedOut && (now() - start) < ctx.budget * 0.85) {
      var vcf = findVCF(work, aiColor, ctx, 0, 6);
      if (vcf >= 0) {
        bestIdx = vcf;
        bestScore = WIN_SCORE - 10;
        bestDepth = Math.max(bestDepth, 6);
      }
    }

    /* Final legality guard. */
    if (work[bestIdx] !== EMPTY || isForbidden(work, bestIdx, aiColor, ctx)) {
      var fallback = -1;
      for (var f = 0; f < raw.length; f++) {
        if (work[raw[f]] === EMPTY && !isForbidden(work, raw[f], aiColor, ctx)) {
          fallback = raw[f];
          break;
        }
      }
      bestIdx = fallback;
    }
    return finish(bestIdx, bestScore, bestDepth);
  }

  var api = { chooseMove: chooseMove };
  root.GomokuAI = api;
  if (typeof globalThis !== 'undefined' && globalThis !== root) globalThis.GomokuAI = api;
  if (typeof window !== 'undefined' && window !== root) window.GomokuAI = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : self));
