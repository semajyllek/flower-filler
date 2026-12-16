import React, { useEffect, useRef, useState } from 'react';
import p5 from 'p5';
import { Droplet, OutlineData } from './types';
import { P5Renderer } from './P5Renderer';
import { calculateFillPercentage } from './physics/utils/calculations';
import { fetchRandomFlower } from './flowerSource';

const POUR_DELAY_MS = 250;     // hold this long before the stream starts
const POUR_INTERVAL_MS = 90;   // then one drop every this many ms

const WIN_PERCENTAGE = 90;

const FlowerGame: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const drops = useRef<Droplet[]>([]);
  const rendererRef = useRef<P5Renderer | null>(null);

  const [outlineData, setOutlineData] = useState<OutlineData | null>(null);
  const [selectedSpout, setSelectedSpout] = useState(0);
  const [fillPercentage, setFillPercentage] = useState<number>(0);
  const [hasWon, setHasWon] = useState(false);
  const [originalImageUrl, setOriginalImageUrl] = useState<string>('');
  const [maskUrl, setMaskUrl] = useState<string | undefined>(undefined);
  const [flowerName, setFlowerName] = useState<string | undefined>(undefined);
  const [isDarkMode, setIsDarkMode] = useState(false);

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
      setSelectedSpout(0);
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
        rendererRef.current = new P5Renderer(p, outlineData, drops.current, selectedSpout);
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
  }, [outlineData, selectedSpout, hasWon, originalImageUrl, maskUrl, isDarkMode]);

  const createDroplet = (spoutPoint: [number, number]): Droplet => ({
    x: spoutPoint[0],
    y: spoutPoint[1],
    lastX: spoutPoint[0],
    lastY: spoutPoint[1],
    vx: (Math.random() - 0.5) * 2,
    vy: 0,
    color: rendererRef.current!.createRandomColor(),
    size: getRandomDropletSize(),
    isSettled: false,
    settledTime: 0,
    collisionCount: 0
  });

  const dropDroplet = () => {
    if (!outlineData || !rendererRef.current || hasWon) return;
    const spout = outlineData.spoutPoints[selectedSpout];
    const droplet = createDroplet(spout);
    drops.current.push(droplet);
  };

  // Hold the drop button to keep pouring: one drop on press, then a steady stream.
  const dropRef = useRef(dropDroplet);
  dropRef.current = dropDroplet;
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPouring = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };
  const startPouring = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    stopPouring();
    dropRef.current();
    const tick = () => {
      dropRef.current();
      holdTimer.current = setTimeout(tick, POUR_INTERVAL_MS);
    };
    holdTimer.current = setTimeout(tick, POUR_DELAY_MS);
  };
  useEffect(() => {
    if (hasWon) stopPouring();
  }, [hasWon]);
  useEffect(() => stopPouring, []);

  const switchSpout = () => {
    if (outlineData && !hasWon) {
      setSelectedSpout(prev => (prev + 1) % outlineData.spoutPoints.length);
    }
  };

  const resetGame = () => {
    drops.current = [];
    setFillPercentage(0);
    setHasWon(false);
    loadFlower();
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative">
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
            style={{ fontFamily: "'Dancing Script', cursive", fontSize: 44, color: '#fff',
                     textShadow: '0 1px 4px rgba(0,0,0,0.65)' }}
          >
            {flowerName}
          </div>
        )}

        <div className={`absolute top-4 right-4 font-mono text-lg ${isDarkMode ? 'text-white' : 'text-black'}`}>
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
            </div>
          </div>
        </div>
      </div>

      <div className="flex gap-4">
        <button
          onPointerDown={startPouring}
          onPointerUp={stopPouring}
          onPointerCancel={stopPouring}
          onPointerLeave={stopPouring}
          onClick={e => { if (e.detail === 0) dropDroplet(); }}  // keyboard Enter/Space
          onContextMenu={e => e.preventDefault()}
          disabled={hasWon}
          style={{ touchAction: 'none' }}
          className={`px-4 py-2 font-mono border-2 border-black hover:bg-gray-100 select-none 
          ${hasWon ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          DROP DROPLET
        </button>
        <button
          onClick={switchSpout}
          disabled={hasWon}
          className={`px-4 py-2 font-mono border-2 border-black hover:bg-gray-100 
          ${hasWon ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          SWITCH SPOUT
        </button>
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
  );
};

export default FlowerGame;