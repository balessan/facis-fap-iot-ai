# SPDX-License-Identifier: Apache-2.0
"""Tags of the features become pytest markers, with _ for -: pytest -m gate, pytest -m TC_DCP_001."""
import re

import pytest


def pytest_configure(config):
    config.addinivalue_line("filterwarnings", "ignore::pytest.PytestUnknownMarkWarning")


def pytest_bdd_apply_tag(tag, function):
    getattr(pytest.mark, re.sub(r"\W", "_", tag))(function)
    return True
