#!/usr/bin/env bash
# Node and curl against the test servers, with one certificate and with the combined file.
set -u
W=/tmp/opguide-7d92/work; cd "$W"
p() { python3 -I -c "import json,sys;print(json.load(open('$W/ports.json'))[sys.argv[1]])" "$1"; }
S1=https://127.0.0.1:$(p s1)/ S2=https://127.0.0.1:$(p s2)/ S3=https://127.0.0.1:$(p s3)/
cat ca2.pem ca3.pem > both-cas.pem          # OpenPencil CA + Chorus CA, the order of the guide
cat ca2.pem s1.crt > selfsigned-and-ca.pem  # OpenPencil CA + the installer-style self-signed Chorus certificate
echo "certificates in both-cas.pem: $(grep -c 'BEGIN CERTIFICATE' both-cas.pem)"
echo "== Node $(node --version), NODE_EXTRA_CA_CERTS = OpenPencil CA only (the guide before this change)"
NODE_EXTRA_CA_CERTS=$W/ca2.pem node /tmp/opguide-7d92/bin/node-client.mjs $S3 $S1 $S2
echo "== Node, NODE_EXTRA_CA_CERTS = both-cas.pem (two private CAs)"
NODE_EXTRA_CA_CERTS=$W/both-cas.pem node /tmp/opguide-7d92/bin/node-client.mjs $S3 $S2
echo "== Node, NODE_EXTRA_CA_CERTS = selfsigned-and-ca.pem (self-signed Chorus certificate + OpenPencil CA)"
NODE_EXTRA_CA_CERTS=$W/selfsigned-and-ca.pem node /tmp/opguide-7d92/bin/node-client.mjs $S1 $S2
echo "== Node, public roots still trusted with the extra file"
NODE_EXTRA_CA_CERTS=$W/both-cas.pem node -e "fetch('https://example.com/').then(r=>console.log('  OK   example.com', r.status), e=>console.log('  FAIL example.com', e.cause?.code))"
echo "== curl $(curl --version | head -1 | cut -d' ' -f2), --cacert"
for pair in "ca2.pem:$S3" "ca2.pem:$S2" "both-cas.pem:$S3" "both-cas.pem:$S2" "selfsigned-and-ca.pem:$S1" "selfsigned-and-ca.pem:$S2"; do
  f=${pair%%:*}; u=${pair#*:}
  out=$(curl -sS --cacert "$W/$f" "$u" 2>&1 | tail -1 | cut -c1-70); echo "  $f -> $(echo "$out" | grep -o "reached [a-z0-9-]*" || echo "FAIL: ${out:0:60}")"
done
