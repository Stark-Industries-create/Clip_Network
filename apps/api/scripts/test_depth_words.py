"""Unit tests for placing a word behind the person.

Run: python -m unittest discover -s apps/api/scripts -p "test_*.py"   (needs NumPy and OpenCV)
"""
import importlib.util
import pathlib
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("depth_words", pathlib.Path(__file__).parent / "depth-words.py")
depth = importlib.util.module_from_spec(spec)
spec.loader.exec_module(depth)

WIDTH, HEIGHT = 1080, 1920
WORD = np.zeros((200, 700), np.uint8)
WORD[20:180, 20:680] = 255


def person(left, right, top):
    """A head and body: rows from `top` down are the person."""
    mask = np.zeros((512, 288), np.float32)
    mask[round(512 * top):, round(288 * left):round(288 * right)] = 1
    return [mask] * 40


def still(count=40):
    return np.repeat(np.eye(3)[None], count, axis=0)


class Placement(unittest.TestCase):
    def place(self, masks, bottom=0.52, top=depth.SAFE_TOP):
        return depth.place(WORD, masks, still(), WIDTH, HEIGHT, top, bottom)

    def test_word_is_partly_behind_the_person_and_clear_of_the_captions(self):
        spot = self.place(person(0.35, 0.65, 0.2))
        self.assertTrue(depth.MIN_COVER <= spot["cover"] <= depth.MAX_COVER)
        self.assertGreaterEqual(spot["worst"], depth.MIN_SLICE_VISIBLE)
        self.assertLessEqual(spot["y"] + spot["h"], HEIGHT * 0.53)
        self.assertGreaterEqual(spot["y"], HEIGHT * 0.07)

    def test_no_word_when_the_person_would_hide_it(self):
        self.assertIsNone(self.place(person(0, 1, 0.0)))

    def test_no_word_when_nobody_stands_in_front_of_it(self):
        self.assertIsNone(self.place(person(0.4, 0.6, 0.9)))

    def test_a_close_up_gets_room_when_the_shot_slides_down(self):
        masks = person(0.1, 0.9, 0.1)
        self.assertIsNone(self.place(masks))
        self.assertIsNotNone(self.place([depth.lower(mask, 0.13) for mask in masks]))


class Shots(unittest.TestCase):
    def test_a_moment_stops_at_the_cuts_around_the_word(self):
        tiny = [np.full((4, 4, 3), value, np.float32) for value in [0.1] * 10 + [0.8] * 20 + [0.2] * 10]
        self.assertEqual(depth.uncut(tiny, 15), (10, 29))
        self.assertEqual(depth.uncut(tiny, 3), (0, 9))

    def test_a_word_that_would_leave_the_picture_follows_less(self):
        motion = still()
        motion[-1, 0, 2] = 200
        spot = {"x": 100, "y": 300, "w": 850, "h": 200}
        self.assertLess(depth.inside(spot, motion, WIDTH, HEIGHT), 1)
        self.assertEqual(depth.inside(spot, still(), WIDTH, HEIGHT), 1)


if __name__ == "__main__":
    unittest.main()
