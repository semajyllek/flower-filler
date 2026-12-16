import { OutlineData } from './types';

// REACT_APP_FLOWER_BASE lets you test a local copy of the data before uploading it.
const BASE = process.env.REACT_APP_FLOWER_BASE
  || 'https://flower-filler-bucket.s3.us-west-2.amazonaws.com/flower_dataset';
const V1_COUNT = 500;

export interface FlowerAssets {
  outline: OutlineData;
  imageUrl: string;       // v2: 800x600 reveal pre-aligned with the outline
  maskUrl?: string;       // v2 only: 800x600 flower mask in the same pixel space
}

// v2 (pipeline/flower_outlines.ipynb) publishes a manifest; until it exists, use the v1 files.
let v2CountPromise: Promise<number | null> | null = null;
const getV2Count = () => {
  if (!v2CountPromise) {
    v2CountPromise = fetch(`${BASE}/v2/manifest.json`)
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
      outline: await fetchJson(`${BASE}/v2/outlines/flower_${k}.json`),
      imageUrl: `${BASE}/v2/reveals/flower_${k}.jpg`,
      maskUrl: `${BASE}/v2/masks/flower_${k}.png`,
    };
  }
  const k = pad(Math.floor(Math.random() * V1_COUNT));
  return {
    outline: await fetchJson(`${BASE}/processed_outlines/flower_${k}.json`),
    imageUrl: `${BASE}/originals/flower_original_${k}.png`,
  };
};
