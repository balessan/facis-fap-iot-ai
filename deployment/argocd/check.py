#!/usr/bin/env python3
"""Checks the Argo CD example resources, without a cluster.

The project allows this repository and its namespaces only, and refuses Secrets.
Each Application belongs to it, syncs by hand, deletes nothing, points to a
placeholder instead of a branch, and names a chart that renders with its values
and without any Secret or cluster-scoped resource. An Application whose chart
isn't in this checkout is reported as skipped.

Usage: python3 deployment/argocd/check.py [--schemas DIR]
  --schemas DIR   also validate against Argo CD's CRDs (DIR/application-crd.yaml
                  and DIR/appproject-crd.yaml)
Needs: helm, PyYAML (and jsonschema with --schemas).
"""
import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
REVISION = "REPLACE_WITH_REVIEWED_COMMIT_SHA"
SYNC_OPTIONS = {"CreateNamespace=false", "FailOnSharedResource=true", "ServerSideApply=true"}
CLUSTER_SCOPED = {
    "ClusterRole", "ClusterRoleBinding", "CustomResourceDefinition", "Namespace",
    "PersistentVolume", "StorageClass", "PriorityClass", "IngressClass",
    "MutatingWebhookConfiguration", "ValidatingWebhookConfiguration",
}


def check_application(app, project):
    """Problems of one Application, and its state ('ok' or 'skipped')."""
    problems = []
    spec = app["spec"]
    source = spec["source"]
    sync = spec.get("syncPolicy") or {}
    if app["metadata"].get("finalizers"):
        problems.append("has a finalizer: deleting it would delete the workloads")
    if "automated" in sync:
        problems.append("syncs automatically")
    if set(sync.get("syncOptions", [])) != SYNC_OPTIONS:
        problems.append("sync options differ from " + ", ".join(sorted(SYNC_OPTIONS)))
    if spec["project"] != project["metadata"]["name"]:
        problems.append(f"belongs to project {spec['project']}")
    if source["repoURL"] not in project["spec"]["sourceRepos"]:
        problems.append("its repository isn't in the project")
    if spec["destination"] not in project["spec"]["destinations"]:
        problems.append("its destination isn't in the project")
    if source["targetRevision"] != REVISION:
        problems.append("targetRevision isn't the placeholder")
    if source["helm"]["releaseName"] != app["metadata"]["name"]:
        problems.append("releaseName differs from the Application's name")
    chart = ROOT / source["path"]
    if not (chart / "Chart.yaml").is_file():
        return problems, "skipped"
    with tempfile.NamedTemporaryFile("w", suffix=".yaml") as values:
        values.write(source["helm"]["values"])
        values.flush()
        run = subprocess.run(
            ["helm", "template", source["helm"]["releaseName"], str(chart),
             "--namespace", spec["destination"]["namespace"], "-f", values.name],
            capture_output=True, text=True, check=False)
    if run.returncode != 0:
        return problems + ["doesn't render: " + run.stderr.strip().splitlines()[0]], "ok"
    for doc in yaml.safe_load_all(run.stdout):
        if not doc:
            continue
        if doc["kind"] == "Secret":
            problems.append(f"renders the Secret {doc['metadata']['name']}")
        if doc["kind"] in CLUSTER_SCOPED:
            problems.append(f"renders the cluster-scoped {doc['kind']} {doc['metadata']['name']}")
        namespace = doc["metadata"].get("namespace", spec["destination"]["namespace"])
        if namespace != spec["destination"]["namespace"]:
            problems.append(f"renders {doc['kind']} {doc['metadata']['name']} in {namespace}")
    return problems, "ok"


def check_project(project):
    problems = []
    spec = project["spec"]
    if spec.get("clusterResourceWhitelist") != []:
        problems.append("allows cluster-scoped resources")
    if {"group": "", "kind": "Secret"} not in spec.get("namespaceResourceBlacklist", []):
        problems.append("allows Secrets")
    for destination in spec["destinations"]:
        if "*" in destination["namespace"] or "*" in destination["server"]:
            problems.append("has a wildcard destination")
    if any("*" in repo for repo in spec["sourceRepos"]):
        problems.append("has a wildcard repository")
    return problems


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--schemas")
    args = parser.parse_args()
    project = yaml.safe_load((HERE / "project.yaml").read_text())
    resources = [("project.yaml", project, "appproject", check_project(project), "ok")]
    for path in sorted((HERE / "applications").glob("*.yaml")):
        app = yaml.safe_load(path.read_text())
        problems, state = check_application(app, project)
        resources.append((f"applications/{path.name}", app, "application", problems, state))
    failed = False
    for name, doc, crd, problems, state in resources:
        if args.schemas:
            import jsonschema
            versions = yaml.safe_load((Path(args.schemas) / f"{crd}-crd.yaml").read_text())["spec"]["versions"]
            schema = next(v for v in versions if v["name"] == "v1alpha1")["schema"]["openAPIV3Schema"]
            problems += [f"schema: {e.json_path}: {e.message[:120]}"
                         for e in jsonschema.Draft202012Validator(schema).iter_errors(doc)]
        print(f"{'FAIL' if problems else state:8}{name}")
        for problem in problems:
            print(f"          {problem}")
        failed |= bool(problems)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
