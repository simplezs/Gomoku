/* Gomoku rules engine: board helpers, win/draw detection, Renju forbidden moves, shape scoring. */
(function (root) {
  'use strict';

  var SIZE = 15;
  var CELLS = SIZE * SIZE;
  var EMPTY = 0;
  var BLACK = 1;
  var WHITE = 2;
  var DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  var SCORES = {
    five: 1000000,
    open4: 100000,
    four: 10000,
    open3: 5000,
    three: 1000,
    open2: 300,
    two: 50
  };
  var PATTERN_ORDER = ['five', 'open4', 'four', 'open3', 'three', 'open2', 'two'];

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  function createBoard() {
    return new Int8Array(CELLS);
  }

  function applyMove(board, r, c, color) {
    var next = new Int8Array(board);
    if (inBounds(r, c)) next[r * SIZE + c] = color;
    return next;
  }

  /* Extract the full board line through (r,c) along (dr,dc), with (r,c) holding `color`
   * virtually (callers may pass either a pre-placed or a pre-placement board). */
  function getLine(board, r, c, dr, dc, color) {
    var sr = r;
    var sc = c;
    while (sr - dr >= 0 && sr - dr < SIZE && sc - dc >= 0 && sc - dc < SIZE) {
      sr -= dr;
      sc -= dc;
    }
    var line = [];
    var coords = [];
    var p = -1;
    var cr = sr;
    var cc = sc;
    while (cr >= 0 && cr < SIZE && cc >= 0 && cc < SIZE) {
      if (cr === r && cc === c) {
        p = line.length;
        line.push(color);
      } else {
        line.push(board[cr * SIZE + cc] || EMPTY);
      }
      coords.push([cr, cc]);
      cr += dr;
      cc += dc;
    }
    return { line: line, coords: coords, p: p };
  }

  function runInfo(line, p, color) {
    var left = p;
    while (left - 1 >= 0 && line[left - 1] === color) left--;
    var right = p;
    while (right + 1 < line.length && line[right + 1] === color) right++;
    return { start: left, end: right, count: right - left + 1 };
  }

  /* Empty cells that complete a five from the stones of a four in this line.
   * strictFive (Renju black) rejects extensions that would produce an overline. */
  function fourExtensions(line, p, color, strictFive) {
    var exts = [];
    var n = line.length;
    var minS = Math.max(0, p - 4);
    var maxS = Math.min(p, n - 5);
    for (var s = minS; s <= maxS; s++) {
      var stones = 0;
      var empty = -1;
      var blocked = false;
      for (var i = s; i < s + 5; i++) {
        var v = line[i];
        if (v === color) {
          stones++;
        } else if (v === EMPTY) {
          if (empty !== -1) { blocked = true; break; }
          empty = i;
        } else {
          blocked = true;
          break;
        }
      }
      if (blocked || stones !== 4 || empty === -1) continue;
      var copy = line.slice();
      copy[empty] = color;
      var count = runInfo(copy, p, color).count;
      if (strictFive ? count === 5 : count >= 5) {
        if (exts.indexOf(empty) === -1) exts.push(empty);
      }
    }
    return exts;
  }

  /* Open four: exactly four consecutive stones with both ends empty, and (for Renju
   * black) neither end completing into an overline. */
  function openFourExists(line, p, color, strictFive) {
    var run = runInfo(line, p, color);
    if (run.count !== 4) return false;
    var L = run.start - 1;
    var R = run.end + 1;
    if (L < 0 || R >= line.length) return false;
    if (line[L] !== EMPTY || line[R] !== EMPTY) return false;
    if (strictFive) {
      var leftCopy = line.slice();
      leftCopy[L] = color;
      var rightCopy = line.slice();
      rightCopy[R] = color;
      if (runInfo(leftCopy, p, color).count !== 5) return false;
      if (runInfo(rightCopy, p, color).count !== 5) return false;
    }
    return true;
  }

  /* Open three (活三): one move can turn it into an open four, including jump threes. */
  function openThreeExists(line, p, color, strictFive) {
    var lo = Math.max(0, p - 4);
    var hi = Math.min(line.length - 1, p + 4);
    for (var e = lo; e <= hi; e++) {
      if (line[e] !== EMPTY) continue;
      var copy = line.slice();
      copy[e] = color;
      if (openFourExists(copy, p, color, strictFive)) return true;
    }
    return false;
  }

  /* Sleeping three (眠三): one move can turn it into a four with a winning extension. */
  function sleepThreeExists(line, p, color, strictFive) {
    var lo = Math.max(0, p - 4);
    var hi = Math.min(line.length - 1, p + 4);
    for (var e = lo; e <= hi; e++) {
      if (line[e] !== EMPTY) continue;
      var copy = line.slice();
      copy[e] = color;
      if (fourExtensions(copy, p, color, strictFive).length > 0) return true;
    }
    return false;
  }

  function openTwoExists(line, p, color, strictFive) {
    var lo = Math.max(0, p - 4);
    var hi = Math.min(line.length - 1, p + 4);
    for (var e = lo; e <= hi; e++) {
      if (line[e] !== EMPTY) continue;
      var copy = line.slice();
      copy[e] = color;
      if (openThreeExists(copy, p, color, strictFive)) return true;
    }
    return false;
  }

  function friendlyNearby(line, p, color) {
    for (var d = 1; d <= 4; d++) {
      var l = p - d;
      if (l >= 0) {
        if (line[l] === color) return true;
        if (line[l] !== EMPTY) break;
      }
      var rr = p + d;
      if (rr < line.length) {
        if (line[rr] === color) return true;
        if (line[rr] !== EMPTY) break;
      }
    }
    return false;
  }

  function classifyDirection(line, p, color, strictFive, exts) {
    var run = runInfo(line, p, color);
    if (run.count >= 5) return 'five';
    if (exts.length >= 2 && openFourExists(line, p, color, strictFive)) return 'open4';
    if (exts.length > 0) return 'four';
    if (openThreeExists(line, p, color, strictFive)) return 'open3';
    if (sleepThreeExists(line, p, color, strictFive)) return 'three';
    if (openTwoExists(line, p, color, strictFive)) return 'open2';
    if (friendlyNearby(line, p, color)) return 'two';
    return '';
  }

  function analyze(board, r, c, color, rule) {
    var strictFive = color === BLACK && rule === 'renju';
    var dirs = [];
    var fiveLine = null;
    var overlineLine = null;
    var five = false;
    var overline = false;

    for (var d = 0; d < 4; d++) {
      var info = getLine(board, r, c, DIRS[d][0], DIRS[d][1], color);
      var run = runInfo(info.line, info.p, color);
      var exts = fourExtensions(info.line, info.p, color, strictFive);
      var coords = [];
      for (var i = run.start; i <= run.end; i++) coords.push(info.coords[i]);

      if (run.count === 5) {
        five = true;
        if (!fiveLine || coords.length > fiveLine.length) fiveLine = coords;
      } else if (run.count > 5) {
        overline = true;
        if (!overlineLine || coords.length > overlineLine.length) overlineLine = coords;
      }

      dirs.push({
        info: info,
        run: run,
        exts: exts,
        four: exts.length > 0,
        // A three belonging to a direction that already forms a four is not counted.
        open3: exts.length === 0 && openThreeExists(info.line, info.p, color, strictFive),
        pattern: classifyDirection(info.line, info.p, color, strictFive, exts)
      });
    }

    var fourDirs = 0;
    var open3Dirs = 0;
    for (var k = 0; k < dirs.length; k++) {
      if (dirs[k].four) fourDirs++;
      if (dirs[k].open3) open3Dirs++;
    }

    return {
      dirs: dirs,
      five: five,
      overline: overline,
      fiveLine: fiveLine,
      overlineLine: overlineLine,
      fourDirs: fourDirs,
      open3Dirs: open3Dirs
    };
  }

  function checkWin(board, r, c, color, rule) {
    if (!inBounds(r, c) || (color !== BLACK && color !== WHITE)) {
      return { win: false, forbidden: false, line: [], reason: '' };
    }
    var renju = rule === 'renju';
    var a = analyze(board, r, c, color, renju ? 'renju' : 'free');

    // White and free-rule black win on 5 or more.
    if (color === WHITE || !renju) {
      if (a.five || a.overline) {
        return {
          win: true,
          forbidden: false,
          line: a.overlineLine || a.fiveLine || [],
          reason: 'five'
        };
      }
      return { win: false, forbidden: false, line: [], reason: '' };
    }

    // Renju black: an exact five wins and takes precedence over every forbidden shape.
    if (a.five) {
      return { win: true, forbidden: false, line: a.fiveLine || [], reason: 'five' };
    }
    if (a.overline) {
      return { win: false, forbidden: true, line: [], reason: 'overline' };
    }
    if (a.fourDirs >= 2) {
      return { win: false, forbidden: true, line: [], reason: 'double4' };
    }
    if (a.open3Dirs >= 2) {
      return { win: false, forbidden: true, line: [], reason: 'double3' };
    }
    return { win: false, forbidden: false, line: [], reason: '' };
  }

  function isForbidden(board, r, c, color, rule) {
    if (color !== BLACK || rule !== 'renju' || !inBounds(r, c)) {
      return { forbidden: false, reasons: [] };
    }
    var a = analyze(board, r, c, BLACK, 'renju');
    if (a.five) return { forbidden: false, reasons: [] };

    var reasons = [];
    if (a.overline) reasons.push('overline');
    if (a.fourDirs >= 2) reasons.push('double4');
    if (a.open3Dirs >= 2) reasons.push('double3');
    return { forbidden: reasons.length > 0, reasons: reasons };
  }

  function classifyPoint(board, r, c, color) {
    if (!inBounds(r, c) || (color !== BLACK && color !== WHITE)) {
      return { score: 0, patterns: [] };
    }
    var a = analyze(board, r, c, color, 'free');
    var found = {};
    var score = 0;
    for (var d = 0; d < a.dirs.length; d++) {
      var pattern = a.dirs[d].pattern;
      if (!pattern) continue;
      found[pattern] = true;
      score += SCORES[pattern];
    }
    var patterns = [];
    for (var i = 0; i < PATTERN_ORDER.length; i++) {
      if (found[PATTERN_ORDER[i]]) patterns.push(PATTERN_ORDER[i]);
    }
    return { score: score, patterns: patterns };
  }

  function candidates(board, radius) {
    var rad = typeof radius === 'number' ? radius : 2;
    var hasStone = false;
    for (var i = 0; i < CELLS; i++) {
      if (board[i] !== EMPTY) { hasStone = true; break; }
    }
    if (!hasStone) return [{ r: 7, c: 7 }];

    var out = [];
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        if (board[r * SIZE + c] !== EMPTY) continue;
        var near = false;
        for (var dr = -rad; dr <= rad && !near; dr++) {
          for (var dc = -rad; dc <= rad; dc++) {
            var nr = r + dr;
            var nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE &&
                board[nr * SIZE + nc] !== EMPTY) {
              near = true;
              break;
            }
          }
        }
        if (near) out.push({ r: r, c: c });
      }
    }
    return out;
  }

  function isDraw(board) {
    for (var i = 0; i < CELLS; i++) {
      if (board[i] === EMPTY) return false;
    }
    return true;
  }

  function checkResult(board, lastMove, rule) {
    if (!lastMove || !inBounds(lastMove.r, lastMove.c)) return null;
    var color = lastMove.color;
    var w = checkWin(board, lastMove.r, lastMove.c, color, rule);
    if (w.win) return { winner: color, reason: 'five', line: w.line };
    if (w.forbidden) return { winner: color === BLACK ? WHITE : BLACK, reason: 'forbidden', line: [] };
    if (isDraw(board)) return { winner: 0, reason: 'draw', line: [] };
    return null;
  }

  var GomokuRules = {
    SIZE: SIZE,
    EMPTY: EMPTY,
    BLACK: BLACK,
    WHITE: WHITE,
    createBoard: createBoard,
    applyMove: applyMove,
    checkWin: checkWin,
    isForbidden: isForbidden,
    classifyPoint: classifyPoint,
    candidates: candidates,
    isDraw: isDraw,
    checkResult: checkResult
  };

  root.GomokuRules = GomokuRules;
  if (typeof globalThis !== 'undefined' && globalThis !== root) {
    globalThis.GomokuRules = GomokuRules;
  }
})(typeof window !== 'undefined' ? window :
   (typeof globalThis !== 'undefined' ? globalThis :
    (typeof self !== 'undefined' ? self : this)));
