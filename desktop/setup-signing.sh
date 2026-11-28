#!/bin/bash
# Create a stable code-signing identity for DeepSeeker.
#
# The app is rebuilt and re-signed constantly. An ad-hoc signature (`codesign -s -`)
# has no certificate to pin, so macOS records each permission grant against the
# binary's cdhash, which changes on every build. The microphone and location
# prompts therefore come back after each rebuild. A certificate makes the
# designated requirement stable — identifier plus certificate CN — so the grant
# keeps matching the new build.
#
# Run once. `build.sh` then picks the identity up automatically.
set -euo pipefail

DIR="$HOME/.config/deepseeker-signing"
KEYCHAIN="$DIR/DeepSeeker.keychain-db"
CN="DeepSeeker Dev"

mkdir -p "$DIR"
chmod 700 "$DIR"

if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -q "\"$CN\""; then
  echo "Signing identity \"$CN\" already in $KEYCHAIN"
  exit 0
fi

# The keychain's own password. It protects the private key, not the app — the
# file is readable only by this user, the same as a build key.
if [ ! -f "$DIR/keychain-password" ]; then
  openssl rand -hex 20 > "$DIR/keychain-password"
  chmod 600 "$DIR/keychain-password"
fi
PW="$(cat "$DIR/keychain-password")"

cat > "$DIR/codesign.cnf" <<EOF
[ req ]
distinguished_name = dn
prompt = no
x509_extensions = codesign
[ dn ]
CN = $CN
[ codesign ]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF

rm -f "$DIR/key.pem" "$DIR/cert.pem" "$DIR/identity.p12"
openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
  -config "$DIR/codesign.cnf" -keyout "$DIR/key.pem" -out "$DIR/cert.pem" 2>/dev/null
chmod 600 "$DIR/key.pem"

# OpenSSL 3 writes a PKCS#12 that Security.framework only reads with -legacy;
# LibreSSL and OpenSSL 1.1 ignore the flag.
openssl pkcs12 -export -legacy -out "$DIR/identity.p12" \
  -inkey "$DIR/key.pem" -in "$DIR/cert.pem" -name "$CN" -passout pass:"$PW" 2>/dev/null ||
  openssl pkcs12 -export -out "$DIR/identity.p12" \
    -inkey "$DIR/key.pem" -in "$DIR/cert.pem" -name "$CN" -passout pass:"$PW"

security create-keychain -p "$PW" "$KEYCHAIN" 2>/dev/null || true
security set-keychain-settings -lut 86400 "$KEYCHAIN"
security unlock-keychain -p "$PW" "$KEYCHAIN"
security import "$DIR/identity.p12" -k "$KEYCHAIN" -P "$PW" -T /usr/bin/codesign -A
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PW" "$KEYCHAIN" >/dev/null

# Keep it on the search list, next to the other signing keychains, so `codesign`
# finds the identity without an explicit --keychain.
CURRENT="$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"$//')"
echo "$CURRENT" | grep -qxF "$KEYCHAIN" ||
  security list-keychains -d user -s $CURRENT "$KEYCHAIN"

echo "Created \"$CN\" in $KEYCHAIN"
