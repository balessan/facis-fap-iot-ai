{{- /* SPDX-License-Identifier: Apache-2.0 */ -}}
{{/*
The connector's plain settings (nothing secret). One list, used by
orce-secret.yaml when the chart renders the Secret, and by orce-settings.yaml
when the Secret comes from elsewhere, so the settings always come from the values.
*/}}
{{- define "facis-dsp-connector.settings" -}}
DSP_DATA_API_BASE_URL: {{ .Values.dsp.dataApiBaseUrl | quote }}
DSP_DEFAULT_TTL_SECONDS: {{ .Values.dsp.defaultTtlSeconds | quote }}
DSP_KAFKA_BOOTSTRAP: {{ .Values.dsp.kafkaBootstrap | quote }}
DSP_IAM_ENFORCE: {{ .Values.dsp.iam.enforce | quote }}
DSP_TRUSTED_ISSUERS: {{ .Values.dsp.iam.trustedIssuers | quote }}
DSP_IAM_AUDIENCE: {{ .Values.dsp.iam.audience | quote }}
DSP_PARTICIPANT_VCT: {{ .Values.dsp.iam.participantVct | quote }}
DSP_IAM_VP_TTL_SECONDS: {{ .Values.dsp.iam.vpTtlSeconds | quote }}
DSP_STATUS_LIST_BIT_ORDER: {{ .Values.dsp.iam.statusListBitOrder | quote }}
DSP_IAM_DISCLOSE: {{ .Values.dsp.iam.disclose | quote }}
OCM_POLICY_URL: {{ .Values.dsp.iam.policyUrl | quote }}
OCM_CRYPTO_URL: {{ .Values.dsp.iam.wallet.cryptoUrl | quote }}
OCM_STORAGE_URL: {{ .Values.dsp.iam.wallet.storageUrl | quote }}
OCM_RETRIEVAL_URL: {{ .Values.dsp.iam.wallet.retrievalUrl | quote }}
OCM_TENANT: {{ .Values.dsp.iam.wallet.tenant | quote }}
OCM_ACCOUNT: {{ .Values.dsp.iam.wallet.account | quote }}
OCM_REGION: {{ .Values.dsp.iam.wallet.region | quote }}
OCM_COUNTRY: {{ .Values.dsp.iam.wallet.country | quote }}
OCM_KEY_NAMESPACE: {{ .Values.dsp.iam.wallet.keyNamespace | quote }}
OCM_KEY_GROUP: {{ .Values.dsp.iam.wallet.keyGroup | quote }}
OCM_KEY: {{ .Values.dsp.iam.wallet.key | quote }}
IAM_ISSUER_URL: {{ .Values.dsp.iam.issuerUrl | quote }}
IAM_STATUS_URL: {{ .Values.dsp.iam.statusUrl | quote }}
DSP_ROLE_ISSUER: {{ .Values.dsp.iam.roleIssuer | quote }}
DSP_IAM_DID_CACHE_TTL_SECONDS: {{ .Values.dsp.iam.didCacheTtlSeconds | quote }}
DSP_IAM_CATALOGUE: {{ .Values.dsp.iam.catalogueMode | quote }}
DSP_TRINO_URL: {{ .Values.dsp.trino.url | quote }}
DSP_TRINO_CATALOG: {{ .Values.dsp.trino.catalog | quote }}
DSP_TRINO_TIMEOUT_SECONDS: {{ .Values.dsp.trino.timeoutSeconds | quote }}
DSP_INGEST_TOPIC: {{ .Values.dsp.ingestTopic | quote }}
SFTP_KAFKA_BROKERS: {{ .Values.dsp.kafkaBrokers | quote }}
{{- with .Values.dsp.serviceIdentity }}
FACIS_SERVICE_TOKEN_URL: {{ required "dsp.serviceIdentity.tokenUrl is required (the guard's /guard/service/token)" .tokenUrl | quote }}
FACIS_SERVICE_AUDIENCE: {{ .audience | quote }}
FACIS_SERVICE_BAO_ADDR: {{ required "dsp.serviceIdentity.openbao.address is required" .openbao.address | quote }}
FACIS_SERVICE_BAO_AUTH: {{ .openbao.authMount | quote }}
FACIS_SERVICE_BAO_ROLE: {{ required "dsp.serviceIdentity.openbao.role is required" .openbao.role | quote }}
FACIS_SERVICE_KEY: {{ required "dsp.serviceIdentity.openbao.key is required (<transit mount>/<key>)" .openbao.key | quote }}
FACIS_SERVICE_CREDENTIAL_FILE: "/etc/facis-service/credential"
FACIS_SERVICE_K8S_TOKEN_FILE: "/var/run/facis-service/token"
{{- end }}
{{- end }}
