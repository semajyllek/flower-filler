import { OutlineData } from './types';

// v2 flowers ship with the site: unzip the notebook's flowers_v2.zip into public/flowers/.
// REACT_APP_FLOWER_V2_BASE can point somewhere else for testing.
const V2_BASE = process.env.REACT_APP_FLOWER_V2_BASE || `${process.env.PUBLIC_URL}/flowers/v2`;
// v1: the original 500 on S3, used until v2 is present
const V1_BASE = 'https://flower-filler-bucket.s3.us-west-2.amazonaws.com/flower_dataset';
const V1_COUNT = 500;

export interface FlowerAssets {
  outline: OutlineData;
  imageUrl: string;       // v2: 800x600 reveal pre-aligned with the outline
  maskUrl?: string;       // v2 only: 800x600 flower mask in the same pixel space
}

// v2 (pipeline/flower_outlines.ipynb) has a manifest; until it exists, use the v1 files.
// (The dev server answers missing paths with index.html, so a JSON parse failure also means "no v2".)
let v2CountPromise: Promise<number | null> | null = null;
const getV2Count = () => {
  if (!v2CountPromise) {
    v2CountPromise = fetch(`${V2_BASE}/manifest.json`)
      .then(r => (r.ok ? r.json() : null))
      .then(m => (m && m.count > 0 ? (m.count as number) : null))
      .catch(() => null);
  }
  return v2CountPromise;
};

const pad = (n: number) => String(n).padStart(8, '0');

const fetchJson = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
  // some v1 files end with a stray '%'
  return JSON.parse((await res.text()).trim().replace(/%$/, ''));
};

export const fetchRandomFlower = async (): Promise<FlowerAssets> => {
  const v2Count = await getV2Count();
  if (v2Count) {
    const k = pad(Math.floor(Math.random() * v2Count));
    return {
      outline: await fetchJson(`${V2_BASE}/outlines/flower_${k}.json`),
      imageUrl: `${V2_BASE}/reveals/flower_${k}.jpg`,
      maskUrl: `${V2_BASE}/masks/flower_${k}.png`,
    };
  }
  const k = pad(Math.floor(Math.random() * V1_COUNT));
  return {
    outline: await fetchJson(`${V1_BASE}/processed_outlines/flower_${k}.json`),
    imageUrl: `${V1_BASE}/originals/flower_original_${k}.png`,
  };
};
