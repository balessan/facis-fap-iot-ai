# SPDX-License-Identifier: Apache-2.0
# service.rego — package service: the decision the guard asks for before it gives a
# service (connector, AI Insight, lakehouse job) a token for its FapServiceCredential
# (FR-IAM-008).
# Query: POST /v1/data/facis/service/allow
#   {"input": {"service": <service DID>, "service_type": ..., "org_did": ..., "roles": [...],
#              "purposes": [...], "issuer": <credential issuer DID>, "audience": <data service>}}
# Decision object: {"allow": bool, "reason": str}. Deny by default. All must hold:
#   - the issuer is trusted and vouches for the organisation (as for people);
#   - the service is registered: data.facis.login_config.services[<service DID>], with
#     its type and organisation;
#   - every role of the credential is one the registration allows (a service gets no
#     more than registered, and no part of a credential that asks for more);
#   - the same for its purposes (at least one, as the credential schema requires);
#   - the audience is registered for it.
package facis.service

default allow := {"allow": false, "reason": "deny by default"}

registration := data.facis.login_config.services[input.service]

issuer_vouches if {
	is_string(input.issuer)
	input.org_did in data.facis.login_config.trusted_issuers[input.issuer].organisations
}

registered if {
	is_string(input.service)
	registration.type == input.service_type
	startswith(input.service, concat("", [input.org_did, ":services:"]))
}

roles_allowed if {
	is_array(input.roles)
	count(input.roles) > 0
	every r in input.roles { r in registration.allowed_roles }
}

purposes_allowed if {
	is_array(input.purposes)
	count(input.purposes) > 0
	every p in input.purposes { p in object.get(registration, "purposes", []) }
}

allow := {"allow": true, "reason": "registered service, roles, purposes and audience allowed"} if {
	data.facis.common.valid_did(input.org_did)
	issuer_vouches
	registered
	roles_allowed
	purposes_allowed
	input.audience in registration.audiences
} else := {"allow": false, "reason": "invalid or missing org_did"} if {
	not data.facis.common.valid_did(input.org_did)
} else := {"allow": false, "reason": "issuer not trusted for this organisation"} if {
	not issuer_vouches
} else := {"allow": false, "reason": "service not registered"} if {
	not registered
} else := {"allow": false, "reason": "a role of the credential is not allowed for this service"} if {
	not roles_allowed
} else := {"allow": false, "reason": "a purpose of the credential is not allowed for this service"} if {
	not purposes_allowed
} else := {"allow": false, "reason": "audience not allowed for this service"}
