# SPDX-License-Identifier: Apache-2.0
"""BDD test cases of the ICAM change request (QA-01).

The scenarios are the acceptance criteria. Each step looks up checks that the live tests recorded, in the
folder ACCEPTANCE_RESULTS (one JSON file per test). A scenario passes only when every check it names was
recorded and passed. Without the folder the scenarios are skipped; a missing file or check is a failure.

    ACCEPTANCE_RESULTS=<folder> python -m pytest ops/acceptance/bdd
"""
import json
import os
import re
from pathlib import Path

import pytest
from pytest_bdd import given, parsers, scenarios, then

scenarios("features")




def checks_of(folder: Path, name: str) -> list[dict]:
    file = folder / f"{name}.json"
    assert file.is_file(), f"no results of the test '{name}' in {folder}"
    doc = json.loads(file.read_text(encoding="utf-8"))
    rows = doc if isinstance(doc, list) else doc["results"]
    return [r for r in rows if "ok" in r]


@given(parsers.parse('the recorded results of "{name}"'), target_fixture="checks")
def recorded(name: str) -> list[dict]:
    folder = os.environ.get("ACCEPTANCE_RESULTS")
    if not folder:
        pytest.skip("ACCEPTANCE_RESULTS is not set: no recorded run to read")
    return checks_of(Path(folder), name)


@then(parsers.parse('{count:d} or more checks "{pattern}" passed'))
def passed(checks: list[dict], count: int, pattern: str) -> None:
    found = [c for c in checks if re.search(pattern, f"{c.get('id', '')} {c.get('what', '')}")]
    assert len(found) >= count, f"{len(found)} checks match '{pattern}', {count} expected"
    failed = [f"{c['what']} [{str(c.get('detail', ''))[:200]}]" for c in found if not c["ok"]]
    assert not failed, "not passed: " + "; ".join(failed)
