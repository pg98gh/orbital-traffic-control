{{/* Name des Charts */}}
{{- define "otc.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "otc.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "otc.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "otc.labels" -}}
helm.sh/chart: {{ include "otc.chart" . }}
{{ include "otc.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: orbital-traffic-control
{{- end }}

{{- define "otc.selectorLabels" -}}
app.kubernetes.io/name: {{ include "otc.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "otc.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "otc.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "otc.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default (printf "v%s" .Chart.AppVersion) }}
{{- end -}}
{{- end }}

{{/* Anzeige-Version für /api/health */}}
{{- define "otc.version" -}}
{{ .Values.image.tag | default (printf "v%s" .Chart.AppVersion) }}
{{- end }}

{{- define "otc.pvcName" -}}
{{- default (printf "%s-data" (include "otc.fullname" .)) .Values.persistence.existingClaim }}
{{- end }}

{{- define "otc.alertSecretName" -}}
{{- default (printf "%s-alert" (include "otc.fullname" .)) .Values.ingest.alertWebhook.existingSecret }}
{{- end }}

{{- define "otc.hasAlertSecret" -}}
{{- if or .Values.ingest.alertWebhook.existingSecret .Values.ingest.alertWebhook.value }}true{{ end }}
{{- end }}

{{/* Datenvolumen; readOnly für den Server */}}
{{- define "otc.dataVolume" -}}
- name: data
{{- if .Values.persistence.enabled }}
  persistentVolumeClaim:
    claimName: {{ include "otc.pvcName" . }}
{{- else }}
  emptyDir: {}
{{- end }}
{{- end }}

{{/* Pod-Spezifikation des Ingest-Jobs (CronJob und Install-Hook) */}}
{{- define "otc.ingestPodSpec" -}}
serviceAccountName: {{ include "otc.serviceAccountName" . }}
automountServiceAccountToken: false
restartPolicy: Never
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
securityContext:
  {{- toYaml .Values.podSecurityContext | nindent 2 }}
{{- with .Values.priorityClassName }}
priorityClassName: {{ . }}
{{- end }}
{{- with .Values.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
containers:
  - name: ingest
    image: {{ include "otc.image" . }}
    imagePullPolicy: {{ .Values.image.pullPolicy }}
    # Ohne --permission (fsync für die absturzsichere Ablage), aber ohne eval/new Function (ADR-015)
    command: ["/usr/local/bin/node", "--disallow-code-generation-from-strings"]
    args: ["/app/ingest/cli.js"]
    envFrom:
      - configMapRef:
          name: {{ include "otc.fullname" . }}-ingest
    env:
      {{- if include "otc.hasAlertSecret" . }}
      - name: ALERT_WEBHOOK_URL
        valueFrom:
          secretKeyRef:
            name: {{ include "otc.alertSecretName" . }}
            key: {{ .Values.ingest.alertWebhook.existingSecretKey }}
      {{- end }}
      {{- range .Values.ingest.extraEnv }}
      {{- if eq (toString .name) "NODE_OPTIONS" }}
      {{- fail "NODE_OPTIONS nie über extraEnv setzen (würde die Node-Härtung aufweichen, ADR-015)" }}
      {{- end }}
      {{- end }}
      {{- with .Values.ingest.extraEnv }}
      {{- toYaml . | nindent 6 }}
      {{- end }}
    securityContext:
      {{- toYaml .Values.securityContext | nindent 6 }}
    resources:
      {{- toYaml .Values.ingest.resources | nindent 6 }}
    volumeMounts:
      - name: data
        mountPath: /data
      - name: tmp
        mountPath: /tmp
volumes:
  {{- include "otc.dataVolume" . | nindent 2 }}
  - name: tmp
    emptyDir:
      sizeLimit: 64Mi
{{- end }}
