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
