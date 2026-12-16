import p5 from 'p5';
import { Droplet, OutlineData } from './types';
import { handleDropletCollision, handleWallCollision, applyPhysics } from './physics';

// Where the photo itself sits on the canvas (v2 reveals are padded out to 800x600;
// only the photo is shown, not the padding). -> [x, y, w, h]
export const photoRect = (o: OutlineData): [number, number, number, number] => {
  const { imageTransform: t, originalWidth: w, originalHeight: h } = o;
  if (!t || !w || !h) return [0, 0, 800, 600];
  const x0 = Math.max(0, Math.round(t.tx)), y0 = Math.max(0, Math.round(t.ty));
  const x1 = Math.min(800, Math.round(t.tx + w * t.scale)), y1 = Math.min(600, Math.round(t.ty + h * t.scale));
  return [x0, y0, x1 - x0, y1 - y0];
};

export class P5Renderer {
  private backgroundImage: p5.Image | null = null;
  private imageLoadedAt = 0;
  private winTime = 0;
  private lastUpdateTime: number;
  private hasWon: boolean = false;
  private isDarkMode: boolean = false;

  constructor(
    private p: p5,
    private outlineData: OutlineData,
    private drops: Droplet[]
  ) {
    this.lastUpdateTime = p.millis();
  }

  loadImage(imageUrl: string) {
    this.p.loadImage(imageUrl, (img) => {
      this.backgroundImage = img;
      this.imageLoadedAt = this.p.millis();
    });
  }

  setWinState(hasWon: boolean) {
    if (hasWon && !this.hasWon) this.winTime = this.p.millis();
    this.hasWon = hasWon;
  }

  // 0 -> 1 over `ms` after the win (and after the photo has loaded)
  private revealProgress(ms = 1800) {
    if (!this.hasWon) return 0;
    const start = Math.max(this.winTime, this.imageLoadedAt);
    return Math.min(1, Math.max(0, (this.p.millis() - start) / ms));
  }

  setDarkMode(isDarkMode: boolean) {
    this.isDarkMode = isDarkMode;
  }

  createRandomColor(): p5.Color {
    return this.p.color(
      this.p.random(100, 255),
      this.p.random(100, 255),
      this.p.random(100, 255),
      200
    );
  }

  private drawOutline(reveal = 0) {
    if (reveal > 0) {
      // over the photo: a bright outline with a dark edge so it reads on any colour
      this.traceOutline(this.p.color(0, 0, 0, 140 * reveal), 6);
      this.traceOutline(this.p.color(66, 255, 51, 255 * reveal), 3);
      if (reveal >= 1) return;
    }
    const strokeColor = this.isDarkMode ? 255 : 0;
    this.traceOutline(this.p.color(strokeColor, 255 * (1 - reveal)), 2);
  }

  private traceOutline(c: p5.Color, weight: number) {
    this.p.stroke(c);
    this.p.strokeWeight(weight);
    this.p.strokeJoin(this.p.ROUND);
    this.p.noFill();
    this.p.beginShape();
    for (let vertex of this.outlineData.vertices) {
      this.p.vertex(vertex[0], vertex[1]);
    }
    this.p.endShape(this.p.CLOSE);
  }

  render() {
    // Clear background
    this.p.background(this.isDarkMode ? 0 : 240);

    // On a win, fade the whole photo in, untouched.
    const reveal = this.revealProgress();
    if (this.hasWon && this.backgroundImage) {
      const [x, y, w, h] = photoRect(this.outlineData);
      this.p.push();
      this.p.tint(255, 255 * reveal);
      this.p.image(this.backgroundImage, x, y, w, h, x, y, w, h);
      this.p.pop();
    }

    // Draw game elements
    this.drawOutline(reveal);

    // Update and draw droplets
    const currentTime = this.p.millis();
    const deltaTime = currentTime - this.lastUpdateTime;
    this.lastUpdateTime = currentTime;

    // forget drops that have fallen off the canvas
    for (let i = this.drops.length - 1; i >= 0; i--) {
      if (this.drops[i].outside && this.drops[i].y > 650) this.drops.splice(i, 1);
    }

    this.drops.forEach((droplet, index) => {
      applyPhysics(droplet, deltaTime);

      // drops poured outside the outline just fall past it
      if (!droplet.outside) {
        for (let i = index + 1; i < this.drops.length; i++) {
          if (!this.drops[i].outside) handleDropletCollision(droplet, this.drops[i]);
        }
        handleWallCollision(droplet, this.outlineData.vertices);
      }

      // droplets fade out as the photo fades in, so they don't cover the flower
      if (reveal >= 1) return;
      const c = this.p.color(droplet.color);
      c.setAlpha(this.p.alpha(droplet.color) * (1 - reveal));
      this.p.fill(c);
      this.p.noStroke();
      this.p.circle(droplet.x, droplet.y, droplet.size);
    });
  }
}