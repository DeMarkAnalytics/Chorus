#!/usr/bin/env bash
# Throwaway certificates for three local HTTPS servers. Nothing here is used outside this folder.
set -euo pipefail
W="$1"; mkdir -p "$W"; cd "$W"
# s1: the installer's self-signed certificate (deploy/self-host/install-local.sh), SAN for loopback
printf '%s\n' '[req]' 'distinguished_name=subject' 'x509_extensions=server' 'prompt=no' \
  '[subject]' 'CN=Chorus LAN' '[server]' "subjectAltName=IP:127.0.0.1" \
  'extendedKeyUsage=serverAuth' 'basicConstraints=critical,CA:FALSE' > s1.cnf
openssl req -x509 -newkey rsa:3072 -sha256 -days 2 -nodes -keyout s1.key -out s1.crt -config s1.cnf 2>/dev/null
# s2 and s3: a private CA each, and a server certificate signed by it (as scripts/verification/openpencil-e2e/stack.mjs)
for n in 2 3; do
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Throwaway authority $n" \
    -addext "keyUsage=critical,keyCertSign" -keyout ca$n.key -out ca$n.pem 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=127.0.0.1" -keyout s$n.key -out s$n.csr 2>/dev/null
  printf 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' > s$n.ext
  openssl x509 -req -in s$n.csr -CA ca$n.pem -CAkey ca$n.key -days 2 -extfile s$n.ext -out s$n.crt 2>/dev/null
done
chmod 600 ./*.key
