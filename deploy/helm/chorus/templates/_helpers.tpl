{{- define "chorus.fullname" -}}
{{- if not (regexMatch "^[a-z][a-z0-9-]*$" .Release.Name) -}}
{{- fail "The release name must start with a lowercase letter and use only lowercase letters, digits, and hyphens for Kubernetes Service names." -}}
{{- end -}}
{{- /* Reserve 22 characters for "-postgresql" and the controller revision hash suffix. */ -}}
{{- if contains "chorus" .Release.Name -}}
{{- .Release.Name | trunc 41 | trimAll "-" -}}
{{- else -}}
{{- printf "%s-chorus" (.Release.Name | trunc 34 | trimAll "-") -}}
{{- end -}}
{{- end -}}

{{- define "chorus.selectorLabels" -}}
app.kubernetes.io/name: chorus
app.kubernetes.io/instance: {{ .root.Release.Name | quote }}
app.kubernetes.io/component: {{ .component | quote }}
{{- end -}}

{{- define "chorus.labels" -}}
{{ include "chorus.selectorLabels" . }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version | replace "+" "_" | trunc 63 | trimAll "-" | quote }}
app.kubernetes.io/managed-by: {{ .root.Release.Service | quote }}
{{- end -}}

{{- define "chorus.authSecret" -}}
{{- .Values.auth.existingSecret | default (printf "%s-auth" (include "chorus.fullname" .)) -}}
{{- end -}}

{{- define "chorus.publicUrl" -}}
{{- if .Values.publicUrl -}}
{{- .Values.publicUrl -}}
{{- else if .Values.ingress.enabled -}}
{{- $scheme := ternary "https" "http" (not (empty .Values.ingress.tlsSecretName)) -}}
{{- printf "%s://%s" $scheme (required "ingress.host is required when ingress.enabled is true" .Values.ingress.host) -}}
{{- else -}}
http://localhost:8637
{{- end -}}
{{- end -}}

{{- define "chorus.cookieSecure" -}}
{{- $setting := toString .Values.cookieSecure -}}
{{- if or (eq $setting "true") (eq $setting "false") -}}
{{- $setting -}}
{{- else if or (eq $setting "") (eq $setting "<nil>") -}}
{{- hasPrefix "https://" (include "chorus.publicUrl" . | lower) -}}
{{- else -}}
{{- fail "cookieSecure must be empty, true, or false" -}}
{{- end -}}
{{- end -}}

{{- define "chorus.validateServices" -}}
{{- $problems := list -}}
{{- if gt (int .Values.replicaCount) 1 -}}
  {{- if not (include "chorus.usesRedis" .) -}}
    {{- $problems = append $problems "replicaCount > 1 requires Redis. Enable redis.enabled, set externalRedis.existingSecret, or reduce replicaCount." -}}
  {{- end -}}
  {{- if and .Values.persistence.enabled (ne .Values.persistence.accessMode "ReadWriteMany") -}}
    {{- $problems = append $problems "replicaCount > 1 with persistence.enabled requires persistence.accessMode=ReadWriteMany. Disable persistence, or use shared storage. For an existing claim, back up the files, stop Chorus with replicaCount=0, delete the claim, then upgrade with ReadWriteMany. Restore the files before starting Chorus." -}}
  {{- end -}}
{{- end -}}
{{- if and .Values.redis.enabled .Values.externalRedis.existingSecret -}}
  {{- $problems = append $problems "Both Redis sources are configured. Set redis.enabled=false or clear externalRedis.existingSecret." -}}
{{- end -}}
{{- if and .Values.postgresql.enabled .Values.externalDatabase.existingSecret -}}
  {{- $problems = append $problems "Both database sources are configured. Set postgresql.enabled=false or clear externalDatabase.existingSecret." -}}
{{- else if not (or .Values.postgresql.enabled .Values.externalDatabase.existingSecret) -}}
  {{- $problems = append $problems "No database is configured. Set postgresql.enabled=true or set externalDatabase.existingSecret." -}}
{{- end -}}
{{- if $problems -}}
  {{- fail (printf "Invalid Chorus values:\n- %s" (join "\n- " $problems)) -}}
{{- end -}}
{{- end -}}

{{- define "chorus.usesRedis" -}}
{{- if or .Values.redis.enabled .Values.externalRedis.existingSecret -}}true{{- end -}}
{{- end -}}

{{- define "chorus.redisEnv" -}}
{{- if .Values.redis.enabled -}}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "chorus.authSecret" . | quote }}
      key: redis-password
- name: REDIS_URL
  value: {{ printf "redis://default:$(REDIS_PASSWORD)@%s-redis:6379" (include "chorus.fullname" .) | quote }}
{{- else if .Values.externalRedis.existingSecret -}}
- name: REDIS_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.externalRedis.existingSecret | quote }}
      key: {{ .Values.externalRedis.key | quote }}
{{- else -}}
- name: REDIS_URL
  value: ""
{{- end -}}
{{- end -}}

{{- define "chorus.caEnv" -}}
{{- if .Values.caCertificates.existingSecret -}}
- name: NODE_EXTRA_CA_CERTS
  value: /etc/chorus-ca/ca.crt
{{- /* The migration tool ignores NODE_EXTRA_CA_CERTS and reads this instead. */}}
- name: SSL_CERT_FILE
  value: /etc/chorus-ca/ca.crt
{{- end -}}
{{- end -}}

{{- define "chorus.caMount" -}}
{{- if .Values.caCertificates.existingSecret -}}
- name: trusted-ca
  mountPath: /etc/chorus-ca
  readOnly: true
{{- end -}}
{{- end -}}
