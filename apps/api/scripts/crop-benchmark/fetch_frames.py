"""Fetch the frames the crop benchmark runs on.

For each case in cases.json, three still frames are cut from the public recording (at 20%, 50% and 80% of
the case's window) without downloading the video: yt-dlp gives the stream URL and ffmpeg seeks into it.
A labelling sheet per case (the three frames side by side with a line every 10% of the width) is written
next to them, for whoever labels the case.

Usage: python fetch_frames.py cases.json frames/ [--python PATH_TO_PYTHON_WITH_YT_DLP]
"""
import argparse
import json
import os
import subprocess
import sys

FRACTIONS = (0.2, 0.5, 0.8)


def stream_url(python: str, video_id: str) -> str:
    out = subprocess.run(
        [python, '-m', 'yt_dlp', '--ignore-config', '--no-warnings', '--js-runtimes', 'node',
         '-f', 'bv*[height<=720][ext=mp4]/bv*[height<=720]/b[height<=720]', '-g', f'https://www.youtube.com/watch?v={video_id}'],
        capture_output=True, text=True, timeout=120, check=True)
    return out.stdout.strip().splitlines()[0]


def frame_times(case: dict) -> list:
    start, end = float(case['startSec']), float(case['endSec'])
    return [round(start + (end - start) * f, 2) for f in FRACTIONS]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('cases')
    parser.add_argument('out')
    parser.add_argument('--python', default=sys.executable)
    args = parser.parse_args()
    cases = json.load(open(args.cases, encoding='utf8'))['cases']
    os.makedirs(args.out, exist_ok=True)
    urls: dict = {}
    for case in cases:
        names = [os.path.join(args.out, f"{case['id']}_{k}.jpg") for k in range(len(FRACTIONS))]
        if all(os.path.exists(n) for n in names):
            continue
        if case['video'] not in urls:
            urls[case['video']] = stream_url(args.python, case['video'])
        for name, at in zip(names, frame_times(case)):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(at), '-i', urls[case['video']], '-frames:v', '1',
                            '-vf', 'scale=1280:-2', '-q:v', '3', name], check=True, timeout=120)
        tiles = ''.join(f'[{k}:v]scale=480:270,drawgrid=w=48:h=270:color=white@0.45[t{k}];' for k in range(len(names)))
        subprocess.run(['ffmpeg', '-v', 'error', '-y', *sum((['-i', n] for n in names), []), '-filter_complex',
                        tiles + ''.join(f'[t{k}]' for k in range(len(names))) + f'hstack=inputs={len(names)}',
                        '-frames:v', '1', '-q:v', '4', os.path.join(args.out, f"{case['id']}_sheet.jpg")], check=True, timeout=60)
        print('fetched', case['id'], flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
