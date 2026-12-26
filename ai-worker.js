/* Gomoku AI Web Worker wrapper. */
importScripts('rules.js', 'ai-core.js');

self.onmessage = function (e) {
  var data = e.data || {};
  var type = data.type;
  var requestId = data.requestId;
  if (type !== 'think') return;
  try {
    var board = data.board;
    if (board && typeof board !== 'object') {
      throw new Error('Invalid board');
    }
    if (board && !(board instanceof Int8Array)) {
      board = new Int8Array(board);
    }
    var move = GomokuAI.chooseMove(board, data.sideToMove, data.opts);
    self.postMessage({ type: 'result', requestId: requestId, move: move });
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: requestId,
      message: err && err.message ? err.message : String(err)
    });
  }
};
