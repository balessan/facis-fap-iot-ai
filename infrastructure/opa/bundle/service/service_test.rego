# SPDX-License-Identifier: Apache-2.0
package facis.service

config := {
	"trusted_issuers": {
		"did:web:org-x.facis.cloud": {"organisations": ["did:web:org-x.facis.cloud"]},
		"did:web:org-y.facis.cloud": {"organisations": ["did:web:org-y.facis.cloud"]},
	},
	"services": {"did:web:org-x.facis.cloud:services:ai-insight": {
		"type": "ai_insight_service",
		"allowed_roles": ["data_analyst"],
		"purposes": ["analytics"],
		"audiences": ["facis-lakehouse"],
	}},
}

base := {
	"service": "did:web:org-x.facis.cloud:services:ai-insight",
	"service_type": "ai_insight_service",
	"org_did": "did:web:org-x.facis.cloud",
	"roles": ["data_analyst"],
	"purposes": ["analytics"],
	"issuer": "did:web:org-x.facis.cloud",
	"audience": "facis-lakehouse",
}

decide(over) := d if {
	d := allow with input as object.union(base, over) with data.facis.login_config as config
}

test_registered_service_allowed if decide({}).allow == true

test_unregistered_service_denied if {
	decide({"service": "did:web:org-x.facis.cloud:services:other"}).reason == "service not registered"
}

test_other_type_denied if decide({"service_type": "nifi"}).reason == "service not registered"

test_more_roles_than_registered_denied if {
	decide({"roles": ["data_analyst", "administrator"]}).reason == "a role of the credential is not allowed for this service"
}

test_no_role_denied if decide({"roles": []}).allow == false

test_other_audience_denied if decide({"audience": "facis-kafka"}).reason == "audience not allowed for this service"

test_unknown_issuer_denied if {
	decide({"issuer": "did:web:evil.example.org"}).reason == "issuer not trusted for this organisation"
}

test_issuer_of_another_organisation_denied if {
	decide({"issuer": "did:web:org-y.facis.cloud"}).reason == "issuer not trusted for this organisation"
}

test_service_of_another_organisation_denied if {
	decide({"org_did": "did:web:org-y.facis.cloud", "issuer": "did:web:org-y.facis.cloud"}).reason == "service not registered"
}

test_denied_without_deployment_data if {
	d := allow with input as base with data.facis.login_config as {}
	d.allow == false
}

# roles must be a list: an object whose values are allowed roles is refused
test_roles_not_a_list_denied if decide({"roles": {"a": "data_analyst"}}).allow == false

test_unregistered_purpose_denied if {
	decide({"purposes": ["analytics", "marketing"]}).reason == "a purpose of the credential is not allowed for this service"
}

test_no_purpose_denied if decide({"purposes": []}).allow == false
