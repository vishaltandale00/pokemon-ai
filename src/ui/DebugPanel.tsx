import type { PokemonSummary } from '../memory/pokemon-data';
import type { CalibrationDiagnostics } from '../memory/reader';

interface GameState {
  playerName: string;
  badges: number;
  mapGroup: number;
  mapNumber: number;
  party: PokemonSummary[];
  isInBattle: boolean;
  dialogueActive: boolean;
}

interface DebugPanelProps {
  gameState: GameState | null;
  llmStatus: 'idle' | 'generating' | 'error';
  lastPrompt?: string;
  lastResponse?: string;
  calibrationAttempts: number;
  calibrationDiagnostics: CalibrationDiagnostics | null;
  calibrationFailureReason: string | null;
  visible: boolean;
  onToggle: () => void;
}

export function DebugPanel({
  gameState,
  llmStatus,
  lastPrompt,
  lastResponse,
  calibrationAttempts,
  calibrationDiagnostics,
  calibrationFailureReason,
  visible,
  onToggle,
}: DebugPanelProps) {
  return (
    <div className="fixed right-0 top-0 h-full z-50">
      <button
        onClick={onToggle}
        className="absolute left-0 top-4 -translate-x-full bg-gray-800 text-white 
                   px-2 py-1 rounded-l text-xs font-retro"
      >
        {visible ? '>' : '<'} Debug
      </button>
      
      {visible && (
        <div className="w-80 h-full bg-gray-900 text-green-400 p-4 overflow-y-auto 
                        font-mono text-xs border-l border-gray-700">
          <h3 className="text-white font-bold mb-3 font-retro text-sm">Debug Panel</h3>
          
          {!gameState ? (
            <p className="text-gray-500">No game loaded</p>
          ) : (
            <>
              {/* Player Info */}
              <section className="mb-4">
                <h4 className="text-yellow-400 font-bold">Player</h4>
                <p>Name: {gameState.playerName}</p>
                <p>Badges: {gameState.badges}</p>
                <p>Map: {gameState.mapGroup}/{gameState.mapNumber}</p>
                <p>Battle: {gameState.isInBattle ? 'YES' : 'no'}</p>
                <p>Dialogue: {gameState.dialogueActive ? 'OPEN' : 'closed'}</p>
              </section>
              
              {/* Party */}
              <section className="mb-4">
                <h4 className="text-yellow-400 font-bold">Party</h4>
                {gameState.party.length === 0 ? (
                  <p className="text-gray-500">Empty</p>
                ) : (
                  gameState.party.map((p, i) => (
                    <div key={i} className="mb-2 pl-2 border-l border-gray-700">
                      <p className="text-white">
                        {p.nickname || p.speciesName} (Lv.{p.level})
                      </p>
                      <p>
                        HP: {p.hp}/{p.maxHp} | {p.speciesName}
                      </p>
                      <p className="text-gray-500">
                        {p.moves.map((m) => m.name).join(', ')}
                      </p>
                    </div>
                  ))
                )}
              </section>
              
              {/* LLM Status */}
              <section className="mb-4">
                <h4 className="text-yellow-400 font-bold">LLM</h4>
                <p>
                  Status:{' '}
                  <span
                    className={
                      {
                        idle: 'text-gray-400',
                        generating: 'text-blue-400',
                        error: 'text-red-400',
                      }[llmStatus]
                    }
                  >
                    {llmStatus}
                  </span>
                </p>
              </section>

              <section className="mb-4">
                <h4 className="text-yellow-400 font-bold">Calibration</h4>
                <p>Attempts: {calibrationAttempts || 0}</p>
                <p>Score: {calibrationDiagnostics?.selectedScore ?? 0}</p>
                <p>
                  Offsets:{' '}
                  {calibrationDiagnostics
                    ? `${calibrationDiagnostics.romOffset}/${calibrationDiagnostics.ewramOffset}/${calibrationDiagnostics.iwramOffset}`
                    : 'n/a'}
                </p>
                <p className="text-gray-500">
                  {calibrationFailureReason ??
                    calibrationDiagnostics?.failureReason ??
                    calibrationDiagnostics?.topCandidates[0]?.temporalReason ??
                    'none'}
                </p>
              </section>
              
              {/* Last Exchange */}
              {lastPrompt && (
                <section className="mb-4">
                  <h4 className="text-yellow-400 font-bold">Last Prompt</h4>
                  <pre className="text-xs whitespace-pre-wrap text-gray-400 max-h-32 overflow-y-auto">
                    {lastPrompt.slice(0, 500)}
                  </pre>
                </section>
              )}
              {lastResponse && (
                <section className="mb-4">
                  <h4 className="text-yellow-400 font-bold">Last Response</h4>
                  <pre className="text-xs whitespace-pre-wrap text-green-300 max-h-32 overflow-y-auto">
                    {lastResponse}
                  </pre>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export type { GameState };
