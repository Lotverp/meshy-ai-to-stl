#!/usr/bin/env bash
set -euo pipefail

HOST_NAME="com.meshy_to_stl.updater"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPDATER_PATH="${SCRIPT_DIR}/updater.py"

EXT_ID="${1:-}"
if [[ -z "${EXT_ID}" ]]; then
  read -r -p "Inserisci l'ID dell'estensione (da chrome://extensions): " EXT_ID
fi

if [[ ! "${EXT_ID}" =~ ^[a-p]{32}$ ]]; then
  echo "Errore: ID estensione non valido (${EXT_ID}). Deve essere di 32 lettere a-p." >&2
  exit 1
fi

chmod +x "${UPDATER_PATH}"

MANIFEST_JSON=$(cat <<EOF
{
  "name": "${HOST_NAME}",
  "description": "One-click auto-updater for Meshy To STL",
  "path": "${UPDATER_PATH}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${EXT_ID}/"
  ]
}
EOF
)

TARGETS=(
  "${HOME}/.config/google-chrome/NativeMessagingHosts"
  "${HOME}/.config/chromium/NativeMessagingHosts"
  "${HOME}/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "${HOME}/.config/microsoft-edge/NativeMessagingHosts"
  "${HOME}/.config/vivaldi/NativeMessagingHosts"
)

INSTALLED=0
for dir in "${TARGETS[@]}"; do
  parent="$(dirname "${dir}")"
  if [[ -d "${parent}" ]]; then
    mkdir -p "${dir}"
    echo "${MANIFEST_JSON}" > "${dir}/${HOST_NAME}.json"
    echo "Registrato in: ${dir}/${HOST_NAME}.json"
    INSTALLED=$((INSTALLED + 1))
  fi
done

if [[ "${INSTALLED}" -eq 0 ]]; then
  mkdir -p "${TARGETS[0]}"
  echo "${MANIFEST_JSON}" > "${TARGETS[0]}/${HOST_NAME}.json"
  echo "Registrato in: ${TARGETS[0]}/${HOST_NAME}.json"
fi

echo "Completato! Ora puoi ricaricare l'estensione e usare 'Aggiorna' in un clic."
