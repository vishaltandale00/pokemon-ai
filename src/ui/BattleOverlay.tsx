import { useEffect, useState } from 'react';

interface BattleOverlayProps {
  message: string | null;
  trainerName?: string;
  duration?: number; // ms, default 3000
}

/**
 * In-battle trainer reaction overlay (Point 7).
 * Shows a speech bubble above the game canvas that fades after a few seconds.
 * This is display-only — no game memory writes needed.
 */
export function BattleOverlay({ message, trainerName, duration = 3000 }: BattleOverlayProps) {
  const [visible, setVisible] = useState(false);
  const [displayMsg, setDisplayMsg] = useState<string | null>(null);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (message) {
      setDisplayMsg(message);
      setVisible(true);
      setFading(false);

      const fadeTimer = setTimeout(() => setFading(true), duration - 500);
      const hideTimer = setTimeout(() => {
        setVisible(false);
        setFading(false);
      }, duration);

      return () => {
        clearTimeout(fadeTimer);
        clearTimeout(hideTimer);
      };
    }
  }, [message, duration]);

  if (!visible || !displayMsg) return null;

  return (
    <div
      className={`absolute top-2 left-1/2 -translate-x-1/2 z-40 
                  max-w-[90%] px-4 py-2 rounded-lg 
                  bg-gray-900/90 border border-gray-600
                  transition-opacity duration-500
                  ${fading ? 'opacity-0' : 'opacity-100'}`}
    >
      {trainerName && (
        <span className="text-yellow-400 font-bold text-xs" style={{ fontFamily: '"Press Start 2P", monospace' }}>
          {trainerName}:{' '}
        </span>
      )}
      <span className="text-white text-xs" style={{ fontFamily: '"Press Start 2P", monospace' }}>
        {displayMsg}
      </span>
    </div>
  );
}
