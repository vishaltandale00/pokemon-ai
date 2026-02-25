interface RomStartPromptProps {
  romName: string;
  onContinue: () => void;
  onNewGame: () => void;
  onCancel: () => void;
}

export function RomStartPrompt({
  romName,
  onContinue,
  onNewGame,
  onCancel,
}: RomStartPromptProps) {
  return (
    <div className="w-full max-w-lg rounded-lg border border-gray-700 bg-gray-900/95 p-6 text-center">
      <h2
        className="text-sm text-white"
        style={{ fontFamily: '"Press Start 2P", monospace' }}
      >
        Start Mode
      </h2>
      <p className="mt-3 text-xs text-gray-300 break-words">{romName}</p>
      <p className="mt-2 text-xs text-gray-400">
        Continue your existing save or start a fresh game for this ROM.
      </p>

      <div className="mt-5 flex flex-col gap-2">
        <button
          type="button"
          onClick={onContinue}
          className="rounded-lg bg-green-600 px-4 py-2 text-xs text-white transition-colors hover:bg-green-500"
          style={{ fontFamily: '"Press Start 2P", monospace' }}
        >
          Continue Save
        </button>
        <button
          type="button"
          onClick={onNewGame}
          className="rounded-lg bg-amber-600 px-4 py-2 text-xs text-white transition-colors hover:bg-amber-500"
          style={{ fontFamily: '"Press Start 2P", monospace' }}
        >
          New Game (Reset Save)
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg bg-gray-700 px-4 py-2 text-xs text-white transition-colors hover:bg-gray-600"
          style={{ fontFamily: '"Press Start 2P", monospace' }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
