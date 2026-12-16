import React, { useMemo } from 'react';

// Celebration behind the game: bars in the colours of the drops you poured, streaming
// diagonally up and to the right across the page, 1-5 mm thick. Rendered only while won.
const BAR_COUNT = 120;

// same range as the droplets (P5Renderer.createRandomColor), for when no colours are given
const randomDropColour = () => {
  const c = () => Math.round(100 + Math.random() * 155);
  return `rgb(${c()}, ${c()}, ${c()})`;
};

const WinStreaks: React.FC<{ colors?: string[] }> = ({ colors = [] }) => {
  const bars = useMemo(
    () =>
      Array.from({ length: BAR_COUNT }, () => ({
        top: Math.random() * 100,                 // % across the (rotated) band
        thickness: 1 + Math.random() * 4,         // mm
        length: 80 + Math.random() * 320,         // px
        duration: 6 + Math.random() * 8,          // s per pass
        delay: -Math.random() * 14,               // s, negative so the stream is already flowing
        opacity: 0.6 + Math.random() * 0.4,
        color: colors.length ? colors[Math.floor(Math.random() * colors.length)] : randomDropColour(),
      })),
    []  // eslint-disable-line react-hooks/exhaustive-deps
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
              background: b.color,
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
