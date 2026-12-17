"""Optional transcript segment journal.

Importing this package does not create a file, start recording, or load a model.
Call :meth:`SegmentJournal.create` and :meth:`SegmentJournal.grant` explicitly.
"""

from .journal import (
    CorruptJournal,
    InvalidSegment,
    JournalError,
    NotGranted,
    RecordingRevoked,
    SegmentConflict,
    SegmentJournal,
)
from .journal import __version__

__all__ = [
    "CorruptJournal",
    "InvalidSegment",
    "JournalError",
    "NotGranted",
    "RecordingRevoked",
    "SegmentConflict",
    "SegmentJournal",
    "__version__",
]
