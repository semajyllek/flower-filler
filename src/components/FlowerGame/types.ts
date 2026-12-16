import p5 from 'p5';

export interface Droplet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  lastX: number;
  lastY: number;
  size: number;
  color: p5.Color;
  isSettled: boolean;
  settledTime: number;
  collisionCount: number;
  lastNormal?: { x: number; y: number; };
  outside?: boolean;   // poured outside the outline: falls off the canvas, never fills
}

export interface OutlineData {
  vertices: [number, number][];
  spoutPoints: [number, number][];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
  area: number;
  // v2 outlines (pipeline/flowerlib.py): vertices are in the same 800x600 space as the reveal image
  originalWidth?: number;
  originalHeight?: number;
  imageTransform?: { scale: number; tx: number; ty: number };
  version?: number;
}