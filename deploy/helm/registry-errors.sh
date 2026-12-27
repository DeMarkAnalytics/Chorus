# Shared by publishing and the published-chart upgrade check.
# Helm emits text diagnostics, with the status either after "status code"
# or after the request URL. Keep unexpected responses fatal.
registry_http_status() {
  local error=$1 status=$2
  [[ $error =~ (status[[:space:]]code[:[:space:]]+|:[[:space:]]+)$status([[:space:]:]|$) ]]
}

registry_version_missing() {
  local error=$1
  if registry_http_status "$error" '[45][0-9][0-9]' && ! registry_http_status "$error" 404; then
    return 1
  fi
  [[ ! $error =~ (^|:\ )denied(:|$) ]] || return 1
  [[ $error == 'Error: not found' ||
     $error =~ ^Error:\ .*FetchReference.*:\ not\ found$ ||
     $error =~ (^|:\ )manifest\ unknown(:|$) ]]
}

registry_no_published_version() {
  local error=$1
  if registry_http_status "$error" '5[0-9][0-9]'; then
    return 1
  fi
  registry_version_missing "$error" ||
    registry_http_status "$error" 403 ||
    [[ $error =~ (^|:\ )(name\ unknown|denied)(:|$) ]]
}
