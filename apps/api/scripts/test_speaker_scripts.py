"""Unit tests for diarization clustering and speaker-led framing.

Run: python -m unittest discover -s apps/api/scripts -p "test_*.py"   (needs NumPy only)
"""
import importlib.util
import pathlib
import unittest

import numpy as np

HERE = pathlib.Path(__file__).parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


framing = load("speaker_framing", "speaker-framing.py")
diarize = load("diarize", "diarize.py")

TURNS = [
    {"start": 0, "end": 5, "speaker": "c0:S0"},
    {"start": 5, "end": 9, "speaker": "c0:S1"},
    {"start": 9, "end": 9.8, "speaker": "c0:S0"},  # interjection
    {"start": 9.8, "end": 14, "speaker": "c0:S1"},
    {"start": 14, "end": 14.8, "speaker": "c0:S0"},  # crosstalk begins
    {"start": 14.8, "end": 15.6, "speaker": "c0:S1"},
    {"start": 15.6, "end": 16.4, "speaker": "c0:S0"},
    {"start": 16.4, "end": 17, "speaker": "c0:S1"},
    {"start": 17, "end": 22, "speaker": "c0:S2"},  # offscreen narrator
]


def synthetic_observations(duration=22):
    """Two faces at x=0.3 and x=0.7. Each mouth moves only while its own voice speaks."""
    rows = []
    for i in range(int(duration * framing.RATE)):
        t = i / framing.RATE
        voice = next((turn["speaker"] for turn in TURNS if turn["start"] <= t < turn["end"]), None)
        motion = {0.3: 9.0 if voice == "c0:S0" else 1.0, 0.7: 9.0 if voice == "c0:S1" else 1.0}
        rows.append((0.1, motion, {0.3: 0.3, 0.7: 0.7}))
    return rows


class SpeakerFramingTest(unittest.TestCase):
    def test_matches_each_voice_to_its_face_and_leaves_the_narrator_wide(self):
        mapping = framing.match_voices(synthetic_observations(), TURNS)
        self.assertEqual(mapping, {"c0:S0": 0.3, "c0:S1": 0.7})

    def test_switches_only_on_sustained_turns_and_holds_wide_for_crosstalk(self):
        shots = framing.turn_shots(TURNS, {"c0:S0": 0.3, "c0:S1": 0.7}, 22)
        self.assertEqual(shots, [
            {"start": 0, "end": 5, "center": 0.3},
            {"start": 5, "end": 14, "center": 0.7},  # the 0.8 s interjection does not cut away
        ])

    def test_unmatched_voices_keep_the_full_scene(self):
        self.assertEqual(framing.turn_shots(TURNS[-1:], {}, 22), [])

    def test_cuts_to_the_listener_once_when_they_react_during_a_long_turn(self):
        rate = framing.RATE
        rows = []
        for i in range(12 * rate):
            t = i / rate
            # Speaker at 0.3 talks for 12 s; the listener at 0.7 is calm except a laugh at 6.0-6.5 s.
            listener = 12.0 if 6.0 <= t < 6.5 else 1.0 + 0.1 * (i % 3)
            rows.append((0.1, {0.3: 9.0, 0.7: listener}, {0.3: 0.3, 0.7: 0.7}))
        shots = framing.reaction_shots(rows, [{"start": 0, "end": 12, "center": 0.3}], {"c0:S0": 0.3, "c0:S1": 0.7})
        self.assertEqual([(s["start"], s["end"], s["center"], s.get("reaction", False)) for s in shots], [
            (0, 6.0, 0.3, False), (6.0, 7.2, 0.7, True), (7.2, 12, 0.3, False),
        ])

    def test_quiet_listening_and_short_turns_get_no_reaction_shot(self):
        rate = framing.RATE
        calm = [(0.1, {0.3: 9.0, 0.7: 1.0}, {0.3: 0.3, 0.7: 0.7}) for _ in range(12 * rate)]
        mapping = {"c0:S0": 0.3, "c0:S1": 0.7}
        self.assertEqual(len(framing.reaction_shots(calm, [{"start": 0, "end": 12, "center": 0.3}], mapping)), 1)
        self.assertEqual(len(framing.reaction_shots(calm, [{"start": 0, "end": 6, "center": 0.3}], mapping)), 1)

    def test_follows_the_speaker_to_another_camera_angle_at_once(self):
        rate = framing.RATE
        # A two-shot (speaker at 0.7) for 3 s, then the recording cuts to her close-up (face at 0.5).
        rows = [(0.1, {0.7: 5.0, 0.3: 1.0}, {0.3: 0.3, 0.7: 0.7}) for _ in range(3 * rate)]
        rows += [(0.1, {0.5: 5.0}, {0.5: 0.5}) for _ in range(3 * rate)]
        shot = framing.follow_paths(rows, [{"start": 0, "end": 6, "center": 0.7}])[0]
        path = shot["path"]
        before = [c for t, c in path if t < 3.0]
        after = [c for t, c in path if t >= 3.0]
        self.assertTrue(all(abs(c - 0.7) < 0.01 for c in before))
        self.assertTrue(all(abs(c - 0.5) < 0.01 for c in after))
        # The move happens within one sample: a cut, not a glide across the frame.
        last_before = max(t for t, _ in path if t < 3.0)
        first_after = min(t for t, _ in path if t >= 3.0)
        self.assertLessEqual(first_after - last_before, 1 / rate + 0.01)

    def test_a_still_face_at_another_angle_is_framed_where_it_is(self):
        # The voice was matched to a face at 0.73 in the wide shot; this part shows the same person still at 0.52.
        rows = [(0.1, {0.52: 5.0}, {0.52: 0.52}) for _ in range(4 * framing.RATE)]
        shot = framing.follow_paths(rows, [{"start": 0, "end": 4, "center": 0.73}])[0]
        self.assertAlmostEqual(shot["center"], 0.52, places=2)
        self.assertNotIn("path", shot)


class DiarizeClusteringTest(unittest.TestCase):
    def test_two_voices_split_and_one_voice_stays_whole(self):
        rng = np.random.default_rng(7)
        a, b = rng.normal(size=40), rng.normal(size=40)

        def unit(v):
            return v / np.linalg.norm(v)

        absolute = [unit(v + rng.normal(scale=0.05, size=40)) for v in [a, b, a, b, a]]
        centre = np.mean(absolute, axis=0)
        centred = [unit(v - centre) for v in absolute]
        self.assertEqual(diarize.assign(centred, absolute, 1.0), ["S0", "S1", "S0", "S1", "S0"])

        monologue = [unit(a + rng.normal(scale=0.05, size=40)) for _ in range(5)]
        centre = np.mean(monologue, axis=0)
        centred = [unit(v - centre) for v in monologue]
        self.assertEqual(set(diarize.assign(centred, monologue, 1.0)), {"S0"})

    def test_fills_unlabelled_cues_only_between_matching_neighbours(self):
        self.assertEqual(diarize.smooth(["S0", None, "S0", None, "S1"]), ["S0", "S0", "S0", None, "S1"])



def scene(seconds, faces):
    """Samples and face widths for people who stay put: faces is [(centre, width), ...]."""
    count = int(seconds*framing.RATE)
    rows = [(-20, {k: 0.1 for k in range(len(faces))}, {k: c for k, (c, _) in enumerate(faces)}) for _ in range(count)]
    return rows, [({k: w for k, (_, w) in enumerate(faces)}, 16/9) for _ in range(count)]


class FillTests(unittest.TestCase):
    def fill(self, seconds, faces, shots=(), cuts=()):
        rows, sizes = scene(seconds, faces)
        return framing.fill_shots(rows, sizes, [dict(s) for s in shots], list(cuts), seconds)

    def test_one_person_or_a_close_group_fills_the_frame(self):
        self.assertEqual([s["center"] for s in self.fill(4, [(0.7, 0.1)])], [0.7])
        self.assertEqual([s["center"] for s in self.fill(4, [(0.45, 0.08), (0.6, 0.08)])], [0.525])

    def test_two_people_far_apart_are_stacked_unless_the_stretch_is_short(self):
        shot = self.fill(4, [(0.3, 0.1), (0.7, 0.1)])[0]
        self.assertEqual((shot["center"], shot["with"]), (0.3, 0.7))
        self.assertNotIn("with", self.fill(1, [(0.3, 0.1), (0.7, 0.1)])[0])

    def test_follows_the_larger_person_of_a_group_that_moves(self):
        rows, sizes = scene(4, [(0.4, 0.09), (0.55, 0.06)])
        rows = [(level, motion, {0: 0.4+i*0.012, 1: 0.55+i*0.012}) for i, (level, motion, _) in enumerate(rows)]
        shots = framing.follow_paths(rows, framing.fill_shots(rows, sizes, [], [], 4), [], sizes)
        self.assertEqual(len(shots), 1)
        self.assertAlmostEqual(shots[0]["path"][0][1], 0.4, delta=0.03)
        self.assertAlmostEqual(shots[0]["path"][-1][1], 0.676, delta=0.03)

    def test_leaves_out_people_far_behind(self):
        self.assertEqual([s["center"] for s in self.fill(4, [(0.3, 0.2), (0.8, 0.05)])], [0.3])

    def test_a_short_gap_keeps_the_framing_beside_it(self):
        shots = [{"start": 0, "end": 3, "center": 0.3}, {"start": 3.8, "end": 6, "center": 0.7}]
        filled = self.fill(6, [(0.3, 0.1), (0.7, 0.1)], shots)
        self.assertEqual([(s["start"], s["end"], s["center"]) for s in filled], [(0, 3.8, 0.3), (3.8, 6, 0.7)])

    def test_nobody_in_the_picture_stays_wide_beside_followed_speakers(self):
        rows, sizes = scene(3, [(0.3, 0.1)])
        rows += [(-20, {}, {})]*(3*framing.RATE)
        sizes += [({}, 16/9)]*(3*framing.RATE)
        shots = framing.fill_shots(rows, sizes, [{"start": 0, "end": 3, "center": 0.3}], [3.0], 6)
        self.assertEqual([(s["start"], s["end"]) for s in shots], [(0, 3)])
        self.assertEqual(framing.fill_shots([(-20, {}, {})]*12, [], [], [], 2), [])

    def test_changes_land_on_the_recordings_own_cuts(self):
        filled = self.fill(6, [(0.5, 0.1)], [{"start": 0, "end": 3.2, "center": 0.5}], [3.0])
        self.assertEqual([(s["start"], s["end"], s.get("cut", False)) for s in filled], [(0, 3.0, False), (3.0, 6, True)])

    def test_keeps_the_same_person_through_a_fast_pan(self):
        # The person drifts, then the camera swings; someone smaller stands behind, someone else walks in on the left.
        person = [0.40, 0.40, 0.42, 0.45, 0.50, 0.56, 0.63, 0.69, 0.72, 0.72, 0.72, 0.72]
        rows = [(-20, {0: 0.1, 1: 0.9, 2: 0.5}, {0: c, 1: c+0.15, **({2: 0.39} if i > 6 else {})}) for i, c in enumerate(person)]
        sizes = [({0: 0.08, 1: 0.04, 2: 0.06}, 16/9)]*len(rows)
        shot = framing.follow_paths(rows, [{"start": 0, "end": 2, "center": 0.4}], [], sizes)[0]
        values = [c for _, c in shot["path"]]
        self.assertEqual(values, sorted(values))
        self.assertGreater(values[-1], 0.7)
        self.assertLess(values[-1], 0.73)

    def test_finds_cuts_in_bright_and_dark_pictures_but_not_movement(self):
        change = np.full(50, 1.0)
        change[20] = 12
        self.assertEqual(framing.find_cuts(change, np.full(50, 8.0), 25), [0.84])
        change[20] = 45
        self.assertEqual(framing.find_cuts(change, np.full(50, 120.0), 25), [0.84])
        self.assertEqual(framing.find_cuts(np.full(50, 25.0), np.full(50, 30.0), 25), [])


class Webcam(unittest.TestCase):
    """A face is (x, y, width, height) in shares of the frame, one list per sample."""

    def stills(self, box=None, table=False):
        rows = []
        noise = np.random.default_rng(1)
        for _ in range(12):
            still = noise.integers(60, 70, (360, 640)).astype(np.uint8)
            if box:
                x, y = box
                still[:y, :x] = 140
            if table:
                still[80:, :] = 140
            rows.append(still)
        return rows

    def test_a_low_still_face_at_the_side_is_a_webcam(self):
        found = framing.find_webcam([[(0.88, 0.62, 0.07, 0.18)]]*60, self.stills(), 16/9)
        self.assertAlmostEqual(found["x"]+found["width"], 1920, delta=2)
        self.assertAlmostEqual(found["width"]/found["height"], 1080/768, delta=0.02)

    def test_a_high_face_needs_a_box(self):
        face = [[(0.10, 0.07, 0.04, 0.09)]]*60
        self.assertIsNone(framing.find_webcam(face, self.stills(), 16/9))
        self.assertIsNone(framing.find_webcam(face, self.stills(table=True), 16/9))
        found = framing.find_webcam(face, self.stills(box=(141, 83)), 16/9)
        self.assertLessEqual(found["x"]+found["width"], 141*3)
        self.assertLessEqual(found["y"]+found["height"], 83*3)

    def test_people_talking_are_not_webcams(self):
        podcast = [[(0.22, 0.25, 0.08, 0.17), (0.7, 0.27, 0.08, 0.17)]]*60
        self.assertIsNone(framing.find_webcam(podcast, self.stills(), 16/9))
        self.assertTrue(framing.shows_people(podcast))
        passing = [[(0.9, 0.7, 0.07, 0.18)]]*20+[[]]*40
        self.assertIsNone(framing.find_webcam(passing, self.stills(), 16/9))
        self.assertFalse(framing.shows_people(passing))
        self.assertFalse(framing.shows_people([]))


if __name__ == "__main__":
    unittest.main()
