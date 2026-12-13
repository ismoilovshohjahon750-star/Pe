export function buildPhoneSetupScript(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const phonePyUrl = `${cleanBase}/api/real-phone-agent.py`;

  return `#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# J.A.R.V.I.S. — Real Android Phone Agent (ADB + Auto ADB-less Fallback)
# Works on:
#   1) Android directly inside Termux (Wireless Debugging ADB, Shizuku/Root, or ADB-less mode)
#   2) Kali Linux / Debian / Ubuntu / macOS via USB or Wi-Fi ADB
# Usage:
#   curl -sL "${cleanBase}/api/phone-agent.sh" -o ~/jarvis-phone-agent.sh && chmod +x ~/jarvis-phone-agent.sh && ~/jarvis-phone-agent.sh
# Options:
#   --no-adb       Start directly in ADB-less (no-adb) mode
#   --background   Run phone agent in background (nohup)
#   --stop         Stop background phone agent
# ==============================================================================

BASE_URL="${cleanBase}"
PHONE_PY_URL="${phonePyUrl}"
INSTALL_DIR="\${HOME}/.jarvis-phone"
VENV_DIR="\${INSTALL_DIR}/venv"
AGENT_PY="\${INSTALL_DIR}/real-phone-agent.py"
PID_FILE="\${INSTALL_DIR}/agent.pid"
LOG_FILE="\${INSTALL_DIR}/agent.log"

MODE="foreground"
FORCE_NO_ADB=0
for arg in "$@"; do
  case "$arg" in
    --background|-b) MODE="background" ;;
    --stop) MODE="stop" ;;
    --no-adb) FORCE_NO_ADB=1 ;;
  esac
done

log() {
  printf '\\033[1;36m[JARVIS-PHONE]\\033[0m %s\\n' "$1"
}

warn() {
  printf '\\033[1;33m[OGOHLANTIRISH]\\033[0m %s\\n' "$1"
}

if [ "$MODE" = "stop" ]; then
  if [ -f "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID" 2>/dev/null || true
      log "Telefon agenti to'xtatildi (PID: $OLD_PID)."
    fi
    rm -f "$PID_FILE"
  fi
  pkill -f "real-phone-agent.py" 2>/dev/null || true
  exit 0
fi

IS_TERMUX=0
if [ -d "/data/data/com.termux" ] || [ -n "\${TERMUX_VERSION:-}" ]; then
  IS_TERMUX=1
fi

ADB_AVAILABLE=1
if [ "$FORCE_NO_ADB" -eq 1 ]; then
  ADB_AVAILABLE=0
fi

if [ "$IS_TERMUX" -eq 1 ]; then
  log "Termux (Android) muhiti aniqlandi. Kerakli paketlar tekshirilmoqda..."
  NEED_PKG=0
  NEED_UPGRADE=0
  command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1 || NEED_PKG=1
  if [ "$ADB_AVAILABLE" -eq 1 ]; then
    if ! command -v adb >/dev/null 2>&1; then
      NEED_PKG=1
    elif ! adb version >/dev/null 2>&1; then
      warn "Termux 'adb' kutubxonasida moslik xatoligi (libc++/openssl) aniqlandi — yangilashga harakat qilinmoqda..."
      NEED_UPGRADE=1
    fi
  fi
  if command -v curl >/dev/null 2>&1 && ! curl --version >/dev/null 2>&1; then
    warn "Termux 'curl' kutubxonasi eskirgan (openssl mos emas) — yangilanmoqda..."
    NEED_UPGRADE=1
  fi
  if [ "$NEED_UPGRADE" -eq 1 ]; then
    pkg update -y || true
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" || pkg upgrade -y || true
    NEED_PKG=1
  fi
  if [ "$NEED_PKG" -eq 1 ]; then
    pkg update -y || true
    pkg install -y libc++ openssl python android-tools libjpeg-turbo zlib || pkg install -y python libjpeg-turbo zlib || true
  fi
  if [ "$ADB_AVAILABLE" -eq 1 ]; then
    if ! command -v adb >/dev/null 2>&1 || ! adb version >/dev/null 2>&1; then
      ADB_AVAILABLE=0
      warn "ADB ishlamadi — avtomatik ravishda ADB-siz rejimga o'tilmoqda!"
    fi
  fi
  PY_BIN="$(command -v python3 || command -v python)"
else
  SUDO=""
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi
  MISSING_PKGS=()
  command -v python3 >/dev/null 2>&1 || MISSING_PKGS+=(python3)
  python3 -m venv --help >/dev/null 2>&1 || MISSING_PKGS+=(python3-venv)
  if [ "$ADB_AVAILABLE" -eq 1 ]; then
    command -v adb >/dev/null 2>&1 || MISSING_PKGS+=(android-tools-adb)
  fi
  if [ "\${#MISSING_PKGS[@]}" -gt 0 ]; then
    if command -v apt-get >/dev/null 2>&1; then
      log "Tizim paketlari o'rnatilmoqda: \${MISSING_PKGS[*]}"
      $SUDO apt-get update -qq || true
      $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "\${MISSING_PKGS[@]}" || true
    else
      warn "Quyidagi paketlarni o'rnating: \${MISSING_PKGS[*]}"
    fi
  fi
  if [ "$ADB_AVAILABLE" -eq 1 ] && { ! command -v adb >/dev/null 2>&1 || ! adb version >/dev/null 2>&1; }; then
    ADB_AVAILABLE=0
    warn "ADB topilmadi yoki ishlamadi — avtomatik ravishda ADB-siz rejimga o'tilmoqda!"
  fi
  PY_BIN="$(command -v python3)"
fi

download_file() {
  URL="$1"
  DEST="$2"
  if command -v curl >/dev/null 2>&1 && curl -fsSL "$URL" -o "$DEST" 2>/dev/null; then
    return 0
  fi
  if command -v wget >/dev/null 2>&1 && wget -qO "$DEST" "$URL" 2>/dev/null; then
    return 0
  fi
  "$PY_BIN" - "$URL" "$DEST" <<'PYEOF'
import sys, urllib.request
req = urllib.request.Request(sys.argv[1], headers={"User-Agent": "jarvis-phone-agent/1.0"})
with urllib.request.urlopen(req, timeout=30) as resp:
    data = resp.read()
with open(sys.argv[2], "wb") as f:
    f.write(data)
PYEOF
}

mkdir -p "$INSTALL_DIR"

if [ ! -x "\${VENV_DIR}/bin/python" ]; then
  log "Python virtual muhiti yaratilmoqda: $VENV_DIR"
  "$PY_BIN" -m venv "$VENV_DIR"
fi

VENV_PY="\${VENV_DIR}/bin/python"
VENV_PIP="\${VENV_DIR}/bin/pip"

if ! "$VENV_PY" -c "import PIL, websockets" >/dev/null 2>&1; then
  log "Python kutubxonalari o'rnatilmoqda (pillow, websockets)..."
  "$VENV_PIP" install --quiet --upgrade pip || true
  "$VENV_PIP" install --quiet --upgrade pillow websockets
fi

log "Telefon agenti yuklab olinmoqda: $PHONE_PY_URL"
download_file "$PHONE_PY_URL" "$AGENT_PY"
chmod +x "$AGENT_PY"

export JARVIS_NO_ADB=0
if [ "$ADB_AVAILABLE" -eq 1 ]; then
  adb start-server >/dev/null 2>&1 || true
  if [ -n "\${ADB_TARGET:-}" ]; then
    log "ADB manziliga ulanilmoqda: \${ADB_TARGET}"
    adb connect "\${ADB_TARGET}" || true
  fi

  READY_DEVICES="$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device" {print $1}' || true)"
  if [ -z "$READY_DEVICES" ]; then
    # Auto-probe local TCP/IP ADB (e.g. opened via Shizuku 'adb tcpip 5555')
    adb connect 127.0.0.1:5555 >/dev/null 2>&1 || true
    if command -v tailscale >/dev/null 2>&1; then
      TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
      if [ -n "$TS_IP" ]; then
        adb connect "\${TS_IP}:5555" >/dev/null 2>&1 || true
      fi
    fi
    READY_DEVICES="$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device" {print $1}' || true)"
  fi

  if [ -z "$READY_DEVICES" ]; then
    warn "Ulangan ADB qurilma topilmadi (adb devices bo'sh)."
    if [ -t 0 ]; then
      printf "ADB IP:PORT kiriting (masalan 100.x.x.x:5555, 192.168.1.10:37193 yoki ADB-siz rejim uchun Enter): "
      read -r -t 10 INPUT_TARGET || true
      echo ""
      if [ -n "\${INPUT_TARGET:-}" ]; then
        export ADB_TARGET="$INPUT_TARGET"
        adb connect "$ADB_TARGET" || true
        READY_DEVICES="$(adb devices 2>/dev/null | awk 'NR>1 && $2=="device" {print $1}' || true)"
      fi
    fi
    if [ -z "$READY_DEVICES" ]; then
      export JARVIS_NO_ADB=1
      log "ADB ulanmadi — avtomatik ravishda ADB-siz rejim (JARVIS_NO_ADB=1) faollashtirildi!"
    fi
  else
    log "ADB qurilma ulandi: $READY_DEVICES"
  fi
else
  export JARVIS_NO_ADB=1
  log "ADB-siz rejim faollashtirildi (JARVIS_NO_ADB=1)."
fi

# Stop any stale instance
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 0.4
  fi
fi

if [ "$MODE" = "background" ]; then
  nohup env JARVIS_NO_ADB="$JARVIS_NO_ADB" "\${VENV_PY}" "\${AGENT_PY}" > "$LOG_FILE" 2>&1 &
  NEW_PID=$!
  echo "$NEW_PID" > "$PID_FILE"
  log "Telefon agenti fonda ishga tushdi (PID: $NEW_PID, ADB-siz=$JARVIS_NO_ADB)."
  log "Loglar: tail -f $LOG_FILE"
  log "To'xtatish: $0 --stop"
  exit 0
fi

log "Telefon agenti ishga tushmoqda (ADB-siz=$JARVIS_NO_ADB, to'xtatish uchun Ctrl+C)..."
exec env JARVIS_NO_ADB="$JARVIS_NO_ADB" "\${VENV_PY}" "\${AGENT_PY}"
`;
}
