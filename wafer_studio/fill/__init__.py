"""Mask dummy fill generation and exact coverage accounting."""

from .engine import inspect_gds, process
from .validate import FillError

__all__ = ["FillError", "process", "inspect_gds"]
