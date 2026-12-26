"""Reading a question row whose printed circles are faded or whose mark is light (19 Dec 2026: a
sheet read as ABCD on seven questions whose E circles were nearly rubbed off, and two lightly shaded
answers read as blank). The values are the mean brightness of each bubble window, as the reader
measures them; the rows below are taken from that sheet and from the sheets checked on 26 Dec."""
import pytest

from src.core import ImageInstanceOps, cap_faded
from src.defaults import CONFIG_DEFAULTS

OPS = ImageInstanceOps(CONFIG_DEFAULTS)
EMPTY = 185.0           # the block's median bubble: an empty circle on this scan
PAGE = 100.0            # the page's threshold when it found no clear line between filled and empty


def read_row(values, block_empty=EMPTY, page=PAGE, no_outliers=True):
    """The letters a row reads as, and whether it was read from a light mark."""
    capped = cap_faded(values, block_empty)
    thr = OPS.get_local_threshold(capped, page, no_outliers, None, False)
    return "".join("ABCDE"[i] for i, v in enumerate(values) if v < thr), OPS.last_light


@pytest.mark.parametrize("values, letter", [
    ([129, 185, 189, 184, 247], "A"),       # q2: the E circle reads 247, much whiter than empty
    ([187, 145, 185, 190, 250], "B"),
    ([191, 185, 132, 185, 245], "C"),
])
def test_a_faded_circle_does_not_make_the_others_look_filled(values, letter):
    assert read_row(values) == (letter, False)
    # Without the cap the widest gap is the one to the faded circle: every other circle reads filled.
    thr = OPS.get_local_threshold(values, PAGE, True, None, False)
    assert "".join("ABCDE"[i] for i, v in enumerate(values) if v < thr) == "ABCD"


def test_a_faded_circle_is_never_read_as_filled():
    assert read_row([186, 184, 187, 185, 250]) == ("", False)


@pytest.mark.parametrize("values, letter", [
    ([182, 181, 162, 184, 188], "C"),       # q14: 19 below the next darkest circle
    ([156, 183, 185, 181, 184], "A"),       # q21: 25 below
])
def test_a_light_mark_is_read_and_called_light(values, letter):
    assert read_row(values) == (letter, True)


@pytest.mark.parametrize("values, letter", [
    ([182, 181, 162, 184, 250], "C"),       # q14 again, with its E circle rubbed off too
    ([250, 183, 185, 160, 250], "D"),
])
def test_a_light_mark_next_to_a_faded_circle_is_read(values, letter):
    assert read_row(values) == (letter, True)


@pytest.mark.parametrize("no_outliers", [True, False])
@pytest.mark.parametrize("values, block_empty", [
    ([208, 202, 216, 212, 250], 208),       # uneven light and a faded circle
    ([190, 188, 187, 250, 250], 188),       # two faded circles
    ([188, 187, 189, 190, 250], 208),       # a row a little darker than its block
])
def test_a_blank_row_with_faded_circles_stays_blank(values, block_empty, no_outliers):
    assert read_row(values, block_empty, no_outliers=no_outliers) == ("", False)


def test_two_filled_circles_next_to_a_faded_one_are_still_two():
    assert read_row([120, 125, 182, 186, 250]) == ("AB", False)


@pytest.mark.parametrize("values", [
    [181, 180, 180, 167, 183],              # the deepest blank row on the sheets checked: 13 below
    [184, 184, 195, 179, 167],              # a dark spot, but the other circles are spread out
    [180, 178, 179, 176, 180],
])
def test_a_blank_row_with_a_smudge_stays_blank(values):
    assert read_row(values) == ("", False)


def test_clear_marks_read_as_before():
    assert read_row([120, 186, 184, 187, 185]) == ("A", False)
    assert read_row([235, 128, 240, 241, 238], block_empty=208) == ("B", False)   # a bright part of the page


def test_two_or_three_filled_circles_still_read_as_all_of_them():
    assert read_row([120, 125, 182, 186, 184]) == ("AB", False)
    assert read_row([120, 186, 184, 187, 126]) == ("AE", False)
    # Three filled: the row's median is a filled circle, so the block's empty level sets the cap.
    assert read_row([120, 122, 125, 184, 186]) == ("ABC", False)


def test_short_rows_are_left_alone():
    assert cap_faded([120, 250], EMPTY) == [120, 250]


def test_a_light_spot_in_a_name_or_number_column_is_not_read():
    # Handwriting above a mobile number column left blank looked like a light mark (a sheet read on 26 Dec).
    values = [170, 195, 190, 196, 193, 191, 192, 194, 192, 194]
    thr = OPS.get_local_threshold(cap_faded(values, 192), PAGE, True, None, False, light_ok=False)
    assert not OPS.last_light and not [v for v in values if v < thr]
