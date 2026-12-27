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
  registry_http_status "$error" 404 ||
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

registry_read_denied() {
  local error=$1
  registry_http_status "$error" 403 || [[ $error =~ (^|:\ )denied(:|$) ]]
}

# A denied manifest can belong to an existing version. Only a denial of
# the tag listing can look like an unpublished chart during bootstrap.
registry_no_published_version_from_latest() {
  local error=$1
  if registry_read_denied "$error"; then
    [[ $error =~ /tags/list([?\"[:space:]]|:|$) ]] || return 1
    [[ ! $error =~ /manifests/ ]] || return 1
  fi
  [[ $error == "Error: unable to locate any tags in provided repository: "* ]] ||
    registry_no_published_version "$error"
}
