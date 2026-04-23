import { useState, useCallback } from 'react';
import { storeApiKey } from './api-key-storage';

interface ApiKeyInputProps {
  onKeySubmit: (apiKey: string) => void;
}

export function ApiKeyInput({ onKeySubmit }: ApiKeyInputProps) {
  const [key, setKey] = useState('');
  const [persist, setPersist] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = useCallback(() => {
    const trimmed = key.trim();
    if (!trimmed.startsWith('sk-ant-')) {
      setError('Key should start with sk-ant-');
      return;
    }
    storeApiKey(trimmed, persist);
    onKeySubmit(trimmed);
  }, [key, persist, onKeySubmit]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') handleSubmit();
    },
    [handleSubmit],
  );

  return (
    <form
      className="flex flex-col items-center gap-4 p-6 max-w-md"
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmit();
      }}
    >
      <h2
        className="text-sm text-white"
        style={{ fontFamily: '"Press Start 2P", monospace' }}
      >
        Anthropic API Key
      </h2>
      <p className="text-xs text-gray-400 text-center leading-relaxed">
        Enter your Anthropic API key to power AI dialogue.
        The key is stored locally in your browser and sent directly to
        Anthropic&apos;s API — it never touches any other server.
      </p>

      <input
        type="password"
        value={key}
        onChange={(e) => { setKey(e.target.value); setError(''); }}
        onKeyDown={handleKeyDown}
        placeholder="sk-ant-..."
        autoComplete="off"
        spellCheck={false}
        className="w-full px-3 py-2 bg-gray-800 border border-gray-600 rounded
                   text-white text-sm font-mono placeholder-gray-500
                   focus:border-green-500 focus:outline-none"
      />

      {error && (
        <p className="text-xs text-red-400">{error}</p>
      )}

      <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
        <input
          type="checkbox"
          checked={persist}
          onChange={(e) => setPersist(e.target.checked)}
          className="accent-green-500"
        />
        Remember across sessions (localStorage)
      </label>

      <p className="text-[10px] text-gray-600 text-center leading-relaxed">
        {persist
          ? 'Key will be saved in localStorage until you clear it.'
          : 'Key will be cleared when you close this tab.'}
      </p>

      <button
        type="submit"
        onClick={handleSubmit}
        disabled={!key.trim()}
        className={`px-6 py-2 bg-green-600 hover:bg-green-500 text-white rounded-lg
                    transition-colors text-xs
                    ${!key.trim() ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        style={{ fontFamily: '"Press Start 2P", monospace' }}
      >
        Connect
      </button>
    </form>
  );
}
