import modelBytes from 'virtual:engine-model-bytes';

export const GITHUB_URL: string = 'https://github.com/narrastory/ming-board-game-room';
export const GAME_ENGINES = {
  reversi: { name: 'Ming-Reversi h1', parameters: 838_998, bytes: modelBytes['models/ming-reversi-h1.onnx'] },
  gomoku: { name: 'Ming-Gomoku', parameters: 1_490_700, bytes: modelBytes['models/ming-gomoku-v1.onnx'] },
  xiangqi: { name: 'Ming-Xiangqi', parameters: 2_937_527, bytes: modelBytes['models/ming-xiangqi-v1.onnx'] },
  quoridor: { name: 'Ming-Quoridor', parameters: 631_010, bytes: modelBytes['models/ming-quoridor-v1.onnx'] },
} as const;
export const HOME_MODES = ['ai', 'analysis', 'pvp', 'learn'] as const;
export const XIANGQI_MODEL_SIZE_MB = (GAME_ENGINES.xiangqi.bytes / 1e6).toFixed(2);
export const QUORIDOR_MODEL_SIZE_MB = (GAME_ENGINES.quoridor.bytes / 1e6).toFixed(2);
