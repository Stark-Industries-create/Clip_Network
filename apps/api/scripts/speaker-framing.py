"""Return sustained on-screen speaker intervals in clip-relative seconds.

Usage: speaker-framing.py <yunet.onnx> <media> <start> <end> [speaker-turns.json]

With diarized turns ([{"start", "end", "speaker"}] in clip seconds), each voice is matched to the one
face whose mouth moves when that voice speaks, across the whole clip. Shots then follow the turns:
a switch needs a sustained turn, short interjections keep the current shot, rapid crosstalk holds the
wide two-shot, and a voice with no matching face (offscreen narration) keeps the full scene.

Without turns, or when no voice can be matched, the script falls back to per-second correlation of
loudness and mouth motion.

Prints {"shots": [{"start", "end", "center", "path"?}], "faces": [left, right] or [], "extent": [left, right] or null}
("path" is a smoothed [[time, centre], ...] follow of a face that moves during the shot); "faces" are the two people
who speak longest (when voices are matched to faces), else the only two faces seen for most of the clip.
The two-speaker split layout uses them. "extent" is where the outermost faces sit, so an enlarged wide shot keeps
everyone in.
"""
import json
import subprocess
import sys

import numpy as np

RATE = 6
SLOT_TOLERANCE = 0.08
SUSTAINED_TURN = 2.0
MIN_SHOT = 1.5
# Detect at 1280 px wide: in a seated two-shot each face is only ~3.5% of the frame width.
DETECT_WIDTH = 1280
MIN_FACE = 0.025  # of frame width
# A face counts for the two-speaker split when it is seen in this share of samples.
STEADY_FACE = 0.4
MIN_FACE_GAP = 0.15  # of frame width between the two split faces
# Following a face that moves during a close-up: the most a face may move between two samples and still
# count as the same person, how much it must travel over the shot before the frame follows at all (small
# drift is better held still), and how many follow points per second are kept.
FOLLOW_STEP = 0.06
FOLLOW_MIN_TRAVEL = 0.04
FOLLOW_POINTS_PER_SEC = 2
# Reaction shots: a close-up at least this long may cut to the listener for REACTION_SEC when the listener's
# motion rises REACTION_STRENGTH standard deviations above their own usual level, never in the shot's first
# or last REACTION_EDGE seconds and at least REACTION_GAP seconds apart.
REACTION_MIN_SHOT = 8.0
REACTION_SEC = 1.2
REACTION_EDGE = 2.0
REACTION_GAP = 8.0
REACTION_STRENGTH = 1.5
# Samples without the followed face (with other faces visible) before the frame jumps to the new camera angle.
REACQUIRE_SAMPLES = 3


def observe(model, source, start, end, edges=None):
    import cv2

    pcm = subprocess.check_output([
        "ffmpeg", "-v", "error", "-ss", str(start), "-i", source, "-t", str(end-start),
        "-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"
    ], timeout=20)
    audio = np.frombuffer(pcm, dtype=np.float32)
    capture = cv2.VideoCapture(source)
    detector = cv2.FaceDetectorYN.create(model, "", (DETECT_WIDTH, DETECT_WIDTH*9//16), 0.7)
    previous = {}
    observations = []
    # Seek once, then read forward and keep the frame at or after each sample time. Seeking for every
    # sample decoded back from the previous keyframe each time and was the slowest part of a render.
    capture.set(cv2.CAP_PROP_POS_MSEC, start*1000)
    frame_time = None
    for frame_index in range(int((end-start)*RATE)):
        t = frame_index/RATE
        ok = True
        while ok and (frame_time is None or frame_time < start+t - 1e-3):
            ok = capture.grab()
            frame_time = capture.get(cv2.CAP_PROP_POS_MSEC)/1000
        if not ok:
            break
        ok, image = capture.retrieve()
        if not ok:
            break
        height, width = image.shape[:2]
        image = cv2.resize(image, (DETECT_WIDTH, max(1, round(height*DETECT_WIDTH/width))))
        detector.setInputSize((DETECT_WIDTH, image.shape[0]))
        faces = detector.detect(image)[1]
        current, motion, centers = {}, {}, {}
        lefts, rights = [], []
        for face in ([] if faces is None else faces):
            x, y, w, h = face[:4]
            if w < MIN_FACE*DETECT_WIDTH:
                continue
            lefts.append(float(x/DETECT_WIDTH))
            rights.append(float((x+w)/DETECT_WIDTH))
            cx = float((x+w/2)/DETECT_WIDTH)
            # Match spatially adjacent faces between samples.
            key = min(previous, key=lambda k: abs(k-cx), default=cx)
            if abs(key-cx) > SLOT_TOLERANCE:
                key = cx
            mx, my = (face[10:12]+face[12:14])/2
            patch = image[max(0, int(my-h*.10)):int(my+h*.10), max(0, int(mx-w*.20)):int(mx+w*.20)]
            if not patch.size:
                continue
            patch = cv2.resize(cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY), (24, 12)).astype(float)
            patch -= patch.mean()
            current[key] = patch
            centers[key] = cx
            if key in previous:
                motion[key] = float(np.abs(patch-previous[key]).mean())
        samples = audio[int(t*8000):int((t+1/RATE)*8000)]
        level = float(np.sqrt(np.mean(samples**2))) if samples.size else 0
        observations.append((level, motion, centers))
        if edges is not None and lefts:
            edges.append((min(lefts), max(rights)))
        previous = current
    capture.release()
    return observations


def motion_intervals(observations):
    intervals = []
    for i in range(0, len(observations)-RATE+1, RATE):
        group = observations[i:i+RATE]
        levels = np.array([row[0] for row in group])
        if levels.max() < .015 or levels.std() < .003:
            continue
        scores = []
        for key, center in group[-1][2].items():
            values = [row[1].get(key, 0) for row in group]
            if sum(v > 0 for v in values) < 5 or np.std(values) < 1:
                continue
            correlation = np.corrcoef(levels, values)[0, 1]
            if correlation > .45:
                scores.append((correlation, center))
        scores.sort(reverse=True)
        if not scores or (len(scores) > 1 and scores[0][0]-scores[1][0] < .25):
            continue
        center = round(scores[0][1], 2)
        if intervals and intervals[-1]["end"] == i/RATE and abs(intervals[-1]["center"]-center) < SLOT_TOLERANCE:
            intervals[-1]["end"] += 1
        else:
            intervals.append({"start": i/RATE, "end": i/RATE+1, "center": center})
    return [row for row in intervals if row["end"]-row["start"] >= 2]


def face_slots(observations):
    """Group face centres seen across the clip into stable on-screen positions."""
    centres = sorted(c for _, _, centers in observations for c in centers.values())
    slots, group = [], []
    for c in centres:
        if group and c - group[-1] > SLOT_TOLERANCE:
            slots.append(float(np.mean(group)))
            group = []
        group.append(c)
    if group:
        slots.append(float(np.mean(group)))
    return slots


def slot_motion(observations, slots):
    """Per sample, mouth motion for each slot (NaN when that face is not visible)."""
    table = np.full((len(observations), len(slots)), np.nan)
    for i, (_, motion, centers) in enumerate(observations):
        for key, centre in centers.items():
            if key not in motion or not slots:
                continue
            slot = int(np.argmin([abs(centre-s) for s in slots]))
            if abs(slots[slot]-centre) <= SLOT_TOLERANCE:
                table[i, slot] = motion[key]
    return table


def match_voices(observations, turns):
    """Map each diarized voice to the face whose mouth moves during that voice's turns."""
    slots = face_slots(observations)
    if not slots:
        return {}
    table = slot_motion(observations, slots)
    speaking = {}
    for turn in turns:
        lo, hi = int(turn["start"]*RATE), min(len(observations), int(np.ceil(turn["end"]*RATE)))
        speaking.setdefault(turn["speaker"], set()).update(range(max(0, lo), hi))
    candidates = []
    for voice, samples in speaking.items():
        others = set().union(*(s for v, s in speaking.items() if v != voice)) - samples
        own = sorted(samples)
        for slot in range(len(slots)):
            inside = table[own, slot] if own else np.array([])
            visible = inside[~np.isnan(inside)]
            if not own or len(visible) < max(3, 0.5*len(own)):
                continue
            column = table[:, slot]
            spread = np.nanstd(column) + 1e-6
            # Preferred evidence: while this voice speaks, does this mouth move more than the other
            # visible mouths in the same frames? That cancels camera moves and shared body motion.
            rows = table[own]
            shared = rows[(~np.isnan(rows[:, slot])) & ((~np.isnan(rows)).sum(axis=1) >= 2)]
            if len(shared) >= max(3, 0.5*len(own)):
                others_mean = (np.nansum(shared, axis=1) - shared[:, slot]) / ((~np.isnan(shared)).sum(axis=1) - 1)
                candidates.append(((shared[:, slot]-others_mean).mean()/spread, voice, slot))
                continue
            # One face on screen: compare its motion with the times other voices speak.
            outside = table[sorted(others), slot] if others else np.array([])
            outside = outside[~np.isnan(outside)]
            baseline = outside.mean() if outside.size else np.nanmean(column)
            candidates.append(((visible.mean()-baseline)/spread, voice, slot))
    # Labels are scoped per analysis chunk ("c3:S0"), so one person can carry a different label on each
    # side of a chunk boundary. A face is exclusive to one voice within a scope only.
    mapping, used = {}, set()
    for score, voice, slot in sorted(candidates, reverse=True):
        scope = voice.split(":")[0]
        if score < .35 or voice in mapping or (scope, slot) in used:
            continue
        mapping[voice] = round(slots[slot], 2)
        used.add((scope, slot))
    return mapping


def turn_shots(turns, mapping, duration):
    """Follow sustained turns. Interjections keep the shot; crosstalk and offscreen voices go wide."""
    turns = sorted(turns, key=lambda turn: turn["start"])
    starts = [turn["start"] for turn in turns]
    plan = []  # (time, centre, or None for the wide shot)
    current = "unset"
    for turn in turns:
        rapid = sum(1 for s in starts if abs(s-turn["start"]) <= 2) >= 3
        centre = mapping.get(turn["speaker"])
        if rapid:
            target = None
        elif turn["end"]-turn["start"] >= SUSTAINED_TURN or current == "unset":
            target = centre
        else:
            target = current
        if target != current:
            plan.append((max(0.0, turn["start"]), target))
            current = target
    shots = []
    for index, (start, centre) in enumerate(plan):
        end = plan[index+1][0] if index+1 < len(plan) else duration
        if centre is not None and end-start >= MIN_SHOT:
            shots.append({"start": round(start, 2), "end": round(end, 2), "center": centre})
    return shots


def reaction_shots(observations, shots, mapping):
    """Cut briefly to the listener when they visibly react (laugh, nod, start to answer) during a long turn.

    Only in close-ups of REACTION_MIN_SHOT seconds or more, only to a matched face that is on screen at that
    moment, never in the first or last REACTION_EDGE seconds of the shot, at most one per REACTION_GAP
    seconds. A reaction is the listener's strongest mouth and face motion in the shot when it stands well
    above their own usual motion; quiet listening gives no reaction shot.
    """
    slots = face_slots(observations)
    faces = sorted(set(mapping.values()))
    if len(slots) < 2 or len(faces) < 2:
        return shots
    table = slot_motion(observations, slots)
    result = []
    for shot in shots:
        start, end, centre = shot["start"], shot["end"], shot["center"]
        listeners = [face for face in faces if abs(face - centre) > SLOT_TOLERANCE]
        if end - start < REACTION_MIN_SHOT or not listeners:
            result.append(shot)
            continue
        cuts = []
        for listener in listeners:
            slot = int(np.argmin([abs(listener - s) for s in slots]))
            if abs(slots[slot] - listener) > SLOT_TOLERANCE:
                continue
            column = table[int(start*RATE):int(end*RATE), slot]
            if np.sum(~np.isnan(column)) < 0.6*len(column):
                continue
            usual, spread = np.nanmedian(column), np.nanstd(column)
            lo, hi = int(REACTION_EDGE*RATE), len(column) - int((REACTION_EDGE + REACTION_SEC)*RATE)
            for index in sorted(range(max(0, lo), max(0, hi)), key=lambda i: -np.nan_to_num(column[i], nan=-1.0)):
                value = column[index]
                if np.isnan(value) or value < usual + REACTION_STRENGTH*spread or spread < 1e-6:
                    break
                t = round(start + index/RATE, 2)
                if all(abs(t - other) >= REACTION_GAP for other, _ in cuts):
                    cuts.append((t, listener))
        cursor = start
        for t, listener in sorted(cuts):
            result.append({**shot, "start": round(cursor, 2), "end": t})
            result.append({"start": t, "end": round(t + REACTION_SEC, 2), "center": listener, "reaction": True})
            cursor = t + REACTION_SEC
        result.append({**shot, "start": round(cursor, 2), "end": end})
    return result


def steady_faces(observations):
    """The two faces on screen for most of the clip, left to right, for the two-speaker split."""
    slots = face_slots(observations)
    if len(slots) < 2 or not observations:
        return []
    seen = np.zeros(len(slots))
    for _, _, centers in observations:
        for slot in {int(np.argmin([abs(c-s) for s in slots])) for c in centers.values()}:
            seen[slot] += 1
    steady = [slot for slot in range(len(slots)) if seen[slot] >= STEADY_FACE*len(observations)]
    # With more than two people on screen there is no telling which two to show without voices.
    if len(steady) != 2 or abs(slots[steady[0]]-slots[steady[1]]) < MIN_FACE_GAP:
        return []
    return sorted(round(slots[slot], 2) for slot in steady)


def speaking_faces(turns, mapping):
    """The two matched faces that speak longest, left to right, when they are far enough apart."""
    talk = {}
    for turn in turns:
        centre = mapping.get(turn["speaker"])
        if centre is not None:
            talk[centre] = talk.get(centre, 0) + turn["end"]-turn["start"]
    # One person can carry several voice labels across chunks; centres within the slot tolerance are one face.
    merged = []
    for centre, seconds in sorted(talk.items(), key=lambda item: -item[1]):
        if all(abs(centre-other) > SLOT_TOLERANCE for other, _ in merged):
            merged.append((centre, seconds))
    if len(merged) < 2 or abs(merged[0][0]-merged[1][0]) < MIN_FACE_GAP:
        return []
    return sorted([merged[0][0], merged[1][0]])


def follow_paths(observations, shots):
    """Adds a smoothed "path" ([time, centre] points) to close-ups whose face moves during the shot.

    The face is followed sample by sample from the shot's centre, accepting only small steps so the
    frame never drifts onto another person; a one-second moving average removes detector jitter.

    Recordings that are themselves edited from several cameras (most podcasts, many streams) cut to other
    angles, and the person then sits somewhere else in the frame. When no face has been near the followed
    one for REACQUIRE_SAMPLES samples but faces are visible, the camera changed: the frame jumps to the
    face that moves most (the one talking), at once, without gliding across the cut.
    """
    for shot in shots:
        first = int(round(shot["start"]*RATE))
        last = min(len(observations), int(round(shot["end"]*RATE)))
        centre = shot["center"]
        track, jumps, lost = [], [], 0
        for index in range(first, last):
            _, motion, centers = observations[index]
            if centers:
                near = min(centers.values(), key=lambda value: abs(value-centre))
                if abs(near-centre) <= FOLLOW_STEP:
                    centre, lost = near, 0
                else:
                    lost += 1
                    if lost >= REACQUIRE_SAMPLES:
                        key = max(centers, key=lambda k: (motion.get(k, 0.0), -abs(centers[k]-0.5)))
                        centre, lost = centers[key], 0
                        # The new angle started when the face was first lost.
                        back = len(track) - (REACQUIRE_SAMPLES - 1)
                        for j in range(max(0, back), len(track)):
                            track[j] = centre
                        jumps.append(max(0, back))
            else:
                lost += 1
            track.append(centre)
        if len(track) < RATE:
            continue
        # Smooth within each camera angle only, so a cut stays a cut.
        half = RATE//2
        bounds = [0, *sorted(set(jumps)), len(track)]
        smooth = []
        for a, b in zip(bounds, bounds[1:]):
            part = track[a:b]
            smooth += [float(np.mean(part[max(0, j-half):j+half+1])) for j in range(len(part))]
        if max(smooth)-min(smooth) < FOLLOW_MIN_TRAVEL:
            # Still, but not where the voice was matched: another camera angle. Frame where the face is.
            settled = float(np.median(smooth))
            if abs(settled-shot["center"]) > FOLLOW_MIN_TRAVEL:
                shot["center"] = round(settled, 3)
            continue
        step = max(1, RATE//FOLLOW_POINTS_PER_SEC)
        picks = sorted(set(range(0, len(smooth), step)) | {j for jump in jumps for j in (jump-1, jump) if 0 <= j < len(smooth)})
        if picks[-1] != len(smooth)-1:
            picks.append(len(smooth)-1)
        shot["path"] = [[round((first+j)/RATE, 2), round(smooth[j], 3)] for j in picks]
    return shots


def people_extent(edges):
    """Left edge of the leftmost face and right edge of the rightmost one (0-1 of the width), over the samples
    with faces; the outer tenth of samples on each side is ignored, so a face crossing the edge for a moment does
    not count. None when no face was seen."""
    if not edges:
        return None
    return [round(float(np.percentile([e[0] for e in edges], 10)), 3), round(float(np.percentile([e[1] for e in edges], 90)), 3)]


def solo_shots(observations):
    """Use sustained single-camera faces. End a crop on angle changes or two-shots."""
    result, run = [], []
    for i, (_, _, centers) in enumerate(observations + [(0, {}, {})]):
        center = next(iter(centers.values())) if len(centers) == 1 else None
        if run and (center is None or abs(center - run[-1]) > 0.055 or abs(center - run[0]) > 0.082):
            if len(run) >= RATE:
                result.append(dict(start=(i-len(run))/RATE, end=i/RATE,
                                   center=round(float(np.median(run)), 3)))
            run = []
        if center is not None:
            run.append(center)
    return result


def analyze(model, source, start, end, turns=None, solo=False):
    edges = []
    observations = observe(model, source, start, end, edges)
    extent = people_extent(edges)
    if solo:
        return {"shots": solo_shots(observations), "faces": steady_faces(observations), "extent": extent}
    if turns:
        mapping = match_voices(observations, turns)
        if mapping:
            faces = speaking_faces(turns, mapping) or steady_faces(observations)
            shots = reaction_shots(observations, turn_shots(turns, mapping, end-start), mapping)
            return {"shots": follow_paths(observations, shots), "faces": faces, "extent": extent}
    return {"shots": follow_paths(observations, motion_intervals(observations)), "faces": steady_faces(observations), "extent": extent}


if __name__ == "__main__":
    speaker_turns = None
    solo = '--solo' in sys.argv[5:]
    if len(sys.argv) > 5 and not solo:
        with open(sys.argv[5], encoding="utf8") as handle:
            speaker_turns = json.load(handle)
    print(json.dumps(analyze(sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), speaker_turns, solo)))
