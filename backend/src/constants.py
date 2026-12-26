"""

 OMRChecker

 Author: Udayraj Deshmukh
 Github: https://github.com/Udayraj123

"""
from dotmap import DotMap

# Filenames
TEMPLATE_FILENAME = "template.json"

FIELD_LABEL_NUMBER_REGEX = r"([^\d]+)(\d*)"
#
ERROR_CODES = DotMap(
    {
        "MULTI_BUBBLE_WARN": 1,
        "NO_MARKER_ERR": 2,
    },
    _dynamic=False,
)

FIELD_TYPES = {
    "QTYPE_INT": {
        "bubbleValues": ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"],
        "direction": "vertical",
    },
    "QTYPE_INT_FROM_1": {
        "bubbleValues": ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
        "direction": "vertical",
    },
    "QTYPE_MCQ4": {"bubbleValues": ["A", "B", "C", "D"], "direction": "horizontal"},
    "QTYPE_MCQ5": {
        "bubbleValues": ["A", "B", "C", "D", "E"],
        "direction": "horizontal",
    },
    "QTYPE_ALPHABETS": {
        "bubbleValues": ["A", "B", "C", "D", "E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"],
        "direction": "vertical",
    },
    #
    # You can create and append custom field types here-
    #
}

# TODO: move to interaction.py
TEXT_SIZE = 0.95
CLR_BLACK = (50, 150, 150)
CLR_WHITE = (250, 250, 250)
CLR_GRAY = (130, 130, 130)
CLR_DARK_GRAY = (100, 100, 100)

# TODO: move to config.json
GLOBAL_PAGE_THRESHOLD_WHITE = 100
GLOBAL_PAGE_THRESHOLD_BLACK = 100
# At most this share of the bubbles on a page is taken to be filled when choosing the page's
# threshold: a sheet has one answer per question and one letter per name column, so filled
# bubbles are a small minority. A sheet of this app's template has about 1200 bubbles, of
# which at most 130 or so are ever filled, double marks included.
MAX_FILLED_FRACTION = 0.3
# A printed circle that is almost rubbed off reads whiter than an empty circle. Left as it is, the
# widest gap in its question row falls between it and the other circles, so every other circle,
# empty ones included, reads as filled (19 Dec 2026: a sheet read as ABCD on seven questions whose
# E circles were faded). So before a row's threshold is chosen, no circle counts as brighter than the
# row's median circle, which is an empty one. Only when most of a row is filled is the median a filled
# circle: it is then at least this much darker than the median circle of the block, which is used instead.
FILLED_MEDIAN_DROP = 25
# A light mark on a question: one circle at least this much darker than every other circle of its row, while the
# others (faded ones brought down as above) lie within half of that of each other. It is read, and the
# sheet is sent for a check. On the 152 scans read on 26 Dec 2026, no blank question row had a gap
# over 13, and every clear mark had 32 or more; the two light marks on the sheet above had 19 and 25.
LIGHT_MARK_GAP = 16
