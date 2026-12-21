"""Find existing insert footage in a recording. Emits source times only."""
import json
import sys

import cv2
import numpy as np


def scan(source, model, offset=0, duration=100, raw=False):
    cv2.setNumThreads(2)
    cap = cv2.VideoCapture(source)
    fps = cap.get(cv2.CAP_PROP_FPS)
    cap.set(cv2.CAP_PROP_POS_MSEC, offset * 1000)
    detector = cv2.FaceDetectorYN.create(model, "", (384, 216), 0.65)
    step = max(1, round(fps / 4))
    spans = []
    start = None
    prev = None
    motion = []
    frame = 0
    while frame < min(100, duration) * fps and cap.grab():
        if frame % step == 0:
            ok, image = cap.retrieve()
            if not ok:
                break
            image = cv2.resize(image, (384, 216))
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            t = offset + frame / fps
            visible = np.mean(gray > 40) > 0.27 and np.std(gray) > 23
            faces = detector.detect(image)[1] if raw or visible else None
            # For raw QA, reject diagram-dominated scenes even when a miniature host is visible.
            usable = (faces is None or max(faces[:, 2]) < 0.065*384) if raw else visible and faces is None
            if usable and start is None:
                start = t
            if usable and prev is not None:
                motion.append(float(np.mean(cv2.absdiff(gray, prev))))
            prev = gray if usable else None
            if not usable and start is not None:
                if t - start >= 1.2:
                    spans.append(dict(start=start, end=t, motion=round(float(np.median(motion)), 2)))
                start, motion = None, []
        frame += 1
    if start is not None and offset + frame / fps - start >= 1.2:
        spans.append(dict(start=start, end=offset + frame / fps, motion=round(float(np.median(motion)), 2)))
    cap.release()
    return spans


if __name__ == "__main__":
    print(json.dumps(scan(sys.argv[1], sys.argv[2], *map(float, sys.argv[3:5]), raw="--raw" in sys.argv)))
