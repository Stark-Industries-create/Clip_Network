"""Depth words: a spoken word stands in the room, behind the person speaking.

Reads a job file (JSON) and, for each moment, a short video of the finished picture without captions plus a picture of
the word (white on black). For every frame it cuts the person out (MediaPipe selfie segmenter, refined to the
picture's own edges), then puts the word between the person and the room:

  - the word is pinned to the room: it follows the background when the camera moves, not the person;
  - the person throws a soft shadow on the word;
  - the room changes with the look. LIGHT: it dims and the word lights it, and that light catches the person's edge.
    NEON: the same with the word as a glass tube sign. CLEAN: the room stays as it is, the word is painted on it.
    MONO: it turns black and white while the person stays in colour. POSTER: it becomes a wall in the accent colour
    and the person a cut-out photograph with a paper edge.

A moment is shortened to the frames without a cut around the word. It is left out, with a reason, when the effect would
look wrong: no person or too much of them, a cut-out that flickers or has an unclear edge, or no place where the word
can both be read and be partly covered.

  python depth-words.py job.json          prints {"moments": [{"ok": true, ...} | {"ok": false, "reason": "..."}]}

Job: {"model": path, "threads": n, "limit": how many to make, "moments": [{"video", "word", "output", "look",
"color": "#RRGGBB", "at": frame the word is said at, "top", "bottom": highest and lowest share of the picture the word may reach}]}
"""
import json
import subprocess
import sys

import cv2
import numpy as np

MIN_PERSON, MAX_PERSON = 0.08, 0.72   # share of the frame
SAFE_TOP = 0.075                      # apps draw over the top of the picture
TARGET_COVER = 0.2                    # share of the word the person covers: enough to see the depth
MIN_COVER, MAX_COVER = 0.05, 0.42
MIN_SLICE_VISIBLE = 0.5               # every letter-wide slice of the word keeps this much
MIN_STEADY = 0.86                     # overlap of the cut-out from one frame to the next
CUT_CHANGE = 0.16                     # mean picture change between two frames that means a cut
MAX_UNSURE = 0.22                     # unclear edge, as a share of the person
ENTER, LEAVE = 9, 6                   # frames
TILT = 11                             # frames the shot takes to slide down and back
MIN_FRAMES = 27                       # shorter than this the word cannot be read
MASK_WIDTH = 288
PAPER = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))


def smooth(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def ease_out(x):
    return 1 - (1 - np.clip(x, 0.0, 1.0)) ** 4


def refine(mask, grey, radius=9, eps=6e-4):
    """Guided filter: moves the coarse edge of the mask onto the edges of the picture (hair, shoulders)."""
    size = (radius * 2 + 1, radius * 2 + 1)

    def box(a):
        return cv2.boxFilter(a, -1, size)

    mean_i, mean_p = box(grey), box(mask)
    a = (box(grey * mask) - mean_i * mean_p) / (box(grey * grey) - mean_i * mean_i + eps)
    return box(a), box(mean_p - a * mean_i)


def lifted(frame):
    """A dark picture with its shadows opened, for the segmenter only: it loses black clothes against a black room."""
    mean = float(cv2.resize(frame, (32, 32), interpolation=cv2.INTER_AREA).mean()) / 255
    gamma = float(np.clip(np.log(0.42) / np.log(np.clip(mean, 0.01, 0.99)), 0.45, 1))
    if gamma > 0.97:
        return frame
    return cv2.LUT(frame, (255 * (np.arange(256) / 255) ** gamma).astype(np.uint8))


class Cutter:
    def __init__(self, model):
        import mediapipe as mp
        from mediapipe.tasks import python as tasks
        from mediapipe.tasks.python import vision
        self.mp = mp
        self.segmenter = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
            base_options=tasks.BaseOptions(model_asset_path=model), running_mode=vision.RunningMode.IMAGE,
            output_confidence_masks=True, output_category_mask=False))

    def square(self, picture):
        small = cv2.cvtColor(cv2.resize(picture, (256, 256), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        masks = self.segmenter.segment(self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=small)).confidence_masks
        # One mask is the person; several are background first, then hair, skin, clothes.
        first = masks[0].numpy_view().reshape(256, 256).astype(np.float32)
        return first.copy() if len(masks) == 1 else 1 - first

    def mask(self, frame):
        """The whole picture for what is a person, its upper square again for a sharper head and shoulders."""
        frame = lifted(frame)
        height, width = frame.shape[:2]
        whole = cv2.resize(self.square(frame), (MASK_WIDTH, round(MASK_WIDTH * height / width)))
        rows = min(whole.shape[0], round(MASK_WIDTH * 1.1))
        head = cv2.resize(self.square(frame[:round(rows * width / MASK_WIDTH)]), (MASK_WIDTH, rows))
        blend = np.clip((rows - np.arange(rows, dtype=np.float32)) / (rows * 0.2), 0, 1)[:, None]
        whole[:rows] = whole[:rows] * (1 - blend) + head * blend
        return whole


def frames_of(path):
    capture = cv2.VideoCapture(path)
    while True:
        ok, frame = capture.read()
        if not ok:
            break
        yield frame
    capture.release()


def uncut(tiny, at):
    """The frames around `at` without a cut in them."""
    first, last = 0, len(tiny) - 1
    for i in range(1, len(tiny)):
        if float(np.abs(tiny[i] - tiny[i - 1]).mean()) > CUT_CHANGE:
            if i <= at:
                first = i
            else:
                last = i - 1
                break
    return first, last


def room_motion(greys, masks, scale, anchor):
    """Where the room of the `anchor` frame is in each frame (3x3, full size). Identity when the wall is blank."""
    steps = [np.eye(3)]
    for i in range(1, len(greys)):
        step = np.eye(3)
        room = (cv2.resize(masks[i - 1], greys[0].shape[::-1]) < 0.08).astype(np.uint8)
        room = cv2.erode(room, np.ones((13, 13), np.uint8))
        points = cv2.goodFeaturesToTrack(greys[i - 1], 160, 0.02, 9, mask=room)
        if points is not None and len(points) >= 14:
            moved, found, _ = cv2.calcOpticalFlowPyrLK(greys[i - 1], greys[i], points, None, winSize=(19, 19), maxLevel=3)
            good = found.ravel() == 1
            if good.sum() >= 14:
                matrix, inliers = cv2.estimateAffinePartial2D(points[good], moved[good], method=cv2.RANSAC,
                                                              ransacReprojThreshold=1.2)
                if (matrix is not None and inliers.sum() >= 0.5 * good.sum()
                        and abs(np.hypot(matrix[0, 0], matrix[1, 0]) - 1) < 0.08):
                    step[:2] = matrix
        steps.append(step)
    total, path = np.eye(3), []
    for step in steps:
        total = step @ total
        path.append(total)
    back = np.linalg.inv(path[anchor])
    stack = np.array([m @ back for m in path])
    stack[:, :2, 2] /= scale
    # Handheld movement is kept, tracking noise is not.
    for r in range(2):
        for c in range(3):
            stack[:, r, c] = cv2.GaussianBlur(stack[:, r, c].reshape(-1, 1), (1, 5), 0.9,
                                              borderType=cv2.BORDER_REPLICATE).ravel()
    return stack


def damped(motion, amount):
    """The same movement, smaller: 1 is pinned to the room, 0 is pinned to the screen."""
    return np.eye(3)[None] * (1 - amount) + motion * amount


def place(word, masks, motion, width, height, top_edge, bottom):
    """Size and place for the word: large, partly covered, every letter readable for most of the moment."""
    ys, xs = np.where(word > 40)
    if not len(xs):
        return None
    word = word[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    ratio = word.shape[0] / word.shape[1]
    # Searched on a small picture, against the person at several moments.
    small = 270 / width
    sw, sh = 270, round(height * small)
    picks = np.unique(np.linspace(min(ENTER, len(masks) - 1), len(masks) - 1, 7).astype(int))
    people = [cv2.resize(masks[i], (sw, sh)) for i in picks]
    best = None
    for share in (0.94, 0.86, 0.76, 0.66, 0.56, 0.47):
        w = int(sw * share)
        h = max(4, int(w * ratio))
        if h > sh * 0.26:
            h = int(sh * 0.26)
            w = int(h / ratio)
        glyphs = cv2.resize(word, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        slices = np.array_split(np.arange(w), max(3, round(w / max(1, h * 0.55))))
        ink = [float(glyphs[:, s].sum()) + 1e-6 for s in slices]
        total = float(glyphs.sum())
        for x in {(sw - w) // 2, int(sw * 0.03), int(sw * 0.97) - w}:
            for y in range(int(sh * top_edge), int(sh * bottom) - h, 5):
                covers, worsts = [], []
                for i, person in zip(picks, people):
                    # The word moves with the room, so it is measured where it will be.
                    px, py, _ = motion[i] @ np.array([(x + w / 2) / small, (y + h / 2) / small, 1])
                    left = int(np.clip(px * small - w / 2, 0, sw - w))
                    top = int(np.clip(py * small - h / 2, 0, sh - h))
                    covered = glyphs * person[top:top + h, left:left + w]
                    covers.append(float(covered.sum()) / total)
                    worsts.append(min(1 - float(covered[:, s].sum()) / k for s, k in zip(slices, ink)))
                cover, worst = float(np.median(covers)), float(np.percentile(worsts, 25))
                if cover < MIN_COVER or max(covers) > MAX_COVER or worst < MIN_SLICE_VISIBLE:
                    continue
                score = w / sw - 1.4 * abs(cover - TARGET_COVER) + 0.35 * worst - 0.1 * abs(x + w / 2 - sw / 2) / sw
                if best is None or score > best[0]:
                    best = (score, x, y, w, h, cover, worst)
        if best and best[3] >= sw * 0.8:
            break
    if best is None:
        return None
    _, x, y, w, h, cover, worst = best
    x, y, w, h = (round(v / small) for v in (x, y, w, h))
    return {'x': x, 'y': y, 'w': w, 'h': h, 'cover': round(cover, 3), 'worst': round(worst, 3),
            'glyphs': cv2.resize(word, (w, h), interpolation=cv2.INTER_AREA)}


def inside(spot, motion, width, height):
    """How much of the room's movement the word can follow and stay in the picture."""
    corners = np.array([[spot['x'], spot['y'], 1], [spot['x'] + spot['w'], spot['y'], 1],
                        [spot['x'], spot['y'] + spot['h'], 1], [spot['x'] + spot['w'], spot['y'] + spot['h'], 1]], np.float64).T
    for amount in (1, 0.8, 0.6, 0.45, 0.3):
        moved = damped(motion, amount) @ corners
        if (moved[:, 0].min() >= width * 0.012 and moved[:, 0].max() <= width * 0.988
                and moved[:, 1].min() >= height * 0.05 and moved[:, 1].max() <= height * 0.62):
            return amount
    return None


def lower(mask, drop):
    rows = round(mask.shape[0] * drop)
    moved = np.zeros_like(mask)
    moved[rows:] = mask[:mask.shape[0] - rows]
    return moved


def plain_above(greys):
    """The top of the picture is a plain wall or darkness: its edge can be continued upwards without streaks."""
    top = greys[len(greys) // 2][:12].astype(np.float32)
    return float(np.abs(np.diff(top.mean(axis=0))).mean()) < 1.6


def moment(cutter, job):
    tiny, raw, greys = [], [], []
    for frame in frames_of(job['video']):
        height, width = frame.shape[:2]
        tiny.append(cv2.resize(frame, (64, 114), interpolation=cv2.INTER_AREA).astype(np.float32) / 255)
        greys.append(cv2.cvtColor(cv2.resize(frame, (360, round(360 * height / width)), interpolation=cv2.INTER_AREA),
                                  cv2.COLOR_BGR2GRAY))
        raw.append(cutter.mask(frame))
    if not raw:
        return {'ok': False, 'reason': 'no picture'}
    first, last = uncut(tiny, min(len(tiny) - 1, int(job.get('at', len(tiny) // 2))))
    if last - first + 1 < MIN_FRAMES:
        return {'ok': False, 'reason': 'a cut too close to the word'}
    raw, greys = raw[first:last + 1], greys[first:last + 1]
    area = float(np.median([(m > 0.5).mean() for m in raw]))
    if not MIN_PERSON <= area <= MAX_PERSON:
        return {'ok': False, 'reason': f'the person fills {area:.0%} of the picture'}
    steady = [float(np.minimum(a, b).sum() / (np.maximum(a, b).sum() + 1e-6)) for a, b in zip(raw, raw[1:])]
    if min(steady) < MIN_STEADY - 0.14 or float(np.median(steady)) < MIN_STEADY:
        return {'ok': False, 'reason': f'the cut-out is not steady ({min(steady):.2f})'}
    # A mask that is unsure over a wide area gives a smoky edge.
    unsure = float(np.median([((m > 0.2) & (m < 0.8)).mean() / max(1e-6, (m > 0.5).mean()) for m in raw]))
    if unsure > MAX_UNSURE:
        return {'ok': False, 'reason': f'the edge of the person is not clear ({unsure:.2f})'}
    # A little of the frames on both sides takes out flicker without trailing behind a moving head.
    end = len(raw) - 1
    masks = [raw[i] * 0.6 + raw[max(0, i - 1)] * 0.2 + raw[min(end, i + 1)] * 0.2 for i in range(len(raw))]

    word = cv2.imread(job['word'], cv2.IMREAD_GRAYSCALE)
    if word is None:
        return {'ok': False, 'reason': 'no picture of the word'}
    motion = room_motion(greys, masks, 360 / width, len(greys) // 2)
    found = None
    bottom = float(job.get('bottom', 0.5))
    # A close-up has no wall above the head: the shot then slides down a little to make one. Not when the head is cut by
    # the top of the picture, or when the wall there has a pattern that cannot be continued.
    room_above = max(float(m[:3].max()) for m in masks) < 0.3 and (job.get('look') == 'POSTER' or plain_above(greys))
    for drop in (0, 0.07, 0.13, 0.18) if room_above else (0,):
        lowered = [lower(m, drop) for m in masks] if drop else masks
        for limit in (1, 0.45):
            spot = place(word, lowered, damped(motion, limit), width, height, float(job.get('top', SAFE_TOP)), bottom)
            amount = spot and inside(spot, motion, width, height)
            # A word that slides against a moving room looks pasted on.
            if spot and amount is not None and amount >= limit - 0.4:
                found = (spot, amount, drop)
                break
        if found:
            break
    if not found:
        return {'ok': False, 'reason': 'no place where the word can be read'}
    spot, amount, drop = found
    compose(job, spot, damped(motion, amount), masks, first, width, height, drop)
    return {'ok': True, 'start': first, 'frames': len(masks), 'pinned': amount, 'drop': drop, 'unsure': round(unsure, 3),
            **{key: spot[key] for key in ('cover', 'worst', 'x', 'y', 'w', 'h')}}


def neon_tube(canvas):
    """The outline of the letters as a glass tube, with a breath of colour inside them."""
    reach = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
    line = cv2.subtract(canvas, cv2.erode(canvas, reach))
    return cv2.max(cv2.GaussianBlur(line, (0, 0), 1.1), cv2.convertScaleAbs(canvas, alpha=0.16))


def blend(under, over, weight):
    return cv2.blendLinear(under, over, 1 - weight, weight)


# How much the room dims, how much the word lights it, and how much of that light catches the person's edge.
ROOM = {'LIGHT': (0.5, 0.42, 0.9), 'NEON': (0.62, 0.6, 1.1), 'MONO': (0.42, 0.12, 0.35), 'CLEAN': (0.16, 0.0, 0.0),
        'POSTER': (0.0, 0.0, 0.0)}


def compose(job, spot, motion, masks, first, width, height, drop):
    look = job.get('look', 'LIGHT')
    color = job.get('color', '#FFFFFF').lstrip('#')
    tint = np.array([int(color[i:i + 2], 16) for i in (4, 2, 0)], np.float32) / 255
    # On a coloured wall the letters are white; on the room's own picture they carry the colour.
    ink_color = {'POSTER': np.array([0.96, 0.98, 1.0], np.float32), 'NEON': tint * 0.35 + 0.65}.get(look, tint)
    dim, glow_level, rim_level = ROOM[look]
    canvas = np.zeros((height, width), np.uint8)
    canvas[spot['y']:spot['y'] + spot['h'], spot['x']:spot['x'] + spot['w']] = spot['glyphs']
    # Glow, shadow and light are wide and soft, so they are made on small pictures.
    eighth, half = (width // 8, height // 8), (width // 2, height // 2)
    low = cv2.resize(canvas, eighth, interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    halo = (cv2.GaussianBlur(low, (0, 0), eighth[0] * 0.045) * 0.9
            + cv2.GaussianBlur(low, (0, 0), eighth[0] * 0.16) * 1.5)
    if look == 'NEON':
        canvas = neon_tube(canvas)
    paper_white = np.full((height, width, 3), 247, np.uint8)

    encoder = subprocess.Popen(
        ['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{width}x{height}', '-r', '30',
         '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', job['output']],
        stdin=subprocess.PIPE)
    count, level, wall = len(masks), None, None
    for index, frame in enumerate(frames_of(job['video'])):
        i = index - first
        if i < 0:
            continue
        if i >= count:
            break
        enter = float(ease_out((i + 1) / ENTER))
        leave = float(smooth((count - 1 - i) / LEAVE))
        light = float(smooth((i + 1) / ENTER)) * leave
        # The word comes up from behind the shoulders, pinned to the room.
        matrix = motion[i][:2].copy()
        matrix[1, 2] += (1 - enter) * spot['h'] * 0.75
        glyph = cv2.warpAffine(canvas, matrix, (width, height), flags=cv2.INTER_LINEAR)
        glyph = glyph.astype(np.float32) * (min(1.0, enter * 1.4) * leave / 255)

        grey = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        half_grey = cv2.resize(grey, half, interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        a, b = refine(cv2.resize(masks[i], half, interpolation=cv2.INTER_CUBIC), half_grey)
        person = cv2.multiply(cv2.resize(a, (width, height)), grey, scale=1 / 255, dtype=cv2.CV_32F)
        person = cv2.addWeighted(person, 1 / 0.62, cv2.resize(b, (width, height)), 1 / 0.62, -0.22 / 0.62)
        person = smooth(person)

        # Light and shapes are read against the room's own brightness, so a dark studio gives a full colour too.
        if level is None:
            behind = cv2.resize(person, half, interpolation=cv2.INTER_AREA) < 0.1
            level = float(np.median(half_grey[behind])) if behind.any() else 0.4
            # The printed wall in the accent colour: the room's light and shapes stay as texture.
            shade = np.clip(0.9 + 0.55 * (np.arange(256, dtype=np.float32) / 255 - level), 0.5, 1.08)
            wall = (np.clip(shade[None, :, None] * tint, 0, 1) * 255).astype(np.uint8)
        if drop:
            # The camera tilts up with the word: person and room move down together, the wall goes on above them.
            down = float(height * drop * smooth((i + 1) / TILT) * smooth((count - 1 - i) / TILT))
            slide = np.float32([[1, 0, 0], [0, 1, down]])
            frame = cv2.warpAffine(frame, slide, (width, height), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            grey = cv2.warpAffine(grey, slide, (width, height), borderMode=cv2.BORDER_REPLICATE)
            person = cv2.warpAffine(person, slide, (width, height))
            half_grey = cv2.resize(grey, half, interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        soft = cv2.GaussianBlur(cv2.resize(person, eighth, interpolation=cv2.INTER_AREA), (0, 0), 3.2)
        shift = np.float32([[1, 0, eighth[0] * 0.018], [0, 1, eighth[1] * 0.012]])
        shadow = cv2.resize(cv2.warpAffine(soft, shift, eighth), half)

        if look == 'POSTER':
            printed = cv2.LUT(cv2.merge([grey, grey, grey]), wall)
            room = cv2.addWeighted(frame, 1 - light, printed, light, 0)
            room = cv2.multiply(room, cv2.merge([cv2.resize(1 - 0.45 * light * shadow, (width, height))] * 3), dtype=cv2.CV_8U)
        elif look == 'MONO':
            keep = 1 - dim * light
            room = cv2.addWeighted(frame, (1 - light) * keep, cv2.merge([grey, grey, grey]), light * keep, 0)
        else:
            room = cv2.convertScaleAbs(frame, alpha=1 - dim * light)
        front = frame
        if glow_level:
            glow_matrix = matrix.copy()
            glow_matrix[:, 2] /= 8
            glow = cv2.resize(cv2.warpAffine(halo, glow_matrix, eighth) * light, half)
            lit = glow * (0.35 + 0.65 * half_grey) * glow_level * 255
            room = cv2.add(room, cv2.resize(cv2.merge([lit * float(t) for t in tint]), (width, height)), dtype=cv2.CV_8U)
            rim = (cv2.resize(person, half, interpolation=cv2.INTER_AREA) * (1 - cv2.resize(soft, half)) * glow
                   * rim_level * (0.25 + half_grey) * 255)
            front = cv2.add(frame, cv2.resize(cv2.merge([rim * float(t) for t in tint]), (width, height)), dtype=cv2.CV_8U)
        # The letters take a little of the room's light and grain, and the person's shadow. A lit tube throws its own.
        shade = 255 * (1 - 0.15 * shadow) if look == 'NEON' else np.clip(0.96 + 0.22 * (half_grey - level), 0.8, 1.04) * (1 - 0.5 * shadow) * 255
        letters = cv2.merge([np.minimum(shade * float(ink), 255) for ink in ink_color]).astype(np.uint8)
        room = blend(room, cv2.resize(letters, (width, height)), glyph)
        if look == 'POSTER':
            # A white paper edge, as on a cut-out photograph.
            edge = cv2.GaussianBlur(cv2.dilate(cv2.resize(person, half, interpolation=cv2.INTER_AREA), PAPER), (0, 0), 1.2)
            room = blend(room, paper_white, cv2.resize(np.clip((edge - 0.45) * 4, 0, 1) * light, (width, height)))
        encoder.stdin.write(blend(room, front, person).tobytes())
    encoder.stdin.close()
    if encoder.wait() != 0:
        raise RuntimeError('the picture could not be written')


def main(path):
    with open(path, encoding='utf-8') as handle:
        job = json.load(handle)
    cv2.setNumThreads(max(1, int(job.get('threads', 2))))
    cutter = Cutter(job['model'])
    done, limit = [], int(job.get('limit', len(job['moments'])))
    for one in job['moments']:
        # The moments come best first; the rest are spares for the ones that cannot be done.
        if sum(result['ok'] for result in done) >= limit:
            break
        done.append(moment(cutter, one))
    cutter.segmenter.close()
    print(json.dumps({'moments': done}))


if __name__ == '__main__':
    main(sys.argv[1])
