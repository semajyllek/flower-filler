"""Builds flower_outlines.ipynb, embedding flowerlib.py via %%writefile.
Run: python pipeline/build_notebook.py"""
import json
from pathlib import Path

HERE = Path(__file__).parent
lib = (HERE / 'flowerlib.py').read_text()

cells = []
md = lambda s: cells.append(dict(cell_type='markdown', metadata={}, source=s.strip()))
code = lambda s: cells.append(dict(cell_type='code', metadata={}, execution_count=None, outputs=[], source=s.strip()))

md("""
# Sticky Flower Filler: single-flower outlines v2

**Part 1: build outlines.** For each Oxford-102 photo (the source of the current 500), generate candidate masks with
**SAM 3** (text prompt "flower"; or Grounding DINO + SAM 2.1 as an ungated fallback). Add Oxford's own segmentation when it
is one clean blob. Then score every candidate against **BiRefNet** run on a padded crop, plus the Oxford foreground,
shape and fillability gates. Keep the best candidate or reject the image. Next comes a quick human review grid.
Export writes a **pre-aligned 800x600 reveal image** plus an outline in the same pixel space, so the game's
`image(img,0,0,800,600)` lines up exactly.

**Part 2 (optional): fine-tune box to outline.** The roughly 3.8k clean single-blob Oxford masks are a weak gold set.
Fine-tune SAM 2.1's mask decoder on (photo, jittered box) to mask, measure IoU against zero-shot, then run it on your
iNaturalist/PlantNet boxes.

Colab secret needed (key icon on the left): `HF_TOKEN`. Accept the terms at huggingface.co/facebook/sam3 first.
Work files and the final export live on your Google Drive (`MyDrive/flower_work`). The export is a zip you unzip into
the repo at `public/flowers/`, giving `public/flowers/v2/...`. Commit and push; the game on GitHub Pages serves it.
""")

code("""
!pip -q install -U "transformers>=5" accelerate shapely opencv-python-headless timm kornia einops scipy
import os, torch
from google.colab import userdata
assert torch.cuda.is_available(), 'Runtime > Change runtime type > GPU'
print(torch.cuda.get_device_name(0))
os.environ['HF_TOKEN'] = userdata.get('HF_TOKEN')

DATA = '/content/data'           # Oxford-102 photos + segmentations (~550 MB)
from google.colab import drive
drive.mount('/content/drive')
WORK = '/content/drive/MyDrive/flower_work'   # results, masks, fine-tuned model: survive disconnects
os.makedirs(WORK, exist_ok=True)
DETECTOR = 'sam3'                # or 'gdino' if SAM 3 access isn't granted / misbehaves
MAX_PER_SPECIES = 60             # keep variety: cap accepted flowers per Oxford class
LIMIT = 2000                     # images to process (random order); you need hundreds of good ones, not all 8,189
""")

code("%%writefile flowerlib.py\n" + lib)

code("""
# Oxford-102: photos, official foreground segmentations, class labels
import os
os.makedirs(DATA, exist_ok=True)
base = 'https://thor.robots.ox.ac.uk/flowers/102'
for f in ['102flowers.tgz', '102segmentations.tgz', 'imagelabels.mat']:
    if not os.path.exists(f'{DATA}/{f}'):
        !wget -q -P {DATA} {base}/{f}
!cd {DATA} && [ -d jpg ] || tar xzf 102flowers.tgz
!cd {DATA} && [ -d segmim ] || tar xzf 102segmentations.tgz
import scipy.io, glob
labels = scipy.io.loadmat(f'{DATA}/imagelabels.mat')['labels'][0]   # 1-indexed image id -> class
IDS = [f'{i:05d}' for i in range(1, len(labels) + 1)]
photo = lambda i: f'{DATA}/jpg/image_{i}.jpg'
seg = lambda i: f'{DATA}/segmim/segmim_{i}.jpg'
print(len(IDS), 'images')
""")

code("""
# Load models + smoke test. Check this grid before running the batch.
# If SAM 3 returns no detections on obvious flowers, see huggingface.co/facebook/sam3 discussion #263
# (text-encoder key mismatch after a checkpoint update) or switch DETECTOR='gdino'.
import importlib, numpy as np, flowerlib as fl; importlib.reload(fl)
from PIL import Image
from IPython.display import display
models = fl.Models(detector=DETECTOR)

def run_one(i):
    img = Image.open(photo(i)).convert('RGB')
    fg = fl.oxford_fg(seg(i)) if os.path.exists(seg(i)) else None
    gold = fl.oxford_gold(fg) if fg is not None else None
    return img, fl.process_image(models, img, ref_fg=fg, fallback=gold)

tiles = []
for i in ['00001', '00273', '01486', '03339', '04168', '05774', '06937', '07164']:
    img, (m, q, allq) = run_one(i)
    print(i, f"{len(allq)} cands", 'ACCEPT' if m is not None else f"reject {q.get('fails')}", round(q.get('score', 0), 3))
    tiles.append(fl.overlay_tile(img, m if m is not None else np.zeros(img.size[::-1], bool), f"{i} {q.get('score',0):.2f}"))
display(fl.grid(tiles, 4))
""")

code("""
# Batch over LIMIT random images (resumable: rerun after a disconnect; errored images are retried).
import json, time, random
os.makedirs(f'{WORK}/masks', exist_ok=True)
res_path = f'{WORK}/results.jsonl'
done = set()
if os.path.exists(res_path):
    for l in open(res_path):
        try: r = json.loads(l)
        except ValueError: continue    # line cut off by a disconnect: that image is redone
        if not any(str(f).startswith('error') for f in r.get('fails', [])): done.add(r['id'])
order = IDS[:]; random.Random(0).shuffle(order)
todo = [i for i in order[:LIMIT] if i not in done]
print(len(todo), 'to do')
t0 = time.time()
with open(res_path, 'a') as out:
    for n, i in enumerate(todo):
        try:
            img, (m, q, allq) = run_one(i)
        except Exception as e:
            q, m = dict(score=0.0, fails=[f'error: {e}']), None
        if m is not None:
            Image.fromarray(m.astype(np.uint8) * 255).save(f'{WORK}/masks/{i}.png')
        out.write(json.dumps(dict(id=i, cls=int(labels[int(i) - 1]), accepted=m is not None, **q)) + '\\n')
        out.flush()                    # each result reaches Drive right away
        if n % 100 == 0:
            print(n, f'{(time.time()-t0)/max(n,1):.2f}s/img')
""")

code("""
# Review: accepted flowers, best first. Note any bad ids in REJECT below.
import pandas as pd
def _rows(path):
    for l in open(path):
        try: yield json.loads(l)
        except ValueError: pass        # skip a line cut off by a disconnect
import json
df = pd.DataFrame(list(_rows(res_path))).astype({'id': str})
df = df.drop_duplicates('id', keep='last')     # retried errors append a newer row
print(df.accepted.mean().round(3), 'accepted;  reject reasons:',
      df[~df.accepted].fails.explode().value_counts().head(8).to_dict())
acc = (df[df.accepted].sort_values('score', ascending=False)
       .groupby('cls').head(MAX_PER_SPECIES).reset_index(drop=True))
print(len(acc), 'after per-species cap')

def show_page(page, per=48):
    rows = acc.iloc[page * per:(page + 1) * per]
    display(fl.grid([fl.overlay_tile(Image.open(photo(r.id)),
                                     np.asarray(Image.open(f'{WORK}/masks/{r.id}.png')) > 127,
                                     f'{r.id} {r.score:.2f}') for r in rows.itertuples()], 6))
show_page(0)   # then show_page(1), ... ; the bottom pages are where the junk lives
""")

code("""
REJECT = set('''
'''.split())      # paste ids of bad outlines here, whitespace-separated
final = acc[~acc.id.isin(REJECT)].reset_index(drop=True)
print(len(final), 'flowers to export')
""")

code("""
# Export: renumber 0..N-1; write outline JSON + 800x600 reveal + canvas mask to Drive, then zip.
# Unzip flowers_v2.zip into the repo's public/flowers/ (giving public/flowers/v2/manifest.json etc.),
# commit and push; GitHub Pages then serves them and the game switches to them.
import shutil
EXPORT = f'{WORK}/export'
OUT = f'{EXPORT}/v2'
shutil.rmtree(OUT, ignore_errors=True)
for d in ('outlines', 'reveals', 'masks'):
    os.makedirs(f'{OUT}/{d}')

manifest = []
for n, r in enumerate(final.itertuples()):
    img = Image.open(photo(r.id)).convert('RGB')
    m = np.asarray(Image.open(f'{WORK}/masks/{r.id}.png')) > 127
    rec = fl.export_record(img, m)
    if rec is None:
        continue
    data, reveal, cmask = rec
    k = f'{len(manifest):08d}'
    with open(f'{OUT}/outlines/flower_{k}.json', 'w') as f:
        json.dump(data, f)
    reveal.save(f'{OUT}/reveals/flower_{k}.jpg', 'JPEG', quality=85)
    cmask.convert('L').save(f'{OUT}/masks/flower_{k}.png', optimize=True)
    manifest.append(dict(index=k, source=f'oxford102/{r.id}', cls=int(r.cls), score=round(r.score, 4)))
    if n % 200 == 0: print(n)
with open(f'{OUT}/manifest.json', 'w') as f:
    json.dump(dict(count=len(manifest), canvas=[800, 600], items=manifest), f)

zip_path = shutil.make_archive(f'{WORK}/flowers_v2', 'zip', EXPORT, 'v2')
mb = sum(os.path.getsize(os.path.join(d, x)) for d, _, fs in os.walk(OUT) for x in fs) / 1e6
print(f'{len(manifest)} flowers, {mb:.0f} MB -> {zip_path}')
if mb > 300:
    print('That is a lot for a git repo: lower MAX_PER_SPECIES or add more REJECTs and re-export.')
""")

md("""
## Part 2 (optional): fine-tune a box-to-outline model

Gold = Oxford segmentations that are a single dominant blob, uncut by the frame (about 3.8k). Boxes are jittered by ±15%
during training to look like iNat/PlantNet annotations.

**Caveat: this is an experiment, not a sure win.** These "gold" masks come from a 2008 automatic method, with holes,
merged clusters and the odd leaf. Zero-shot SAM 2.1 from a box is likely already cleaner. Fine-tuning will raise IoU
*against these labels* partly by learning their mistakes, so the IoU numbers measure fit to Oxford, not quality.
**Judge by the side-by-side grid** (zero-shot left, fine-tuned right) on held-out images. Fine-tuning is worth it
mainly if the zero-shot model keeps grabbing leaves/stems or neighbouring blooms from loose boxes.
""")

code("""
os.makedirs(f'{WORK}/gold', exist_ok=True)
gold_items = []
for i in IDS:
    p = f'{WORK}/gold/{i}.png'
    if not os.path.exists(p):
        g = fl.oxford_gold(fl.oxford_fg(seg(i)))
        if g is None: continue
        Image.fromarray(g.astype(np.uint8) * 255).save(p)
    gold_items.append((photo(i), p))
rng = np.random.default_rng(0); rng.shuffle(gold_items)
val, train = gold_items[:300], gold_items[300:]
print(len(train), 'train', len(val), 'val')

from transformers import Sam2Model, Sam2Processor
SAM2 = 'facebook/sam2.1-hiera-large'
proc = Sam2Processor.from_pretrained(SAM2)
sam2 = Sam2Model.from_pretrained(SAM2).to('cuda')
for j in (0.0, 0.15):
    print(f'zero-shot IoU (box jitter {j}):', round(fl.eval_box_model(sam2, proc, val, jitter=j), 4))
""")

code("""
import copy
def box_pred(model, ip, mp, jitter=0.15, seed=0):
    img = Image.open(ip).convert('RGB'); gt = np.asarray(Image.open(mp)) > 127
    box = fl.jitter_box(fl.bbox(gt), img.width, img.height, np.random.default_rng(seed), jitter)
    with torch.no_grad():
        inp = proc(images=img, input_boxes=[[box]], return_tensors='pt').to('cuda')
        m = proc.post_process_masks(model(**inp, multimask_output=False).pred_masks.cpu(), inp['original_sizes'])[0][0, 0].numpy()
    return img, m.astype(bool)
zero_shot = copy.deepcopy(sam2).eval()
before = [box_pred(zero_shot, *it) for it in val[:24]]

sam2 = fl.finetune_sam2(sam2, proc, train, epochs=2, lr=1e-5, jitter=0.15)
for j in (0.0, 0.15):
    print(f'fine-tuned IoU (box jitter {j}):', round(fl.eval_box_model(sam2, proc, val, jitter=j), 4))
after = [box_pred(sam2, *it) for it in val[:24]]
tiles = []
for (img, a), (_, b) in zip(before, after):
    tiles += [fl.overlay_tile(img, a, 'zero-shot'), fl.overlay_tile(img, b, 'fine-tuned', color=(255, 0, 255))]
display(fl.grid(tiles, 4))
del zero_shot
sam2.save_pretrained(f'{WORK}/sam2_flower'); proc.save_pretrained(f'{WORK}/sam2_flower')
""")

md("""
### Use it on iNaturalist / PlantNet boxes
Optional. Put `boxes.csv` in your Drive `flower_work` folder, with columns `id,image,x0,y0,x1,y1` (pixel xyxy; `image` = local path or URL). Each box goes to the
fine-tuned SAM 2.1 mask, then through the same BiRefNet-agreement and shape gates. Append the results to the review/export flow above.
""")

code("""
import requests, io
BOXES = f'{WORK}/boxes.csv'
if not os.path.exists(BOXES):
    print(f'No {BOXES}: skipping box prompts (optional).')
else:
    import requests, io
    models.sam2_id, models._s2 = f'{WORK}/sam2_flower', None      # swap in the fine-tuned box model
    bx = pd.read_csv(BOXES)
    os.makedirs(f'{WORK}/box_masks', exist_ok=True)
    box_rows = []
    for r in bx.itertuples():
        img = Image.open(io.BytesIO(requests.get(r.image, timeout=30).content) if str(r.image).startswith('http')
                         else r.image).convert('RGB')
        (m,), (s,) = models.box_masks(img, [[r.x0, r.y0, r.x1, r.y1]])
        m = fl.clean_mask(m)
        if not m.any(): continue
        q = fl.score_candidate(m, s, fg_mask=models.fg_crop(img, fl.bbox(m)))
        if not q['fails']:
            Image.fromarray(m.astype(np.uint8) * 255).save(f'{WORK}/box_masks/{r.id}.png')
        box_rows.append(dict(id=r.id, accepted=not q['fails'], **q))
    print(pd.DataFrame(box_rows).accepted.mean())
""")

nb = dict(nbformat=4, nbformat_minor=5, cells=cells,
          metadata=dict(accelerator='GPU', colab=dict(gpuType='L4', provenance=[]),
                        kernelspec=dict(name='python3', display_name='Python 3'),
                        language_info=dict(name='python')))
(HERE / 'flower_outlines.ipynb').write_text(json.dumps(nb, indent=1))
print('wrote', HERE / 'flower_outlines.ipynb', len(cells), 'cells')
