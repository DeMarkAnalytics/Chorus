# Helm emits text diagnostics, with the status either after "status code"
# or after the request URL. Keep unexpected responses fatal.
registry_http_status() {
  local error=$1 status=$2
  [[ $error =~ (status[[:space:]]code[:[:space:]]+|:[[:space:]]+)$status([[:space:]:]|$) ]]
}

# A second HTTP request in a chart error can be token retrieval. Its
# status cannot establish chart absence, even if its path looks like a chart.
registry_lookup_request_path() {
  local error=$1 path remainder
  local request='[[:alpha:]]+[[:space:]]+"https?://[^/?"[:space:]]+(/[^?"[:space:]]*)?([?][^"]*)?"'
  if [[ $error =~ $request ]]; then
    path=${BASH_REMATCH[1]:-/}
    remainder=${error#*"${BASH_REMATCH[0]}"}
    [[ ! $remainder =~ $request ]] || return 1
    printf '%s\n' "$path"
  fi
}

registry_chart_lookup_error() {
  local path
  path=$(registry_lookup_request_path "$1") || return 1
  [[ -z $path || $path == /v2/*/tags/list || $path =~ ^/v2/.+/manifests/[^/]+$ ]]
}

registry_version_missing() {
  local error=$1
  registry_chart_lookup_error "$error" || return 1
  if registry_http_status "$error" '[45][0-9][0-9]' && ! registry_http_status "$error" 404; then
    return 1
  fi
  [[ ! $error =~ (^|:\ )denied(:|$) ]] || return 1
  registry_http_status "$error" 404 ||
    [[ $error == 'Error: not found' ||
       $error =~ ^Error:\ .*FetchReference.*:\ not\ found$ ||
       $error =~ (^|:\ )manifest\ unknown(:|$) ]]
}

registry_no_published_version() {
  local error=$1
  registry_chart_lookup_error "$error" || return 1
  if registry_http_status "$error" '5[0-9][0-9]'; then
    return 1
  fi
  registry_version_missing "$error" ||
    registry_http_status "$error" 403 ||
    [[ $error =~ (^|:\ )(name\ unknown|denied)(:|$) ]]
}

registry_read_denied() {
  local error=$1
  registry_http_status "$error" 403 || [[ $error =~ (^|:\ )denied(:|$) ]]
}

# A denied manifest can belong to an existing version. Only a denial of
# the tag listing can look like an unpublished chart during bootstrap.
registry_no_published_version_from_latest() {
  local error=$1 path
  if registry_read_denied "$error"; then
    path=$(registry_lookup_request_path "$error") || return 1
    [[ $path == /v2/*/tags/list ]] || return 1
  fi
  [[ $error == "Error: unable to locate any tags in provided repository: "* ]] ||
    registry_no_published_version "$error"
}
