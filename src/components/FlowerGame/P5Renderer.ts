import p5 from 'p5';
import { Droplet, OutlineData } from './types';
import { handleDropletCollision, handleWallCollision, applyPhysics } from './physics';

export class P5Renderer {
  private backgroundImage: p5.Image | null = null;
  private flowerCutout: p5.Image | null = null;   // v2: photo with alpha = flower mask
  private imageLoadedAt = 0;
  private winTime = 0;
  private lastUpdateTime: number;
  private hasWon: boolean = false;
  private isDarkMode: boolean = false;

  constructor(
    private p: p5,
    private outlineData: OutlineData,
    private drops: Droplet[],
    private selectedSpout: number
  ) {
    this.lastUpdateTime = p.millis();
  }

  loadImage(imageUrl: string, maskUrl?: string) {
    this.p.loadImage(imageUrl, (img) => {
      this.backgroundImage = img;
      this.imageLoadedAt = this.p.millis();
      if (maskUrl) {
        this.p.loadImage(maskUrl, (mask) => {
          this.flowerCutout = this.makeCutout(img, mask);
        });
      }
    });
  }

  // The mask PNG is greyscale with no alpha, so copy its brightness into the photo's alpha.
  private makeCutout(img: p5.Image, mask: p5.Image): p5.Image {
    const w = 800, h = 600;
    const out = this.p.createImage(w, h);
    out.copy(img, 0, 0, img.width, img.height, 0, 0, w, h);
    const m = this.p.createImage(w, h);
    m.copy(mask, 0, 0, mask.width, mask.height, 0, 0, w, h);
    out.loadPixels();
    m.loadPixels();
    for (let i = 0; i < out.pixels.length; i += 4) {
      out.pixels[i + 3] = m.pixels[i];
    }
    out.updatePixels();
    return out;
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
    // the outline fades back once the photo is in
    const strokeColor = this.isDarkMode ? 255 : 0;
    this.p.stroke(strokeColor, 255 * (1 - 0.7 * reveal));
    this.p.strokeWeight(2);
    this.p.noFill();
    
    this.p.beginShape();
    for (let vertex of this.outlineData.vertices) {
      this.p.vertex(vertex[0], vertex[1]);
    }
    this.p.endShape(this.p.CLOSE);
  }

  private drawSpout() {
    const strokeColor = this.isDarkMode ? 255 : 0;
    
    this.outlineData.spoutPoints.forEach((spout, index) => {
      this.p.strokeWeight(2);
      
      if (index === this.selectedSpout) {
        this.p.stroke(strokeColor);
        this.p.noFill();
        this.p.circle(spout[0], spout[1], 12);
        
        this.p.stroke('#42ff33');
        this.p.circle(spout[0], spout[1], 6);
      } else {
        this.p.stroke(strokeColor);
        this.p.noFill();
        this.p.circle(spout[0], spout[1], 8);
      }
    });
  }

  render() {
    // Clear background
    this.p.background(this.isDarkMode ? 0 : 240);

    // On a win, fade the photo in. With a v2 mask the surroundings stay a little softer
    // than the flower, so the match with the outline is clear without hiding the photo.
    const reveal = this.revealProgress();
    if (this.hasWon && this.backgroundImage) {
      this.p.push();
      if (this.flowerCutout) {
        this.p.tint(255, 255 * reveal * 0.8);
        this.p.image(this.backgroundImage, 0, 0, 800, 600);
        this.p.tint(255, 255 * reveal);
        this.p.image(this.flowerCutout, 0, 0, 800, 600);
      } else {
        this.p.tint(255, 255 * reveal);
        this.p.image(this.backgroundImage, 0, 0, 800, 600);
      }
      this.p.pop();
    }

    // Draw game elements
    this.drawOutline(reveal);
    if (!this.hasWon) this.drawSpout();

    // Update and draw droplets
    const currentTime = this.p.millis();
    const deltaTime = currentTime - this.lastUpdateTime;
    this.lastUpdateTime = currentTime;

    this.drops.forEach((droplet, index) => {
      applyPhysics(droplet, deltaTime);

      for (let i = index + 1; i < this.drops.length; i++) {
        handleDropletCollision(droplet, this.drops[i]);
      }
      handleWallCollision(droplet, this.outlineData.vertices);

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