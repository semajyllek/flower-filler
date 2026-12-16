import React, { useEffect, useRef, useState } from 'react';
import p5 from 'p5';
import { Droplet, OutlineData } from './types';
import { P5Renderer } from './P5Renderer';
import { calculateFillPercentage } from './physics/utils/calculations';
import { isPointInsidePolygon } from './physics/utils/polygon';
import { fetchRandomFlower } from './flowerSource';

const POUR_DELAY_MS = 250;     // hold this long before the stream starts
const POUR_INTERVAL_MS = 90;   // then one drop every this many ms
const GUESS_BOOST = 2;         // naming the flower pours this many times faster

// Personal best times, kept in this browser: per species when the name is known, else per flower.
const BEST_KEY = 'sticky-flower-filler-best';
const readBests = (): Record<string, number> => {
  try { return JSON.parse(localStorage.getItem(BEST_KEY) || '{}'); } catch { return {}; }
};
const fmtTime = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');

const WIN_PERCENTAGE = 90;

const FlowerGame: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const drops = useRef<Droplet[]>([]);
  const rendererRef = useRef<P5Renderer | null>(null);

  const [outlineData, setOutlineData] = useState<OutlineData | null>(null);
  const [fillPercentage, setFillPercentage] = useState<number>(0);
  const [hasWon, setHasWon] = useState(false);
  const [originalImageUrl, setOriginalImageUrl] = useState<string>('');
  const [maskUrl, setMaskUrl] = useState<string | undefined>(undefined);
  const [flowerName, setFlowerName] = useState<string | undefined>(undefined);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [guess, setGuess] = useState('');
  const [flowerId, setFlowerId] = useState('');
  const startTime = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [best, setBest] = useState<number | undefined>(undefined);
  const [newBest, setNewBest] = useState(false);
  const [guessState, setGuessState] = useState<'none' | 'wrong' | 'right'>('none');

  const getRandomDropletSize = () => {
    const rand = Math.random();
    if (rand < 0.1) return Math.random() * 5 + 20;
    if (rand < 0.3) return Math.random() * 5 + 15;
    return Math.random() * 3 + 12;
  };

  const loadFlower = async () => {
    try {
      const flower = await fetchRandomFlower();
      setOriginalImageUrl(flower.imageUrl);
      setMaskUrl(flower.maskUrl);
      setFlowerName(flower.name);
      setFlowerId(flower.id);
      startTime.current = null;
      setElapsed(0);
      setNewBest(false);
      setBest(readBests()[flower.name || flower.id]);
      setGuess('');
      setGuessState('none');
      setOutlineData(flower.outline);
    } catch (error) {
      console.error('Error fetching flower:', error);
    }
  };

  useEffect(() => {
    loadFlower();
  }, []);

  useEffect(() => {
    if (!containerRef.current || !outlineData) return;

    const sketch = (p: p5) => {
      p.setup = () => {
        p.createCanvas(800, 600);
        rendererRef.current = new P5Renderer(p, outlineData, drops.current);
        rendererRef.current.setDarkMode(isDarkMode);
        if (originalImageUrl) {
          rendererRef.current.loadImage(originalImageUrl, maskUrl);
        }
      };

      p.draw = () => {
        if (rendererRef.current) {
          rendererRef.current.setWinState(hasWon);
          rendererRef.current.setDarkMode(isDarkMode);
          rendererRef.current.render();
          
          if (outlineData && drops.current.length > 0) {
            const percentage = calculateFillPercentage(drops.current, outlineData);
            setFillPercentage(percentage);
            
            if (percentage >= WIN_PERCENTAGE && !hasWon) {
              setHasWon(true);
            }
          }
        }
      };
    };

    const p5instance = new p5(sketch, containerRef.current);
    return () => p5instance.remove();
  }, [outlineData, hasWon, originalImageUrl, maskUrl, isDarkMode]);

  const createDroplet = ([x, y]: [number, number], outside: boolean): Droplet => ({
    x,
    y,
    lastX: x,
    lastY: y,
    outside,
    vx: (Math.random() - 0.5) * 2,
    vy: 0,
    color: rendererRef.current!.createRandomColor(),
    size: getRandomDropletSize(),
    isSettled: false,
    settledTime: 0,
    collisionCount: 0
  });

  // Pour wherever the pointer is: inside the outline the drops fill the flower,
  // outside they fall past it. Hold to keep pouring; naming the flower pours faster.
  const pointer = useRef<[number, number]>([0, 0]);
  const toCanvas = (e: React.PointerEvent) => {
    const canvas = containerRef.current?.querySelector('canvas');
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    pointer.current = [(e.clientX - r.left) * (800 / r.width), (e.clientY - r.top) * (600 / r.height)];
  };

  const dropDroplet = () => {
    if (!outlineData || !rendererRef.current || hasWon) return;
    if (startTime.current === null) startTime.current = performance.now();   // the clock starts with the first drop
    const [x, y] = pointer.current;
    const outside = !isPointInsidePolygon(x, y, outlineData.vertices);
    drops.current.push(createDroplet([x, y], outside));
  };

  const dropRef = useRef(dropDroplet);
  dropRef.current = dropDroplet;
  const boost = useRef(1);
  boost.current = guessState === 'right' ? GUESS_BOOST : 1;
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPouring = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };
  const startPouring = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* keep pouring without capture */ }
    toCanvas(e);
    stopPouring();
    dropRef.current();
    const tick = () => {
      dropRef.current();
      holdTimer.current = setTimeout(tick, POUR_INTERVAL_MS / boost.current);
    };
    holdTimer.current = setTimeout(tick, POUR_DELAY_MS);
  };
  useEffect(() => {
    if (hasWon) stopPouring();
  }, [hasWon]);

  // Timer: ticks while playing, stops on the win and records a personal best.
  useEffect(() => {
    if (hasWon) {
      if (startTime.current === null) return;
      const time = performance.now() - startTime.current;
      setElapsed(time);
      const key = flowerName || flowerId;
      const bests = readBests();
      if (bests[key] === undefined || time < bests[key]) {
        setNewBest(bests[key] !== undefined);   // only when beating an earlier time
        bests[key] = time;
        try { localStorage.setItem(BEST_KEY, JSON.stringify(bests)); } catch { /* private mode */ }
      }
      setBest(bests[key]);
      return;
    }
    const t = setInterval(() => {
      if (startTime.current !== null) setElapsed(performance.now() - startTime.current);
    }, 100);
    return () => clearInterval(t);
  }, [hasWon]);  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => stopPouring, []);

  const submitGuess = (e: React.FormEvent) => {
    e.preventDefault();
    if (!flowerName || !guess.trim()) return;
    setGuessState(normalize(guess) === normalize(flowerName) ? 'right' : 'wrong');
  };

  const resetGame = () => {
    drops.current = [];
    setFillPercentage(0);
    setHasWon(false);
    loadFlower();
  };

  return (
    <div className="flex flex-col gap-4 mx-auto" style={{ width: 'fit-content' }}>
      <div
        className="relative select-none"
        style={{ touchAction: 'none', cursor: hasWon ? 'default' : 'crosshair' }}
        onPointerDown={startPouring}
        onPointerMove={toCanvas}
        onPointerUp={stopPouring}
        onPointerCancel={stopPouring}
        onLostPointerCapture={stopPouring}
        onContextMenu={e => e.preventDefault()}
      >
        <div ref={containerRef} className="border border-gray-300" />
        
        {hasWon && (
          <div className="absolute inset-0 flex items-end justify-center pb-4 pointer-events-none">
            <span className="text-8xl font-bold transform rotate-[-5deg]" style={{ color: '#42ff33' }}>
              YOU WIN!
            </span>
          </div>
        )}
        
        {hasWon && flowerName && (
          <div
            className="absolute top-3 left-5 pointer-events-none flower-name"
            style={{ fontFamily: "'Cormorant Garamond', serif", fontStyle: 'italic', fontWeight: 500,
                     fontSize: 46, letterSpacing: '0.01em', color: '#fff',
                     textShadow: '0 1px 4px rgba(0,0,0,0.65)' }}
          >
            {flowerName.toLowerCase()}
          </div>
        )}

        <div className={`absolute top-4 right-4 pointer-events-none font-mono text-lg ${isDarkMode ? 'text-white' : 'text-black'}`}>
          <div className="flex items-center gap-2">
            <div className="flex flex-col">
              <div className={`border-2 ${isDarkMode ? 'border-white' : 'border-black'} p-1`}>
                <div className={`w-48 h-5 border-2 ${isDarkMode ? 'border-white' : 'border-black'}`}>
                  <div 
                    className={`h-full ${isDarkMode ? 'bg-white' : 'bg-black'} transition-all duration-300`}
                    style={{ width: `${fillPercentage}%` }}
                  />
                </div>
              </div>
              <div className="flex justify-between mt-1">
                <span>FILL PCT...</span>
                <span>{fillPercentage}%</span>
              </div>
              <div className="flex justify-between">
                <span>TIME</span>
                <span>{fmtTime(elapsed)}</span>
              </div>
              {best !== undefined && (
                <div className="flex justify-between">
                  <span>BEST</span>
                  <span>{fmtTime(best)}</span>
                </div>
              )}
              {hasWon && newBest && <div className="text-right" style={{ color: '#16a34a' }}>NEW BEST!</div>}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {flowerName && hasWon && <div style={{ height: 43 }} />}
        {flowerName && !hasWon && (
          guessState === 'right' ? (
            <div className="font-mono flex items-center" style={{ color: '#16a34a', height: 43 }}>
              RIGHT! POURING {GUESS_BOOST}× FASTER
            </div>
          ) : (
            <form onSubmit={submitGuess} className="flex gap-2 font-mono">
              <input
                value={guess}
                onChange={e => { setGuess(e.target.value); setGuessState('none'); }}
                placeholder="name this flower"
                autoComplete="off"
                spellCheck={false}
                className={`flex-1 min-w-0 px-3 py-2 border-2 ${guessState === 'wrong' ? 'border-red-500' : 'border-black'}`}
              />
              <button
                type="submit"
                className={`px-4 py-2 border-2 hover:bg-gray-100 ${guessState === 'wrong' ? 'border-red-500 text-red-600' : 'border-black'}`}
              >
                {guessState === 'wrong' ? 'NOPE' : 'GUESS'}
              </button>
            </form>
          )
        )}

        <div className="flex gap-4 justify-end">
          <button
            onClick={resetGame}
            className="px-4 py-2 font-mono border-2 border-black hover:bg-gray-100"
          >
            RESET
          </button>
          <button
            onClick={() => setIsDarkMode(prev => !prev)}
            className="px-4 py-2 font-mono border-2 bg-black text-white hover:bg-gray-900"
          >
            DARK MODE
          </button>
        </div>
      </div>
    </div>
  );
};

export default FlowerGame;