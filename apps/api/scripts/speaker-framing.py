"""Return sustained on-screen speaker intervals in clip-relative seconds.

Usage: speaker-framing.py <yunet.onnx> <media> <start> <end> [speaker-turns.json]

With diarized turns ([{"start", "end", "speaker"}] in clip seconds), each voice is matched to the one
face whose mouth moves when that voice speaks, across the whole clip. Shots then follow the turns:
a switch needs a sustained turn, short interjections keep the current shot, rapid crosstalk holds the
wide two-shot, and a voice with no matching face (offscreen narration) keeps the full scene.

Without turns, or when no voice can be matched, the script falls back to per-second correlation of
loudness and mouth motion.

The rest of the clip is framed by who is in the picture (fill_shots), so a wide shot is not a strip between
blurred bands: one person or a close group fills the frame, two people far apart are stacked.

Prints {"shots": [{"start", "end", "center", "path"?, "with"?, "cut"?}], "faces": [left, right] or [], "extent": [left, right] or null,
"webcam": {"x", "y", "width", "height"} or null, "people": true or false}
("path" is a smoothed [[time, centre], ...] follow of a face that moves during the shot; "with" is the second
person of a stacked shot, right of "center"; "cut" means the recording itself cuts there); "faces" are the two people
who speak longest (when voices are matched to faces), else the only two faces seen for most of the clip.
The two-speaker split layout uses them. "extent" is where the outermost faces sit, so an enlarged wide shot keeps
everyone in. "webcam" is a streamer's camera laid over a game or a screen, in pixels of the picture fitted to
1920x1080; "people" says whether people are what the picture shows, whatever the sound suggested.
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
# Cuts in the recording itself: the change between two frames as a share of the picture's brightness (a dark studio
# changes little in absolute terms), and how much more than the usual change around it. A shot that starts or ends this close to one is moved onto it.
CUT_CHANGE = 0.18
CUT_CONTRAST = 3.0
CUT_SNAP = 0.4
# Framing by who is in the picture: a person counts when seen in this share of a stretch and when their face is at
# least this share of the largest one; two people are stacked for at least STACK_SEC; shorter stretches keep the
# framing next to them when that person is still there.
SEEN_SHARE = 0.4
MAIN_FACE = 0.55
STACK_SEC = 1.5
# A group is held in one still crop only while nobody in it travels further than this (of the frame's width).
GROUP_TRAVEL = 0.08
# Two people are stacked only this far apart (each half shows 0.42 of a 16:9 picture: nearer, and both would be in
# both halves) and while neither walks out of their half.
STACK_GAP = 0.26
STACK_TRAVEL = 0.16
# A streamer's webcam: one small face that stays in its place at a side of the picture, low down (a filmed person's
# face is never there for long), or high up inside a box whose edges never move. Shares of the frame.
WEBCAM_SEEN = 0.5
WEBCAM_SIDE = 0.31
WEBCAM_LOW = 0.58
WEBCAM_HIGH = 0.3
WEBCAM_FACE = 0.12
WEBCAM_REACH = 0.1
# The still edges of a webcam box: the least step in brightness (of 255), the share of the edge that has it, and how
# much of it may go on past the corner (a door frame or a table goes on, a box ends).
BOX_STEP = 5
BOX_SOLID = 0.6
BOX_PAST = 0.5
# People are what the picture shows when a face at least this wide is seen in this share of samples.
PEOPLE_FACE = 0.045
PEOPLE_SEEN = 0.4


def camera_cuts(source, start, end):
    """Times (from `start`) where the recording cuts to another picture, to the frame."""
    width, height = 64, 36
    try:
        rate = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate",
                               "-of", "csv=p=0", source], capture_output=True, text=True, timeout=10).stdout.strip().split("/")
        fps = min(30.0, float(rate[0])/float(rate[1] if len(rate) > 1 else 1))
        raw = subprocess.check_output(["ffmpeg", "-v", "error", "-threads", "2", "-ss", str(start), "-i", source, "-t", str(end-start),
                                       "-an", "-vf", f"fps={fps},scale={width}:{height}:flags=area,format=gray", "-f", "rawvideo", "-"], timeout=30)
    except (subprocess.SubprocessError, ValueError, ZeroDivisionError, IndexError):
        return []
    frames = np.frombuffer(raw[:len(raw)//(width*height)*(width*height)], dtype=np.uint8).reshape(-1, height, width).astype(np.int16)
    if len(frames) < 2:
        return []
    level = frames.mean(axis=(1, 2))
    return find_cuts(np.abs(np.diff(frames, axis=0)).mean(axis=(1, 2)), (level[1:]+level[:-1])/2, fps)


def find_cuts(change, level, fps):
    cuts = []
    for i, value in enumerate(change):
        around = np.concatenate([change[max(0, i-6):i], change[i+1:i+7]])
        if value >= CUT_CHANGE*(level[i]+8) and value >= CUT_CONTRAST*((np.median(around) if around.size else 0)+0.3) and value >= around.max(initial=0):
            cuts.append(round((i+1)/fps, 3))
    return cuts


def observe(model, source, start, end, edges=None, sizes=None, boxes=None, stills=None):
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
        current, motion, centers, widths = {}, {}, {}, {}
        lefts, rights = [], []
        if boxes is not None:
            boxes.append([tuple(float(v) for v in (f[0]/DETECT_WIDTH, f[1]/image.shape[0], f[2]/DETECT_WIDTH, f[3]/image.shape[0]))
                          for f in ([] if faces is None else faces) if f[2] >= MIN_FACE*DETECT_WIDTH])
        if stills is not None and frame_index % RATE == 0:
            stills.append(cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (640, 360), interpolation=cv2.INTER_AREA))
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
            widths[key] = float(w/DETECT_WIDTH)
            if key in previous:
                motion[key] = float(np.abs(patch-previous[key]).mean())
        samples = audio[int(t*8000):int((t+1/RATE)*8000)]
        level = float(np.sqrt(np.mean(samples**2))) if samples.size else 0
        observations.append((level, motion, centers))
        if sizes is not None:
            sizes.append((widths, width/height))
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


def people_in(observations, sizes, first, last):
    """Who is in the picture between two samples: [{"center", "width", "motion", "at"}], left to right, without faces
    that pass by or stand far behind."""
    tracks = []
    for index in range(first, last):
        _, motion, centers = observations[index]
        used = set()
        for key, centre in sorted(centers.items(), key=lambda item: item[1]):
            free = [t for t in range(len(tracks)) if t not in used and abs(tracks[t]["last"]-centre) <= SLOT_TOLERANCE]
            if free:
                track = min(free, key=lambda t: abs(tracks[t]["last"]-centre))
            else:
                tracks.append({"points": [], "widths": [], "motion": []})
                track = len(tracks)-1
            used.add(track)
            tracks[track]["last"] = centre
            tracks[track]["points"].append(centre)
            tracks[track]["widths"].append(sizes[index][0].get(key, 0.05) if index < len(sizes) else 0.05)
            tracks[track]["motion"].append(motion.get(key, 0.0))
    if not tracks:
        return []
    seen = sum(1 for index in range(first, last) if observations[index][2])
    steady = [t for t in tracks if len(t["points"]) >= SEEN_SHARE*seen] or [max(tracks, key=lambda t: len(t["points"]))]
    largest = max(float(np.median(t["widths"])) for t in steady)
    return sorted(({"center": float(np.median(t["points"])), "width": float(np.median(t["widths"])),
                    "motion": float(np.mean(t["motion"])), "at": t["points"][0],
                    "travel": float(np.percentile(t["points"], 95)-np.percentile(t["points"], 5))}
                   for t in steady if np.median(t["widths"]) >= MAIN_FACE*largest), key=lambda person: person["center"])


def frame_people(people, seconds, crop):
    """The framing for these people: one, a group that fits in the crop, two stacked, or the group with the largest faces."""
    def group(members):
        if len(members) > 1 and max(p["travel"] for p in members) > GROUP_TRAVEL:
            return None
        low, high = min(p["center"]-p["width"]/2 for p in members), max(p["center"]+p["width"]/2 for p in members)
        return (low+high)/2 if high-low <= crop*0.94 else None

    if len(people) == 1:
        return {"center": round(people[0]["at"], 3)}
    together = group(people)
    if together is not None:
        return {"center": round(together, 3), "still": True}
    if len(people) == 2 and seconds >= STACK_SEC and people[1]["center"]-people[0]["center"] >= STACK_GAP and crop < 0.4 \
            and max(p["travel"] for p in people) <= STACK_TRAVEL:
        return {"center": round(people[0]["center"], 3), "with": round(people[1]["center"], 3)}
    best = None
    for first in range(len(people)):
        for last in range(first, len(people)):
            members = people[first:last+1]
            middle = group(members)
            if middle is None:
                continue
            # Larger faces first, then the one talking, then the middle of the picture.
            score = (round(sum(p["width"] for p in members), 2), max(p["motion"] for p in members), -abs(middle-0.5))
            if best is None or score > best[0]:
                best = (score, members, middle)
    if best is None:
        return {"center": round(max(people, key=lambda p: p["width"])["at"], 3)}
    return {"center": round(best[1][0]["at"], 3)} if len(best[1]) == 1 else {"center": round(best[2], 3), "still": True}


def snap_shots(shots, cuts):
    """Moves shot ends onto the recording's own cuts, so the framing changes with the picture."""
    def snap(time):
        near = min(cuts, key=lambda cut: abs(cut-time), default=None)
        return near if near is not None and abs(near-time) <= CUT_SNAP else time

    moved = [{**shot, "start": snap(shot["start"]), "end": snap(shot["end"])} for shot in shots]
    return [shot for shot in moved if shot["end"]-shot["start"] >= 0.3]


def fill_shots(observations, sizes, shots, cuts, duration):
    """Frames what the speaker shots leave open by who is in the picture. Changes only at the recording's cuts.

    A stretch without a face stays wide when speakers were followed elsewhere (a screen or footage is being shown);
    with no speaker to follow at all it is cut from the middle. No face in the whole clip: nothing is framed.
    """
    if not any(centers for _, _, centers in observations):
        return shots
    shots = sorted(snap_shots(shots, cuts), key=lambda shot: shot["start"])
    followed = bool(shots)
    crop = (9/16)/(sizes[0][1] if sizes else 16/9)
    stretches, cursor = [], 0.0
    for start, end in [(shot["start"], shot["end"]) for shot in shots]+[(duration, duration)]:
        if start-cursor > 0.02:
            points = [cursor, *[cut for cut in cuts if cursor+0.1 < cut < start-0.1], start]
            stretches += list(zip(points, points[1:]))
        cursor = max(cursor, end)
    filled = list(shots)
    for start, end in stretches:
        first = min(len(observations)-1, int(np.ceil(start*RATE-1e-6)))
        last = max(first+1, min(len(observations), int(np.ceil(end*RATE-1e-6))))
        people = people_in(observations, sizes, first, last)
        if end-start < STACK_SEC:
            # Too short for a framing of its own when the one beside it still holds.
            def holds(shot):
                return not people or any(abs(person["center"]-shot["center"]) <= SLOT_TOLERANCE for person in people)
            before = next((s for s in filled if abs(s["end"]-start) < 0.02 and "with" not in s), None)
            after = next((s for s in filled if abs(s["start"]-end) < 0.02 and "with" not in s), None)
            if before and start not in cuts and holds(before):
                before["end"] = end
                continue
            if after and end not in cuts and holds(after):
                after["start"] = start
                continue
        if people:
            filled.append({"start": start, "end": end, **frame_people(people, end-start, crop)})
        elif not followed or end-start < STACK_SEC:
            filled.append({"start": start, "end": end, "center": 0.5, "still": True})
    filled.sort(key=lambda shot: shot["start"])
    for shot in filled:
        if any(abs(shot["start"]-cut) < 0.02 for cut in cuts):
            shot["cut"] = True
        shot["start"], shot["end"] = round(shot["start"], 3), round(shot["end"], 3)
    return filled


def follow_paths(observations, shots, cuts=(), sizes=None):
    """Adds a smoothed "path" ([time, centre] points) to close-ups whose face moves during the shot.

    The face is followed sample by sample from the shot's centre, accepting only small steps (from where it is
    heading, so a fast pan does not lose it) so the frame never drifts onto another person; a one-second moving average removes detector jitter.

    Recordings that are themselves edited from several cameras (most podcasts, many streams) cut to other
    angles, and the person then sits somewhere else in the frame. When no face has been near the followed
    one for REACQUIRE_SAMPLES samples but faces are visible, the camera changed: the frame jumps to the
    face that moves most (the one talking), at once, without gliding across the cut. When `sizes` are given,
    faces far behind are never taken, and without a cut nearby the nearest one is.
    """
    for shot in shots:
        # A stacked pair, a group and an empty picture hold still.
        if shot.pop("still", False) or "with" in shot:
            continue
        first = int(round(shot["start"]*RATE))
        last = min(len(observations), int(round(shot["end"]*RATE)))
        centre = shot["center"]
        track, jumps, lost, speed = [], [], 0, 0.0
        for index in range(first, last):
            _, motion, centers = observations[index]
            if centers:
                near = min(centers.values(), key=lambda value: abs(value-centre-speed))
                if min(abs(near-centre), abs(near-centre-speed)) <= FOLLOW_STEP:
                    centre, lost, speed = near, 0, near-centre
                else:
                    lost, speed = lost+1, 0.0
                    at_cut = any(0 <= index/RATE-cut <= 2*CUT_SNAP for cut in cuts)
                    # Without a cut, a new person in a shot's last second is not worth a jump.
                    if lost >= REACQUIRE_SAMPLES and (at_cut or not sizes or last-index >= RATE):
                        width = sizes[index][0] if sizes else {}
                        largest = max((width.get(k, 0.0) for k in centers), default=0.0)
                        main = [k for k in centers if width.get(k, 0.0) >= MAIN_FACE*largest]
                        if sizes and not at_cut:
                            key = min(main, key=lambda k: abs(centers[k]-centre))
                        else:
                            key = max(main, key=lambda k: (motion.get(k, 0.0), -abs(centers[k]-0.5)))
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
        times = {j: (first+j)/RATE for j in picks}
        for jump in jumps:
            # The jump lands on the recording's cut, not on the next sample after it.
            near = min(cuts, key=lambda cut: abs(cut-times.get(jump, -9)), default=None)
            if near is not None and jump in times and jump-1 in times and abs(near-times[jump]) <= CUT_SNAP:
                times[jump-1], times[jump] = near-0.004, near
        points = []
        for j in picks:
            time = round(min(shot["end"], max(shot["start"], times[j])), 3)
            # Points a moved jump passed over are dropped.
            if (not points or time > points[-1][0]) and not any(
                    (j < jump-1 and time >= times.get(jump-1, 1e9)) or (j > jump and time <= times.get(jump, -1)) for jump in jumps):
                points.append([time, round(smooth[j], 3)])
        if len(points) >= 2:
            shot["path"] = points
    return shots


def people_extent(edges):
    """Left edge of the leftmost face and right edge of the rightmost one (0-1 of the width), over the samples
    with faces; the outer tenth of samples on each side is ignored, so a face crossing the edge for a moment does
    not count. None when no face was seen."""
    if not edges:
        return None
    return [round(float(np.percentile([e[0] for e in edges], 10)), 3), round(float(np.percentile([e[1] for e in edges], 90)), 3)]


def steady_side_face(boxes):
    """The face that keeps its place at a side of the picture: its median (x, y, width, height), or None."""
    tracks = []
    for index, found in enumerate(boxes):
        for x, y, w, h in found:
            cx, cy = x+w/2, y+h/2
            if WEBCAM_SIDE < cx < 1-WEBCAM_SIDE or w > WEBCAM_FACE:
                continue
            near = [t for t in tracks if t[-1][0] != index
                    and abs(np.median([p[1] for p in t])-cx) <= WEBCAM_REACH and abs(np.median([p[2] for p in t])-cy) <= WEBCAM_REACH]
            if near:
                max(near, key=len).append((index, cx, cy, w, h))
            else:
                tracks.append([(index, cx, cy, w, h)])
    tracks = [t for t in tracks if len(t) >= WEBCAM_SEEN*len(boxes)]
    placed = [tuple(float(np.median([p[i] for p in t])) for i in range(1, 5)) for t in tracks]
    # The one nearest a corner: a reaction stream also shows the faces of the video being watched.
    return max(placed, key=lambda f: abs(f[0]-0.5)*2+abs(f[1]-0.5)*2, default=None)


def webcam_box(face, stills):
    """The still edges round a webcam on its inner side and above or below it: (inner x, inner y), each None when the
    webcam has no such edge (a cut-out streamer)."""
    if len(stills) < 3:
        return None, None
    frames = np.stack([still.astype(np.float32) for still in stills])
    height, width = frames.shape[1:]
    across = np.abs(np.median(np.diff(frames, axis=2), axis=0))
    down = np.abs(np.median(np.diff(frames, axis=1), axis=0))
    cx, cy, w, h = face[0]*width, face[1]*height, face[2]*width, face[3]*height
    left, top = cx < width/2, cy < height/2

    def edge(grid, near, far, start, end, past):
        """The strongest straight line between two offsets that runs from start to end and stops soon after."""
        best = None
        for at in range(int(max(0, near)), int(min(grid.shape[1], far))):
            line = grid[:, max(0, at-1):at+2].max(axis=1)
            solid = float((line[start:end] >= BOX_STEP).mean()) if end > start else 0.0
            beyond = float((line[past] >= BOX_STEP).mean()) if past.stop > past.start else 0.0
            if solid >= BOX_SOLID and beyond <= BOX_PAST*solid and (best is None or solid > best[0]):
                best = (solid, at)
        return best and best[1]

    rows = (int(max(0, cy-0.6*h)), int(min(height, cy+0.6*h)))
    beyond_rows = slice(int(min(height, cy+3.2*h)), int(min(height, cy+5.2*h))) if top else slice(int(max(0, cy-5.2*h)), int(max(0, cy-3.2*h)))
    x = edge(across, cx+0.6*w, cx+4*w, *rows, beyond_rows) if left else edge(across, cx-4*w, cx-0.6*w, *rows, beyond_rows)
    columns = (int(max(0, cx-0.8*w)), int(min(width, cx+0.8*w)))
    beyond_columns = slice(int(min(width, cx+4.2*w)), int(min(width, cx+6.2*w))) if left else slice(int(max(0, cx-6.2*w)), int(max(0, cx-4.2*w)))
    y = edge(down.T, cy+0.6*h, cy+3*h, *columns, beyond_columns) if top else edge(down.T, cy-3*h, cy-0.6*h, *columns, beyond_columns)
    return None if x is None else (x+1)/width, None if y is None else (y+1)/height


def find_webcam(boxes, stills, aspect):
    """The streamer's webcam in the picture, cut to the shape of its panel in the split, or None."""
    face = steady_side_face(boxes)
    if face is None or not (face[1] >= WEBCAM_LOW or face[1] <= WEBCAM_HIGH):
        return None
    inner_x, inner_y = webcam_box(face, stills)
    # High up, only a box tells a webcam from somebody standing at the side of a wide shot.
    if face[1] <= WEBCAM_HIGH and (inner_x is None or inner_y is None):
        return None
    wide, high = (1920, round(1920/aspect)) if aspect >= 16/9 else (round(1080*aspect), 1080)
    cx, cy, fw, fh = face[0]*wide, face[1]*high, face[2]*wide, face[3]*high
    left, right, top, bottom = 0.0, float(wide), 0.0, float(high)
    if inner_x is not None:
        left, right = (left, inner_x*wide-2) if face[0] < 0.5 else (inner_x*wide+2, right)
    if inner_y is not None:
        top, bottom = (top, inner_y*high-2) if face[1] < 0.5 else (inner_y*high+2, bottom)
    shape = 1080/768
    # A cut-out streamer has the game round them, so less is kept beside them than inside a box.
    room = (3.4, 2.6) if inner_x is None and inner_y is None else (4.2, 3.6)
    width = min(640, max(260, fw*room[0], fh*room[1]), right-left, (bottom-top)*shape)
    height = width/shape
    if width < 1.5*fw or height < 1.2*fh:
        return None
    x = min(right-width, max(left, cx-width/2))+(1920-wide)/2
    y = min(bottom-height, max(top, cy-height*0.44))+(1080-high)/2
    return {"x": int(x), "y": int(y), "width": int(width)//2*2, "height": int(height)//2*2}


def shows_people(boxes):
    """Whether people are what the picture shows: a face of some size in a good share of the samples."""
    large = sum(1 for found in boxes if any(w >= PEOPLE_FACE for _, _, w, _ in found))
    return bool(boxes) and large >= PEOPLE_SEEN*len(boxes)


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
    edges, sizes, boxes, stills = [], [], [], []
    observations = observe(model, source, start, end, edges, sizes, boxes, stills)
    extent = people_extent(edges)
    webcam = find_webcam(boxes, stills, sizes[0][1] if sizes else 16/9)
    # A webcam is not the picture: what it is laid over is.
    seen = {"webcam": webcam, "people": webcam is None and shows_people(boxes)}
    if solo:
        return {"shots": solo_shots(observations), "faces": steady_faces(observations), "extent": extent, **seen}
    faces, shots = steady_faces(observations), None
    if turns:
        mapping = match_voices(observations, turns)
        if mapping:
            faces = speaking_faces(turns, mapping) or faces
            shots = reaction_shots(observations, turn_shots(turns, mapping, end-start), mapping)
    if shots is None:
        shots = motion_intervals(observations)
    cuts = camera_cuts(source, start, end)
    shots = fill_shots(observations, sizes, shots, cuts, end-start)
    return {"shots": follow_paths(observations, shots, cuts, sizes), "faces": faces, "extent": extent, **seen}


if __name__ == "__main__":
    speaker_turns = None
    solo = '--solo' in sys.argv[5:]
    if len(sys.argv) > 5 and not solo:
        with open(sys.argv[5], encoding="utf8") as handle:
            speaker_turns = json.load(handle)
    print(json.dumps(analyze(sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), speaker_turns, solo)))
