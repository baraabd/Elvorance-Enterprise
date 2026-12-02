#!/usr/bin/env python3
"""Source-bound semantic evidence updates for the reviewed private file handover."""
import hashlib
import json
from pathlib import Path

target=Path("docs/production/semantic-bindings.json")
document=json.loads(target.read_text())
for path, recorded in list(document["evidenceFiles"].items()):
    digest=hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if digest==recorded:
        continue
    for binding in document["bindings"]:
        if binding["sourceFileSha256"]==recorded and path in binding["evidencePaths"]:
            binding["sourceFileSha256"]=digest
    document["evidenceFiles"][path]=digest

evidence_paths=[
    "packages/api-client/src/live-data.ts",
    "packages/api-client/src/live-workspace.ts",
    "packages/service-kit/src/http.ts",
    "services/delivery/src/transport/routes.ts",
    "services/delivery/src/application/projects.ts",
]
assert all(path in document["evidenceFiles"] for path in evidence_paths)
route="api-route:delivery:backend:POST /v1/projects/:id/deliverables/:deliverableId/review"
entries=[
    ("api-call:packages/api-client/src/live-data.ts:40d2fcc0da9e:1",
     "528945a54577b93ad093d60aea12c27de2cd05f629690b4b5089241b9560e423",
     "parameterized-http",
     "The dynamic project and deliverable URL segments pass through idSegment validation in createLiveDataApi, using a fixed POST review command. The registered delivery route enforces client role, project ownership, current revision and expectedVersion; HTTP authorization is not inferred solely from static source.",
     "Dynamic URL/method requires runtime contract validation."),
    ("form:packages/api-client/src/live-workspace.ts:389ff82ae408:1",
     "34c7d89a791fbe78880c8314e1adbc6873c45807b7c0a1e56c48292373c1409d",
     "form-submit",
     "The generated client deliverable-review form is rendered only for pending project records with a file and is submitted through onSubmit. The explicit consent checkbox, owning-client API, current revision and optimistic expectedVersion map to the registered delivery POST review route; live hosted acceptance remains separate.",
     "No literal endpoint resolved; inspect shared/dynamic dispatch before claiming backend completion."),
    ("form:packages/api-client/src/live-workspace.ts:9c9d8a069a77:1",
     "34c7d89a791fbe78880c8314e1adbc6873c45807b7c0a1e56c48292373c1409d",
     "form-submit",
     "The generated client deliverable-review form is rendered only for pending project records with a file and is submitted through onSubmit. The explicit consent checkbox, owning-client API, current revision and optimistic expectedVersion map to the registered delivery POST review route; live hosted acceptance remains separate.",
     "No literal endpoint resolved; inspect shared/dynamic dispatch before claiming backend completion."),
]
existing={item["featureId"] for item in document["bindings"]}
for feature, fingerprint, category, explanation, unresolved in entries:
    if feature in existing:
        raise ValueError("Duplicate semantic feature: "+feature)
    source=feature.split(":")[1]
    document["bindings"].append({
        "featureId": feature,
        "sourceFingerprint":fingerprint,
        "sourceFileSha256":document["evidenceFiles"][source],
        "category":category,
        "rationale":explanation,
        "resolves":[unresolved],
        "backendRouteIds":[route],
        "delegateFeatureIds":[],
        "evidencePaths":evidence_paths,
        "nativeMembers":[],
    })
document["bindings"].sort(key=lambda row:row["featureId"])
target.write_text(json.dumps(document,ensure_ascii=False,indent=2)+"\n")
print("REVIEWED_SEMANTIC_BINDINGS",len(document["bindings"]))
