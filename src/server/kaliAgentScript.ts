export function buildKaliLinuxSetupScript(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const agentPyUrl = `${cleanBase}/api/real-pc-agent.py`;

  return `#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# J.A.R.V.I.S. — Real Kali Linux / Debian Live MCP Agent Installer & Runner
# Usage:
#   curl -sL "${cleanBase}/api/kali-agent.sh" | bash
#   OR:
#   chmod +x jarvis-kali-agent.sh && ./jarvis-kali-agent.sh
# Options:
#   --background   Run agent in background (nohup)
#   --service      Install & start systemd --user service (auto-start on login)
#   --stop         Stop background / systemd agent
# ==============================================================================

BASE_URL="${cleanBase}"
AGENT_PY_URL="${agentPyUrl}"
INSTALL_DIR="\${HOME}/.jarvis-agent"
VENV_DIR="\${INSTALL_DIR}/venv"
AGENT_PY="\${INSTALL_DIR}/real-pc-agent.py"
PID_FILE="\${INSTALL_DIR}/agent.pid"
LOG_FILE="\${INSTALL_DIR}/agent.log"

MODE="foreground"
for arg in "$@"; do
  case "$arg" in
    --background|-b) MODE="background" ;;
    --service|-s) MODE="service" ;;
    --stop) MODE="stop" ;;
  esac
done

log() {
  printf '\\033[1;36m[JARVIS-KALI]\\033[0m %s\\n' "$1"
}

warn() {
  printf '\\033[1;33m[OGOHLANTIRISH]\\033[0m %s\\n' "$1"
}

if [ "$MODE" = "stop" ]; then
  if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet jarvis-kali-agent.service 2>/dev/null; then
    systemctl --user stop jarvis-kali-agent.service || true
    log "systemd user servisi to'xtatildi."
  fi
  if [ -f "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID" 2>/dev/null || true
      log "Fon agent (PID: $OLD_PID) to'xtatildi."
    fi
    rm -f "$PID_FILE"
  fi
  pkill -f "real-pc-agent.py" 2>/dev/null || true
  exit 0
fi

# Ensure X11 DISPLAY is configured
if [ -z "\${DISPLAY:-}" ]; then
  export DISPLAY=":0"
  warn "DISPLAY o'rnatilmagan edi, avtomatik DISPLAY=:0 tanlandi."
fi

if [ "\${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  warn "Wayland sessiyasi aniqlandi. To'liq ekran va sichqoncha boshqaruvi uchun X11 (Xorg) sessiyasi tavsiya etiladi."
fi

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    warn "Root yoki sudo topilmadi. Paketlar o'rnatilishi uchun root ruxsati kerak bo'lishi mumkin."
  fi
fi

# Install required OS packages on Kali / Debian / Ubuntu if missing
MISSING_PKGS=()
command -v python3 >/dev/null 2>&1 || MISSING_PKGS+=(python3)
python3 -m venv --help >/dev/null 2>&1 || MISSING_PKGS+=(python3-venv)
python3 -c "import tkinter" >/dev/null 2>&1 || MISSING_PKGS+=(python3-tk)
command -v curl >/dev/null 2>&1 || MISSING_PKGS+=(curl)
command -v scrot >/dev/null 2>&1 || MISSING_PKGS+=(scrot)
command -v xdotool >/dev/null 2>&1 || MISSING_PKGS+=(xdotool)
command -v xclip >/dev/null 2>&1 || MISSING_PKGS+=(xclip)
command -v xsel >/dev/null 2>&1 || MISSING_PKGS+=(xsel)
command -v wmctrl >/dev/null 2>&1 || MISSING_PKGS+=(wmctrl)

if [ "\${#MISSING_PKGS[@]}" -gt 0 ]; then
  if command -v apt-get >/dev/null 2>&1; then
    log "Kali/Debian tizim paketlari o'rnatilmoqda: \${MISSING_PKGS[*]}"
    $SUDO apt-get update -qq
    $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "\${MISSING_PKGS[@]}"
  else
    warn "apt-get topilmadi. Quyidagi paketlarni qo'lda o'rnating: \${MISSING_PKGS[*]}"
  fi
fi

mkdir -p "$INSTALL_DIR"

# Create isolated Python venv (avoids Kali PEP 668 externally-managed-environment error)
if [ ! -x "\${VENV_DIR}/bin/python" ]; then
  log "Python virtual muhiti yaratilmoqda: $VENV_DIR"
  python3 -m venv "$VENV_DIR"
fi

VENV_PY="\${VENV_DIR}/bin/python"
VENV_PIP="\${VENV_DIR}/bin/pip"

if ! "$VENV_PY" -c "import mss, PIL, pyautogui, websockets" >/dev/null 2>&1; then
  log "Python agent kutubxonalari o'rnatilmoqda (mss, pillow, pyautogui, websockets)..."
  "$VENV_PIP" install --quiet --upgrade pip
  "$VENV_PIP" install --quiet --upgrade mss pillow pyautogui websockets
fi

log "Agent kodi yuklab olinmoqda: $AGENT_PY_URL"
curl -fsSL "$AGENT_PY_URL" -o "$AGENT_PY"
chmod +x "$AGENT_PY"

# Create reusable launcher helper
cat > "\${INSTALL_DIR}/start-agent.sh" <<EOF
#!/usr/bin/env bash
export DISPLAY="\\\${DISPLAY:-:0}"
exec "\${VENV_PY}" "\${AGENT_PY}"
EOF
chmod +x "\${INSTALL_DIR}/start-agent.sh"

# Stop any stale agent instance
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 0.5
  fi
fi

if [ "$MODE" = "service" ] && command -v systemctl >/dev/null 2>&1; then
  UNIT_DIR="\${HOME}/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "\${UNIT_DIR}/jarvis-kali-agent.service" <<EOF
[Unit]
Description=J.A.R.V.I.S. Real Kali Linux Live MCP Agent
After=graphical-session.target network-online.target

[Service]
Type=simple
Environment=DISPLAY=\${DISPLAY}
ExecStart=\${VENV_PY} \${AGENT_PY}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now jarvis-kali-agent.service
  log "Systemd user servisi (jarvis-kali-agent.service) ishga tushirildi!"
  log "Holatni tekshirish: systemctl --user status jarvis-kali-agent.service"
  exit 0
fi

if [ "$MODE" = "background" ]; then
  nohup "\${VENV_PY}" "\${AGENT_PY}" > "$LOG_FILE" 2>&1 &
  NEW_PID=$!
  echo "$NEW_PID" > "$PID_FILE"
  log "Kali Linux Agent fonda ishga tushirildi (PID: $NEW_PID)."
  log "Loglar: tail -f $LOG_FILE"
  log "To'xtatish: $0 --stop"
  exit 0
fi

log "Kali Linux Agent ishga tushmoqda (to'xtatish uchun Ctrl+C)..."
exec "\${VENV_PY}" "\${AGENT_PY}"
`;
}
