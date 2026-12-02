"""Benchmark the Mirage crop check against hand-labelled cases.

Runs crop_check.Checker (Mirage loaded once, like the worker's warm process) on each case's three frames,
compares its decision with the label in cases.json, and checks the pass bar below. Mirage's raw answers are
saved so the rules can be scored again without the model (--rescore).

Usage:
  python benchmark.py cases.json FRAMES_DIR OUT_DIR          run Mirage, score, write OUT_DIR/report.json
  python benchmark.py cases.json FRAMES_DIR OUT_DIR --rescore score the saved answers again (no model)
Exit code 0 when every pass-bar check holds, 1 otherwise.
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from crop_check import DECIDE  # noqa: E402

# Decided before the first run; changing them after seeing results defeats the benchmark.
PASS_BAR = {
    'minCases': 30,
    'minUsableFrames': 0.98,        # share of frames whose answer has the expected shape
    'maxWarmP90MsPerClip': 3000,    # three frames, model already loaded
    'minCropPrecision': 0.90,       # chosen crops that keep what matters
    'minCropRecall': 0.50,          # croppable clips that actually get a crop (otherwise there is no gain)
    'minFlagPrecision': 0.85,       # "a centre crop cuts something" flags that are right
    'minFlagRecall': 0.80,
}
CENTER_TOLERANCE = 0.03


def percentile(values, share):
    if not values:
        return None
    ordered = sorted(values)
    index = (len(ordered) - 1) * share
    low, high = int(index), min(len(ordered) - 1, int(index) + 1)
    return round(ordered[low] + (ordered[high] - ordered[low]) * (index - low))


def ratio(part, whole):
    return round(part / whole, 3) if whole else None


def score(cases, answers, decide):
    rows, crops, correct_crops, flags, right_flags, bad_truth, caught = [], 0, 0, 0, 0, 0, 0
    frames = usable = 0
    for case in cases:
        answer = answers[case['id']]
        frames += len(answer['detections'])
        try:
            result = decide(answer['detections'])
            usable += len(answer['detections'])
        except ValueError:
            result = {'verdict': 'UNSURE', 'center': None, 'span': None, 'centerCropCuts': None}
        label = case['label']
        ok_range = label.get('center') if label['verdict'] == 'CROP_OK' else None
        cut_truth = ok_range is None or not (ok_range[0] <= 0.5 <= ok_range[1])
        good_crop = None
        if result['verdict'] == 'CROP':
            crops += 1
            good_crop = ok_range is not None and ok_range[0] - CENTER_TOLERANCE <= result['center'] <= ok_range[1] + CENTER_TOLERANCE
            correct_crops += good_crop
        bad_truth += cut_truth
        if result['centerCropCuts']:
            flags += 1
            right_flags += cut_truth
        caught += bool(result['centerCropCuts']) and cut_truth
        rows.append({'id': case['id'], 'label': label['verdict'], 'range': ok_range, 'verdict': result['verdict'],
                     'center': result['center'], 'span': result['span'], 'goodCrop': good_crop,
                     'centerCropCuts': result['centerCropCuts'], 'ms': answer['ms']})
    croppable = sum(1 for c in cases if c['label']['verdict'] == 'CROP_OK')
    latency = [a['ms'] for a in answers.values()]
    metrics = {
        'cases': len(cases), 'croppable': croppable,
        'usableFrames': ratio(usable, frames),
        'warmMsPerClip': {'p50': percentile(latency, 0.5), 'p90': percentile(latency, 0.9), 'p99': percentile(latency, 0.99)},
        'cropsChosen': crops, 'cropPrecision': ratio(correct_crops, crops), 'cropRecall': ratio(correct_crops, croppable),
        'harmfulCrops': crops - correct_crops,
        'flagsRaised': flags, 'flagPrecision': ratio(right_flags, flags), 'flagRecall': ratio(caught, bad_truth),
        # What today's renderer does on these clips, for comparison.
        'baselineLetterbox': {'harmfulCrops': 0, 'cropRecall': 0.0},
        'baselineCentreCrop': {'clipsCut': bad_truth, 'share': ratio(bad_truth, len(cases))},
    }
    checks = {
        'minCases': len(cases) >= PASS_BAR['minCases'],
        'minUsableFrames': (metrics['usableFrames'] or 0) >= PASS_BAR['minUsableFrames'],
        'maxWarmP90MsPerClip': (metrics['warmMsPerClip']['p90'] or 10**9) <= PASS_BAR['maxWarmP90MsPerClip'],
        'minCropPrecision': (metrics['cropPrecision'] or 0) >= PASS_BAR['minCropPrecision'],
        'minCropRecall': (metrics['cropRecall'] or 0) >= PASS_BAR['minCropRecall'],
        'minFlagPrecision': (metrics['flagPrecision'] or 0) >= PASS_BAR['minFlagPrecision'],
        'minFlagRecall': (metrics['flagRecall'] or 0) >= PASS_BAR['minFlagRecall'],
    }
    return rows, metrics, checks


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('cases')
    parser.add_argument('frames')
    parser.add_argument('out')
    parser.add_argument('--rescore', action='store_true')
    parser.add_argument('--method', choices=sorted(DECIDE), default='focus')
    args = parser.parse_args()
    cases = json.load(open(args.cases, encoding='utf8'))['cases']
    if any(not c.get('label') for c in cases):
        sys.exit('Every case needs a label before the benchmark runs.')
    os.makedirs(args.out, exist_ok=True)
    answers_path = os.path.join(args.out, 'answers.json')
    if args.rescore:
        saved = json.load(open(answers_path, encoding='utf8'))
        answers, load_ms, peak_mb = saved['answers'], saved['loadMs'], saved.get('peakMemoryMb')
    else:
        from crop_check import Checker
        started = time.perf_counter()
        checker = Checker(args.method)
        load_ms = round((time.perf_counter() - started) * 1000)
        checker.check([os.path.join(args.frames, f"{cases[0]['id']}_0.jpg")])  # warm-up, not timed
        answers = {}
        for case in cases:
            frames = [os.path.join(args.frames, f"{case['id']}_{k}.jpg") for k in range(3)]
            result, detections = checker.check(frames)
            answers[case['id']] = {'ms': result['ms'], 'detections': detections}
            print(f"{case['id']:<10} {result['verdict']:<6} {result['ms']} ms", flush=True)
        peak_mb = None
        try:
            import psutil
            info = psutil.Process().memory_info()
            peak_mb = round(getattr(info, 'peak_wset', info.rss) / 2**20)
        except ImportError:
            pass
        json.dump({'loadMs': load_ms, 'peakMemoryMb': peak_mb, 'answers': answers}, open(answers_path, 'w', encoding='utf8'))
    rows, metrics, checks = score(cases, answers, DECIDE[args.method])
    metrics['method'] = args.method
    metrics['loadMs'] = load_ms
    metrics['peakMemoryMb'] = peak_mb
    passed = all(checks.values())
    report = {'passed': passed, 'passBar': PASS_BAR, 'checks': checks, 'metrics': metrics, 'cases': rows}
    json.dump(report, open(os.path.join(args.out, 'report.json'), 'w', encoding='utf8'), indent=1)
    print(json.dumps({'passed': passed, 'checks': checks, 'metrics': metrics}, indent=1))
    return 0 if passed else 1


if __name__ == '__main__':
    sys.exit(main())
