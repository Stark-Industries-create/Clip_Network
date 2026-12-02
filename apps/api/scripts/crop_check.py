"""Crop check with Mirage: can a vertical 9:16 crop keep what matters in a wide clip, and where?

Mirage (Cactus Compute) describes a still frame: objects and on-screen text, each with a box in 0-1000
coordinates [x0, y0, x1, y1]. This script samples frames of a clip, keeps the boxes that matter (people
and things in the scene, readable text), and decides:

  CROP  - one 9:16 window (31.6% of a 16:9 frame's width) holds all of it in every frame; `center` is where
          the window goes (fraction of the width).
  WIDE  - it does not fit; keep the whole picture (the current letterboxed framing).
  UNSURE - nothing usable was found; the caller keeps the current framing.

It also says whether a fixed centre crop (what the picture-in-picture layout does) would cut something off.

Two methods: "objects" (describe every object and text line, then filter; failed its benchmark on
2026-11-29) and "focus" (extract one main focus per frame with its box; the default).

Modes:
  python crop_check.py frame1.jpg frame2.jpg ...   one decision, printed as JSON
  python crop_check.py --serve                       a warm process: one JSON request per line on stdin
                                                     ({"id": ..., "frames": [...]}), one JSON answer per line
The decision rules are plain functions so the benchmark and tests can use them without the model.
"""
import json
import os
import re
import sys
import time

# The cactus package can report anonymous usage; the crop check never needs it.
os.environ.setdefault('CACTUS_TELEMETRY', '0')
os.environ.setdefault('DO_NOT_TRACK', '1')

CROP_WIDTH = (9 / 16) / (16 / 9)  # share of a 16:9 frame's width a full-height 9:16 window keeps
FIT_SLACK = 0.02                  # a box may overhang the window by this much of the frame width
MIN_AREA = 0.002                  # boxes smaller than this share of the frame are noise
MAX_WIDTH = 0.6                   # wider boxes are containers or scenery (windows, banners, hills)
TEXT_MIN_HEIGHT = 0.03            # text shorter than this share of the frame height is HUD, not content
OVERLAY_EDGE = 0.25               # a person box centred this close to a side edge and small is a facecam
OVERLAY_MAX_AREA = 0.15
SCENERY = re.compile(r'\b(sky|cloud|hill|mountain|tree|grass|field|ground|floor|road|street|wall|building|water|sea|'
                     r'background|ceiling|room|landscape|scene|screen|window|monitor|display|banner|frame|border)s?\b', re.I)
IGNORED = re.compile(r'\b(logo|watermark|qr|icon|emblem|badge)\b', re.I)
PERSON = re.compile(r'\b(man|woman|person|people|boy|girl|guy|player|face|head|streamer|men|women)\b', re.I)


def _box(raw):
    if not isinstance(raw, (list, tuple)) or len(raw) != 4 or not all(isinstance(v, (int, float)) for v in raw):
        return None
    x0, y0, x1, y1 = (max(0.0, min(1.0, v / 1000)) for v in raw)
    return (x0, y0, x1, y1) if x1 > x0 and y1 > y0 else None


def important_boxes(detection):
    """The boxes in one frame that a crop must keep. Raises ValueError when the answer has no usable shape."""
    if not isinstance(detection, dict) or not isinstance(detection.get('objects', []), list) or not isinstance(detection.get('text', []), list):
        raise ValueError('unexpected Mirage output')
    keep = []
    for item in detection.get('objects', []):
        box = _box(item.get('bbox')) if isinstance(item, dict) else None
        name = str(item.get('name', '')) if isinstance(item, dict) else ''
        if not box or IGNORED.search(name) or SCENERY.search(name):
            continue
        width, area = box[2] - box[0], (box[2] - box[0]) * (box[3] - box[1])
        if width > MAX_WIDTH or area < MIN_AREA:
            continue
        centre = (box[0] + box[2]) / 2
        if PERSON.search(name) and area < OVERLAY_MAX_AREA and (centre < OVERLAY_EDGE or centre > 1 - OVERLAY_EDGE):
            continue  # facecam or streamer cut-out at the side: the facecam layouts handle it
        keep.append(box)
    for item in detection.get('text', []):
        box = _box(item.get('bbox')) if isinstance(item, dict) else None
        text = str(item.get('string', '')).strip() if isinstance(item, dict) else ''
        if not box or len(text) < 3 or box[3] - box[1] < TEXT_MIN_HEIGHT or box[2] - box[0] > MAX_WIDTH:
            continue
        keep.append(box)
    return keep


def decide(detections):
    """CROP (with a centre), WIDE or UNSURE for a clip from its frames' detections."""
    boxes = [box for detection in detections for box in important_boxes(detection)]
    if not boxes:
        return {'verdict': 'UNSURE', 'center': None, 'span': None, 'centerCropCuts': None}
    left, right = min(b[0] for b in boxes), max(b[2] for b in boxes)
    half = CROP_WIDTH / 2
    cuts = left < 0.5 - half - FIT_SLACK or right > 0.5 + half + FIT_SLACK
    if right - left <= CROP_WIDTH + FIT_SLACK:
        center = min(1 - half, max(half, (left + right) / 2))
        return {'verdict': 'CROP', 'center': round(center, 3), 'span': [round(left, 3), round(right, 3)], 'centerCropCuts': cuts}
    return {'verdict': 'WIDE', 'center': None, 'span': [round(left, 3), round(right, 3)], 'centerCropCuts': cuts}


# Method "focus" (the default): Mirage picks each frame's one main focus from this list and boxes it. A box
# field is declared as {"x-source": "bbox", "x-of": <earlier choice field>} (not in the public docs; found in
# the engine) and answers with the chosen object's box in 0-1000 coordinates and its probability.
FOCUS_CHOICES = ['person', 'player character', 'vehicle', 'animal', 'game board', 'map', 'scoreboard', 'menu',
                 'code', 'document', 'slide', 'web page']
FOCUS_FORM = {'focus': {'enum': FOCUS_CHOICES}, 'focus_box': {'x-source': 'bbox', 'x-of': 'focus'}}
MIN_FOCUS_PROBABILITY = 0.3


def focus_box(answer):
    """The focus box of one frame's form answer, or None when Mirage chose nothing or is unsure."""
    form = answer.get('form') if isinstance(answer, dict) else None
    if not isinstance(form, dict):
        raise ValueError('unexpected Mirage output')
    field = form.get('focus_box') or {}
    probability = field.get('probability')
    if not isinstance(probability, (int, float)) or probability < MIN_FOCUS_PROBABILITY:
        return None
    return _box(field.get('value'))


def decide_focus(answers):
    """CROP, WIDE or UNSURE from each frame's main focus: the crop must hold every frame's focus box."""
    boxes = [box for box in (focus_box(answer) for answer in answers) if box]
    if len(boxes) * 2 < len(answers):
        return {'verdict': 'UNSURE', 'center': None, 'span': None, 'centerCropCuts': None}
    left, right = min(b[0] for b in boxes), max(b[2] for b in boxes)
    half = CROP_WIDTH / 2
    cuts = left < 0.5 - half - FIT_SLACK or right > 0.5 + half + FIT_SLACK
    if right - left <= CROP_WIDTH + FIT_SLACK:
        center = min(1 - half, max(half, (left + right) / 2))
        return {'verdict': 'CROP', 'center': round(center, 3), 'span': [round(left, 3), round(right, 3)], 'centerCropCuts': cuts}
    return {'verdict': 'WIDE', 'center': None, 'span': [round(left, 3), round(right, 3)], 'centerCropCuts': cuts}


DECIDE = {'objects': decide, 'focus': decide_focus}


class Checker:
    """Mirage loaded once; `check` asks it about each frame and decides."""

    def __init__(self, method='focus'):
        import cactus  # imported here so the rules above work without the model installed
        self.model = cactus.Mirage()
        self.method = method

    def ask(self, frame):
        if self.method == 'focus':
            return self.model.extract(frame, FOCUS_FORM)
        return self.model.describe(frame, sections=['objects', 'text'], fields=['bbox'])

    def check(self, frames):
        started = time.perf_counter()
        answers = [self.ask(frame) for frame in frames]
        result = DECIDE[self.method](answers)
        result['ms'] = round((time.perf_counter() - started) * 1000)
        return result, answers


def serve():
    checker = Checker()
    print(json.dumps({'ready': True}), flush=True)
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get('id')
            frames = request.get('frames')
            if not isinstance(frames, list) or not frames or not all(isinstance(f, str) for f in frames):
                raise ValueError('frames must be a list of file paths')
            result, _ = checker.check(frames)
            print(json.dumps({'id': request_id, 'ok': True, **result}), flush=True)
        except Exception as error:  # one bad request never stops the process
            print(json.dumps({'id': request_id, 'ok': False, 'error': str(error)[:300]}), flush=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--serve']:
        serve()
    elif len(sys.argv) > 1:
        print(json.dumps(Checker().check(sys.argv[1:])[0]))
    else:
        print(__doc__)
        sys.exit(2)
