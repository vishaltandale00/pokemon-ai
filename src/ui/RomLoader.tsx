import { useCallback, useRef } from 'react';

interface RomLoaderProps {
  onRomSelected: (file: File) => void;
  disabled?: boolean;
}

export function RomLoader({ onRomSelected, disabled }: RomLoaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        onRomSelected(file);
      }
    },
    [onRomSelected],
  );

  const handleClick = useCallback(() => {
    if (!disabled && inputRef.current) {
      inputRef.current.click();
    }
  }, [disabled]);

  return (
    <div className="flex flex-col items-center gap-4 p-8">
      <h2 className="text-lg font-bold text-white font-retro">Load Pokemon Emerald ROM</h2>
      <p className="text-sm text-gray-400 text-center max-w-md">
        Select your Pokemon Emerald (US) ROM file (.gba). The ROM is never uploaded —
        it stays in your browser.
      </p>
      <input
        ref={inputRef}
        type="file"
        accept=".gba,.bin"
        onChange={handleFileChange}
        style={{ display: 'none' }}
      />
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled}
        className={`px-6 py-3 bg-green-600 hover:bg-green-500 
                    text-white rounded-lg transition-colors font-retro text-sm
                    ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        {disabled ? 'Initializing Emulator...' : 'Choose ROM File'}
      </button>
    </div>
  );
}
