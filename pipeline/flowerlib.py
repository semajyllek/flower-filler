"""flowerlib: single-flower outline extraction + game export for Sticky Flower Filler.

Geometry/export/quality functions need only numpy, opencv, shapely, pillow.
Model wrappers (Models, finetune_sam2) import torch/transformers lazily.
"""
import math
import numpy as np
import cv2
from PIL import Image, ImageDraw
from shapely.geometry import Polygon, LineString
from shapely.geometry.polygon import orient
from shapely.validation import make_valid

CANVAS = (800, 600)  # the game draws the reveal image at (0,0,800,600)

CFG = dict(
    min_area_frac=0.05, max_area_frac=0.65,  # flower size relative to the photo
    max_border_touch=0.03,   # fraction of photo-border pixels covered (cut-off flowers)
    min_solidity=0.45,       # area / convex-hull area; spiky shapes are unfillable
    min_agree_iou=0.80,      # candidate vs BiRefNet-on-crop agreement (near the candidate)
    max_spill=0.25,          # BiRefNet foreground just outside the edge: high = a fragment
    min_coverage=0.88,       # share of the touched BiRefNet blob (within the crop) the candidate covers
    min_ref_precision=0.90,  # fraction of candidate inside the Oxford foreground
    min_fillability=0.90,    # area kept after opening with a droplet-sized disk
    flower_fill=0.75,        # flower bbox fills this fraction of the canvas
    max_upscale=2.5,
    droplet_radius=8,        # canvas px; smallest droplets are ~12px across
    max_vertices=150,
)


# ---------------------------------------------------------------- masks
def largest_component(mask):
    n, lab, st, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    if n < 2:
        return np.zeros(mask.shape, bool)
    return lab == 1 + st[1:, cv2.CC_STAT_AREA].argmax()


def fill_holes(mask):
    cs, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    out = np.zeros(mask.shape, np.uint8)
    cv2.drawContours(out, cs, -1, 1, cv2.FILLED)
    return out.astype(bool)


def clean_mask(mask):
    return fill_holes(largest_component(mask))


def iou(a, b):
    u = (a | b).sum()
    return float((a & b).sum() / u) if u else 0.0


def bbox(mask):
    ys, xs = np.nonzero(mask)
    return np.array([xs.min(), ys.min(), xs.max() + 1, ys.max() + 1], float)


def oxford_fg(segmim_path):
    """Oxford-102 'segmim' images paint the background pure blue."""
    a = cv2.imread(str(segmim_path))  # BGR
    bg = (a[..., 0] > 200) & (a[..., 1] < 60) & (a[..., 2] < 60)
    fg = cv2.morphologyEx((~bg).astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    return fg.astype(bool)


def oxford_gold(fg):
    """Single-flower mask if the Oxford foreground is one dominant, uncut blob; else None."""
    n, lab, st, _ = cv2.connectedComponentsWithStats(fg.astype(np.uint8), 8)
    if n < 2:
        return None
    areas = st[1:, cv2.CC_STAT_AREA]
    i = areas.argmax()
    if areas[i] / areas.sum() < 0.95:
        return None
    m = fill_holes(lab == i + 1)
    q = shape_metrics(m)
    if not (0.08 < q['area_frac'] < 0.6 and q['border_touch'] < 0.02):
        return None
    return m


# ---------------------------------------------------------------- quality
def shape_metrics(m):
    H, W = m.shape
    border = np.concatenate([m[0], m[-1], m[:, 0], m[:, -1]]).mean()
    cs, _ = cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)
    hull = cv2.contourArea(cv2.convexHull(c))
    return dict(area_frac=float(m.sum() / (H * W)), border_touch=float(border),
                solidity=float(cv2.contourArea(c) / hull) if hull else 0.0)


def spill(m, fg, frac=0.06):
    """Fraction of a thin ring just outside m that is foreground. Whole blooms: median ~0.05,
    half blooms ~0.35, quarter ~0.5 (measured on Oxford-102)."""
    x0, y0, x1, y1 = bbox(m)
    r = max(2, int(frac * max(x1 - x0, y1 - y0)))
    ring = cv2.dilate(m.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))).astype(bool) & ~m
    return float((fg & ring).sum() / max(ring.sum(), 1))


def coverage(m, fg):
    """Share of the foreground blob that m overlaps most which m covers. Whole flowers ~1.0,
    half flowers ~0.8 even when the crop truncates the blob (measured on Oxford-102)."""
    n, lab = cv2.connectedComponents(fg.astype(np.uint8))
    ids, cnt = np.unique(lab[m & fg], return_counts=True)
    keep = ids != 0
    if n < 2 or not keep.any():
        return 0.0
    C = lab == ids[keep][cnt[keep].argmax()]
    return float((m & C).sum() / C.sum())


def score_candidate(m, det_score, fg_mask=None, ref_fg=None, cfg=CFG):
    """fg_mask: independent foreground (BiRefNet on the padded crop) for agreement + spill."""
    q = shape_metrics(m)
    q['det_score'] = float(det_score)
    q['agree_iou'] = iou(m, near(fg_mask, m)) if fg_mask is not None else None
    q['spill'] = spill(m, fg_mask) if fg_mask is not None else None
    q['coverage'] = coverage(m, fg_mask) if fg_mask is not None else None
    q['ref_precision'] = float((m & ref_fg).sum() / max(m.sum(), 1)) if ref_fg is not None else None
    _, mc = to_canvas_mask(m, cfg)
    q['fillability'] = outline_from_canvas_mask(mc, cfg)[2] if mc.any() else 0.0
    fails = []
    if not cfg['min_area_frac'] <= q['area_frac'] <= cfg['max_area_frac']: fails.append('area')
    if q['border_touch'] > cfg['max_border_touch']: fails.append('border')
    if q['solidity'] < cfg['min_solidity']: fails.append('solidity')
    if q['fillability'] < cfg['min_fillability']: fails.append('fillability')
    if q['agree_iou'] is not None and q['agree_iou'] < cfg['min_agree_iou']: fails.append('agree')
    if q['spill'] is not None and (q['spill'] > cfg['max_spill'] or q['coverage'] < cfg['min_coverage']):
        fails.append('fragment')
    if q['ref_precision'] is not None and q['ref_precision'] < cfg['min_ref_precision']: fails.append('ref')
    s = q['det_score'] * min(1.0, q['solidity'] / 0.7) * q['fillability']
    for k in ('agree_iou', 'ref_precision'):
        if q[k] is not None:
            s *= q[k]
    q['fails'], q['score'] = fails, float(s)
    return q


# ---------------------------------------------------------------- canvas geometry
def canvas_transform(mask, cfg=CFG):
    """2x3 affine (uniform scale + shift) mapping photo px -> 800x600 canvas px,
    centring the flower. The SAME matrix warps the photo and the mask, so the
    outline and the revealed image line up exactly."""
    H, W = mask.shape
    Cw, Ch = CANVAS
    x0, y0, x1, y1 = bbox(mask)
    s = min(cfg['flower_fill'] * Cw / (x1 - x0), cfg['flower_fill'] * Ch / (y1 - y0), cfg['max_upscale'])
    tx, ty = Cw / 2 - s * (x0 + x1) / 2, Ch / 2 - s * (y0 + y1) / 2
    # where the photo is big enough, slide it so it covers the canvas edge-to-edge
    if s * W >= Cw: tx = min(0.0, max(Cw - s * W, tx))
    if s * H >= Ch: ty = min(0.0, max(Ch - s * H, ty))
    return np.array([[s, 0, tx], [0, s, ty]], np.float64)


def to_canvas_mask(mask, cfg=CFG):
    M = canvas_transform(mask, cfg)
    mc = cv2.warpAffine(mask.astype(np.float32), M, CANVAS, flags=cv2.INTER_LINEAR) > 0.5
    return M, mc


def render_reveal(img, M):
    """800x600 reveal image: photo warped by M over a blurred cover-fit backdrop."""
    a = np.asarray(img.convert('RGB'))
    H, W = a.shape[:2]
    Cw, Ch = CANVAS
    sc = max(Cw / W, Ch / H)
    Mbg = np.array([[sc, 0, (Cw - sc * W) / 2], [0, sc, (Ch - sc * H) / 2]])
    bg = cv2.GaussianBlur(cv2.warpAffine(a, Mbg, CANVAS, flags=cv2.INTER_LINEAR), (0, 0), 12)
    bg = (bg * 0.7).astype(np.uint8)
    fg = cv2.warpAffine(a, M, CANVAS, flags=cv2.INTER_CUBIC)
    valid = cv2.warpAffine(np.ones((H, W), np.uint8), M, CANVAS, flags=cv2.INTER_NEAREST) > 0
    return Image.fromarray(np.where(valid[..., None], fg, bg))


def _largest_polygon(g):
    if g.geom_type == 'Polygon':
        return g
    polys = [p for p in getattr(g, 'geoms', []) if p.geom_type == 'Polygon']
    polys += [q for p in getattr(g, 'geoms', []) if p.geom_type == 'MultiPolygon' for q in p.geoms]
    return max(polys, key=lambda p: p.area)


def outline_from_canvas_mask(mc, cfg=CFG):
    """-> (shapely Polygon, opened mask, fillability). Opening with a droplet-sized
    disk removes channels droplets could never reach."""
    r = cfg['droplet_radius']
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    opened = clean_mask(cv2.morphologyEx(mc.astype(np.uint8), cv2.MORPH_OPEN, k).astype(bool))
    fillability = float(opened.sum() / max(mc.sum(), 1))
    if not opened.any():
        return None, opened, 0.0
    cs, _ = cv2.findContours(opened.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea).reshape(-1, 2).astype(float)
    poly = Polygon(c)
    if not poly.is_valid:
        poly = _largest_polygon(make_valid(poly))
    tol = 0.5
    while True:
        p = poly.simplify(tol, preserve_topology=True)
        if len(p.exterior.coords) - 1 <= cfg['max_vertices']:
            break
        tol *= 1.4
    if not p.is_valid:
        p = _largest_polygon(make_valid(p))
    return p, opened, fillability


def spout_points(p, n=3):
    """Spouts just inside the top edge of the flower at 30/50/70% of its width."""
    minx, miny, maxx, maxy = p.bounds
    pts = []
    for f in np.linspace(0.3, 0.7, n):
        x = minx + f * (maxx - minx)
        g = p.intersection(LineString([(x, miny - 1), (x, maxy + 1)]))
        segs = [s for s in getattr(g, 'geoms', [g]) if s.geom_type == 'LineString' and s.length > 0]
        if not segs:
            continue
        top = min(segs, key=lambda s: s.bounds[1])
        pts.append([round(x, 1), round(top.bounds[1] + min(20.0, top.length / 3), 1)])
    if not pts:
        rp = p.representative_point()
        pts = [[round(rp.x, 1), round(rp.y, 1)]]
    return pts


def export_record(img, mask, cfg=CFG):
    """img: PIL photo, mask: bool HxW single-flower mask in photo px.
    -> (outline json dict, reveal PIL 800x600, canvas mask PIL) or None."""
    M, mc = to_canvas_mask(mask, cfg)
    p, opened, fill = outline_from_canvas_mask(mc, cfg)
    if p is None:
        return None
    # the game's wall normal is (dy, -dx): inward only for negative shoelace area in
    # y-down canvas coords, which is what all v1 outlines used. Force it.
    p = orient(p, sign=-1.0)
    minx, miny, maxx, maxy = p.bounds
    data = dict(
        vertices=[[round(x, 1), round(y, 1)] for x, y in p.exterior.coords[:-1]],
        spoutPoints=spout_points(p),
        bounds=dict(minX=minx, minY=miny, maxX=maxx, maxY=maxy),
        area=float(p.area),
        originalWidth=img.width, originalHeight=img.height,
        imageTransform=dict(scale=float(M[0, 0]), tx=float(M[0, 2]), ty=float(M[1, 2])),
        fillability=fill, version=2,
    )
    return data, render_reveal(img, M), Image.fromarray(opened.astype(np.uint8) * 255)


# ---------------------------------------------------------------- review helpers
def overlay_tile(img, mask, label='', size=(320, 240), color=(0, 255, 0)):
    a = np.asarray(img.convert('RGB')).copy()
    cs, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(a, cs, -1, color, max(2, a.shape[1] // 200))
    t = Image.fromarray(a)
    t.thumbnail(size)
    canvas = Image.new('RGB', size, 'black')
    canvas.paste(t, ((size[0] - t.width) // 2, (size[1] - t.height) // 2))
    ImageDraw.Draw(canvas).text((4, 4), label, fill=(255, 40, 40))
    return canvas


def grid(tiles, cols=6):
    w, h = tiles[0].size
    g = Image.new('RGB', (w * cols, h * math.ceil(len(tiles) / cols)), 'white')
    for i, t in enumerate(tiles):
        g.paste(t, ((i % cols) * w, (i // cols) * h))
    return g


# ---------------------------------------------------------------- models (Colab/GPU)
class Models:
    """detector='sam3': SAM 3 text prompt -> instance candidates (gated: accept terms on HF).
    detector='gdino': Grounding DINO boxes -> SAM 2.1 box masks (ungated fallback).
    BiRefNet on a padded crop gives an independent mask for the agreement check."""

    def __init__(self, detector='sam3', sam2_id='facebook/sam2.1-hiera-large', device='cuda'):
        import torch
        from transformers import AutoModelForImageSegmentation
        self.torch, self.dev, self.detector, self.sam2_id = torch, device, detector, sam2_id
        self._s2 = None
        F32 = torch.float32  # transformers v5 loads checkpoint dtype by default (BiRefNet is fp16)
        if detector == 'sam3':
            from transformers import Sam3Model, Sam3Processor
            self.s3 = Sam3Model.from_pretrained('facebook/sam3', dtype=F32).to(device).eval()
            self.s3p = Sam3Processor.from_pretrained('facebook/sam3')
        else:
            from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
            gid = 'IDEA-Research/grounding-dino-base'
            self.gd = AutoModelForZeroShotObjectDetection.from_pretrained(gid, dtype=F32).to(device).eval()
            self.gdp = AutoProcessor.from_pretrained(gid)
        self.bir = AutoModelForImageSegmentation.from_pretrained(
            'ZhengPeng7/BiRefNet', trust_remote_code=True, dtype=F32).to(device).float().eval()

    def sam2(self):
        if self._s2 is None:
            from transformers import Sam2Model, Sam2Processor
            self._s2 = (Sam2Model.from_pretrained(self.sam2_id, dtype=self.torch.float32).to(self.dev).eval(),
                        Sam2Processor.from_pretrained(self.sam2_id))
        return self._s2

    def candidates(self, img, prompt='flower', k=5, threshold=0.3):
        """-> list of (bool mask HxW, score), best first."""
        torch = self.torch
        with torch.no_grad():
            if self.detector == 'sam3':
                inp = self.s3p(images=img, text=prompt, return_tensors='pt').to(self.dev)
                r = self.s3p.post_process_instance_segmentation(
                    self.s3(**inp), threshold=threshold, mask_threshold=0.5,
                    target_sizes=inp.get('original_sizes').tolist())[0]
                masks = r['masks'].cpu().numpy().astype(bool)
                scores = r['scores'].float().cpu().numpy()
            else:
                inp = self.gdp(images=img, text=[[f'a {prompt}']], return_tensors='pt').to(self.dev)
                r = self.gdp.post_process_grounded_object_detection(
                    self.gd(**inp), inp.input_ids, threshold=threshold, text_threshold=0.25,
                    target_sizes=[(img.height, img.width)])[0]
                boxes = r['boxes'].cpu().numpy()
                scores = r['scores'].float().cpu().numpy()
                if len(boxes) == 0:
                    return []
                masks, ious = self.box_masks(img, boxes)
                scores = scores * ious
        order = np.argsort(-scores)[:k]
        return [(masks[i], float(scores[i])) for i in order]

    def box_masks(self, img, boxes):
        """SAM 2.1 (or your fine-tuned copy): one mask per xyxy box. -> (masks, iou_scores)."""
        torch = self.torch
        model, proc = self.sam2()
        with torch.no_grad():
            inp = proc(images=img, input_boxes=[[[float(v) for v in b] for b in boxes]],
                       return_tensors='pt').to(self.dev)
            out = model(**inp, multimask_output=False)
            m = proc.post_process_masks(out.pred_masks.cpu(), inp['original_sizes'])[0]
        return m[:, 0].numpy().astype(bool), out.iou_scores.float().cpu().numpy().reshape(-1)

    def fg_crop(self, img, box, pad=0.2):
        """BiRefNet foreground on the padded crop around box, pasted back to full size."""
        torch = self.torch
        from torchvision import transforms
        W, H = img.size
        x0, y0, x1, y1 = box
        px, py = (x1 - x0) * pad, (y1 - y0) * pad
        c = [int(max(0, x0 - px)), int(max(0, y0 - py)), int(min(W, x1 + px)), int(min(H, y1 + py))]
        crop = img.crop(c)
        tf = transforms.Compose([transforms.Resize((1024, 1024)), transforms.ToTensor(),
                                 transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])
        with torch.no_grad():
            x = tf(crop).unsqueeze(0).to(self.dev, next(self.bir.parameters()).dtype)
            pred = self.bir(x)[-1].sigmoid().float().cpu()[0, 0].numpy()
        out = np.zeros((H, W), bool)
        out[c[1]:c[3], c[0]:c[2]] = cv2.resize(pred, crop.size) > 0.5
        return out


def near(other, m, frac=0.06):
    """Keep only the part of `other` within a band around m (frac of m's box size), so
    touching neighbour blooms in the BiRefNet crop don't count against a single bloom,
    while missing/extra petals at m's edge still do."""
    x0, y0, x1, y1 = bbox(m)
    r = max(2, int(frac * max(x1 - x0, y1 - y0)))
    band = cv2.dilate(m.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    return other & band.astype(bool)


def process_image(models, img, ref_fg=None, extra=(), fallback=None, prompt='flower', k=5, cfg=CFG):
    """Pick the best single-flower mask from model candidates (+ extra (mask, score) pairs).
    fallback: a mask (e.g. Oxford gold) used only if no model candidate passes; it is
    checked against BiRefNet but not against ref_fg (it IS ref_fg).
    -> (best_mask or None, metrics of best, all metrics)"""
    m, q, allq = _select(models, img, ref_fg, extra, prompt, k, cfg)
    if m is None and fallback is not None and fallback.any():
        fb = clean_mask(fallback)
        qf = score_candidate(fb, 0.8, fg_mask=models.fg_crop(img, bbox(fb)), cfg=cfg)
        qf['fallback'] = True
        allq.append(qf)
        if not qf['fails']:
            return fb, qf, allq
    return m, q, allq


def _select(models, img, ref_fg, extra, prompt, k, cfg):
    if ref_fg is not None and ref_fg.mean() < 0.01:   # ~220 Oxford segmentations are empty
        ref_fg = None
    cands = [(clean_mask(m), s) for m, s in list(models.candidates(img, prompt=prompt, k=k)) + list(extra)]
    cands = [(m, s) for m, s in cands if m.any()]
    results = []
    for j, (m, s) in enumerate(cands):
        af = m.mean()
        if not cfg['min_area_frac'] <= af <= cfg['max_area_frac']:
            results.append((None, dict(area_frac=float(af), score=0.0, fails=['area'])))
            continue
        q = score_candidate(m, s, fg_mask=models.fg_crop(img, bbox(m)), ref_fg=ref_fg, cfg=cfg)
        # a bunch: this mask swallows >=2 other instances that are each a sizeable part of it
        q['n_inside'] = sum(1 for jj, (c, _) in enumerate(cands) if jj != j
                            and (c & m).sum() > 0.8 * c.sum() and c.sum() > 0.1 * m.sum())
        if q['n_inside'] >= 2:
            q['fails'].append('cluster')
        results.append((m, q))
    ok = [r for r in results if r[0] is not None and not r[1]['fails']]
    pool = ok or [r for r in results if r[0] is not None]
    if not pool:
        return None, (results[0][1] if results else dict(score=0.0, fails=['none'])), [r[1] for r in results]
    best = max(pool, key=lambda r: r[1]['score'])
    return (best[0] if ok else None), best[1], [r[1] for r in results]


# ---------------------------------------------------------------- fine-tuning (box -> mask)
def jitter_box(b, W, H, rng, amt=0.1):
    """Perturb a tight box like a human/dataset box: each side moves +-amt of the box size."""
    x0, y0, x1, y1 = b
    w, h = x1 - x0, y1 - y0
    d = rng.uniform(-amt, amt, 4) * np.array([w, h, w, h])
    return [float(np.clip(x0 + d[0], 0, W)), float(np.clip(y0 + d[1], 0, H)),
            float(np.clip(x1 + d[2], 0, W)), float(np.clip(y1 + d[3], 0, H))]


def eval_box_model(model, proc, items, jitter=0.1, device='cuda', seed=0):
    """items: list of (photo_path, mask_path). Mean IoU of box-prompted masks vs gold."""
    import torch
    rng, ious = np.random.default_rng(seed), []
    model.eval()
    for ip, mp in items:
        img = Image.open(ip).convert('RGB')
        gt = np.asarray(Image.open(mp)) > 127
        box = jitter_box(bbox(gt), img.width, img.height, rng, jitter)
        with torch.no_grad():
            inp = proc(images=img, input_boxes=[[box]], return_tensors='pt').to(device)
            out = model(**inp, multimask_output=False)
            m = proc.post_process_masks(out.pred_masks.cpu(), inp['original_sizes'])[0][0, 0].numpy()
        ious.append(iou(m.astype(bool), gt))
    return float(np.mean(ious))


def finetune_sam2(model, proc, items, epochs=2, lr=1e-5, jitter=0.15, device='cuda', seed=0, log_every=200):
    """Train only SAM 2.1's mask decoder on (photo, gold mask) pairs with jittered box prompts.
    SAM2's processor resizes to a square without padding, so the 256x256 low-res logits
    cover the whole photo and the gold mask is simply resized to match."""
    import torch
    import torch.nn.functional as F
    for p in model.parameters():
        p.requires_grad = False
    params = [p for n, p in model.named_parameters() if 'mask_decoder' in n]
    assert params, 'no mask_decoder params found: check model.named_parameters()'
    for p in params:
        p.requires_grad = True
    opt = torch.optim.AdamW(params, lr=lr, weight_decay=1e-4)
    rng = np.random.default_rng(seed)
    model.train()
    step, run = 0, 0.0
    for ep in range(epochs):
        for i in rng.permutation(len(items)):
            ip, mp = items[i]
            img = Image.open(ip).convert('RGB')
            gt = np.asarray(Image.open(mp)) > 127
            box = jitter_box(bbox(gt), img.width, img.height, rng, jitter)
            inp = proc(images=img, input_boxes=[[box]], return_tensors='pt').to(device)
            with torch.autocast('cuda', dtype=torch.bfloat16):
                out = model(**inp, multimask_output=False)
            logits = out.pred_masks.float().reshape(-1, *out.pred_masks.shape[-2:])[:1]  # (1,h,w)
            h, w = logits.shape[-2:]
            t = torch.from_numpy(cv2.resize(gt.astype(np.float32), (w, h), interpolation=cv2.INTER_AREA)).to(device)[None]
            prob = logits.sigmoid()
            dice = 1 - (2 * (prob * t).sum() + 1) / (prob.sum() + t.sum() + 1)
            loss = F.binary_cross_entropy_with_logits(logits, t) + dice
            opt.zero_grad()
            loss.backward()
            opt.step()
            step += 1
            run = 0.98 * run + 0.02 * loss.item()
            if step % log_every == 0:
                print(f'epoch {ep} step {step} loss {run:.4f}')
    model.eval()
    return model
