import React, { useMemo } from 'react';

// Celebration behind the game: green bars streaming diagonally up and to the right
// across the page, 1-5 mm thick. Rendered only while the round is won.
const BAR_COUNT = 120;

const WinStreaks: React.FC = () => {
  const bars = useMemo(
    () =>
      Array.from({ length: BAR_COUNT }, () => ({
        top: Math.random() * 100,                 // % across the (rotated) band
        thickness: 1 + Math.random() * 4,         // mm
        length: 80 + Math.random() * 320,         // px
        duration: 6 + Math.random() * 8,          // s per pass
        delay: -Math.random() * 14,               // s, negative so the stream is already flowing
        opacity: 0.45 + Math.random() * 0.55,
      })),
    []
  );

  return (
    <div className="win-streaks" aria-hidden="true">
      <div className="win-streaks-band">
        {bars.map((b, i) => (
          <div
            key={i}
            className="win-streak"
            style={{
              top: `${b.top}%`,
              height: `${b.thickness}mm`,
              width: b.length,
              opacity: b.opacity,
              animationDuration: `${b.duration}s`,
              animationDelay: `${b.delay}s`,
            }}
          />
        ))}
      </div>
    </div>
  );
};

export default WinStreaks;
