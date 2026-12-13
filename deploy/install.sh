#!/usr/bin/env bash
# SIUT — one-command installer for Debian 12.
# Safe to re-run: it updates the app and keeps the database, secrets and certificates.
#
#   curl -fsSL https://raw.githubusercontent.com/raghadaljohani140-ctrl/siut/main/deploy/install.sh | sudo bash -s -- --email you@example.com
#
# Options:
#   --domain NAME        default: siut.duckdns.org
#   --email ADDRESS      e-mail for Let's Encrypt notices (optional but recommended)
#   --repo URL           default: https://github.com/raghadaljohani140-ctrl/siut.git
#   --branch NAME        default: main
#   --duckdns-token TOK  keep the DuckDNS record pointed at this server (optional)
#   --no-ssl             skip the HTTPS certificate (not recommended)
set -Eeuo pipefail

DOMAIN="siut.duckdns.org"
EMAIL=""
REPO="https://github.com/raghadaljohani140-ctrl/siut.git"
BRANCH="main"
DUCKDNS_TOKEN=""
WITH_SSL=1
public_ip=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --duckdns-token) DUCKDNS_TOKEN="$2"; shift 2 ;;
    --no-ssl) WITH_SSL=0; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

APP_DIR=/opt/siut
DATA_DIR=/var/lib/siut
ETC_DIR=/etc/siut
BACKUP_DIR=/var/backups/siut
APP_USER=siut
DEPLOY_USER=siut-deploy
PORT=3000

log()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mXX %s\033[0m\n' "$*" >&2; exit 1; }
trap 'die "Failed at line $LINENO. Fix the error above and run the same command again."' ERR

[[ $EUID -eq 0 ]] || die "Run as root (use sudo)."
if [[ -n "$EMAIL" && ! "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  warn "'$EMAIL' is not a valid e-mail; continuing without one."; EMAIL=""
fi
. /etc/os-release
[[ "${ID:-}" == "debian" ]] || warn "This script targets Debian 12; detected ${PRETTY_NAME:-unknown}."

# ---------------------------------------------------------------- packages
log "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
if ss -ltnpH "( sport = :80 or sport = :443 )" | grep -q '"caddy"'; then
  # Caddy owns ports 80/443 here: it will serve SIUT, so Nginx and Certbot are not needed.
  apt-get install -y curl ca-certificates gnupg git sqlite3 dnsutils poppler-utils
else
  apt-get install -y curl ca-certificates gnupg git nginx sqlite3 certbot python3-certbot-nginx dnsutils poppler-utils
fi

need_node=1
if command -v node >/dev/null; then
  v=$(node -p 'process.versions.node')
  if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then need_node=0; fi
  [[ $need_node -eq 1 ]] && warn "Node $v is too old; installing Node 22."
fi
if [[ $need_node -eq 1 ]]; then
  log "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

# ---------------------------------------------------------------- users & dirs
log "Preparing users and folders"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR"
install -d -o root -g "$APP_USER" -m 750 "$ETC_DIR"
install -d -o root -g root -m 700 "$BACKUP_DIR"

# ---------------------------------------------------------------- code
log "Fetching the application ($REPO @ $BRANCH)"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  git -C "$APP_DIR" reset --hard --quiet "origin/$BRANCH"
else
  rm -rf "$APP_DIR"
  git clone --quiet --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
git config --global --add safe.directory "$APP_DIR" || true
chown -R root:"$APP_USER" "$APP_DIR"
chmod -R g+rX,o-rwx "$APP_DIR"
echo "$BRANCH" > "$ETC_DIR/branch"

log "Running the test suite"
(cd "$APP_DIR" && node --disable-warning=ExperimentalWarning --test test/*.test.js) >/tmp/siut-test.log 2>&1 \
  || { cat /tmp/siut-test.log; die "Tests failed — not deploying."; }

# ---------------------------------------------------------------- port (never take a port another app uses)
if [[ -f "$ETC_DIR/siut.env" ]] && grep -q '^PORT=' "$ETC_DIR/siut.env"; then
  PORT=$(grep '^PORT=' "$ETC_DIR/siut.env" | cut -d= -f2)
else
  PORT=""
  for p in 3000 3100 3200 3300 3400; do
    ss -ltnH "( sport = :$p )" | grep -q . || { PORT=$p; break; }
  done
  [[ -n "$PORT" ]] || die "No free port found for the app."
fi
echo "App port: $PORT"

# ---------------------------------------------------------------- config (created once, never overwritten)
if [[ ! -f "$ETC_DIR/siut.env" ]]; then
  log "Creating $ETC_DIR/siut.env"
  cat > "$ETC_DIR/siut.env" <<EOF
# SIUT settings — edit, then: systemctl restart siut
PORT=$PORT
HOST=127.0.0.1
DB_FILE=$DATA_DIR/siut.db
COOKIE_SECURE=true
# Set to false to stop new sign-ups
ALLOW_SIGNUP=true
# Optional: AI writing for summaries, cover letters and answers
ANTHROPIC_API_KEY=
AI_MODEL=claude-sonnet-5-5
EOF
fi
[[ $WITH_SSL -eq 0 ]] && sed -i 's/^COOKIE_SECURE=.*/COOKIE_SECURE=false/' "$ETC_DIR/siut.env"
chown root:"$APP_USER" "$ETC_DIR/siut.env"; chmod 640 "$ETC_DIR/siut.env"

# ---------------------------------------------------------------- systemd
log "Installing the systemd service"
cat > /etc/systemd/system/siut.service <<EOF
[Unit]
Description=SIUT job application assistant
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ETC_DIR/siut.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning $APP_DIR/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now siut
systemctl restart siut

for i in $(seq 1 20); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null || { journalctl -u siut -n 50 --no-pager; die "App did not start."; }

# ---------------------------------------------------------------- helper commands
log "Installing update and backup commands"
cat > /usr/local/bin/siut-backup <<EOF
#!/usr/bin/env bash
set -euo pipefail
ts=\$(date +%Y%m%d-%H%M%S)
[[ -f $DATA_DIR/siut.db ]] || exit 0
sqlite3 $DATA_DIR/siut.db ".backup '$BACKUP_DIR/siut-\$ts.db'"
gzip -f "$BACKUP_DIR/siut-\$ts.db"
find $BACKUP_DIR -name 'siut-*.db.gz' -mtime +14 -delete
echo "Backup: $BACKUP_DIR/siut-\$ts.db.gz"
EOF

cat > /usr/local/bin/siut-update <<EOF
#!/usr/bin/env bash
# Pull the latest code, test it, restart; roll back automatically if the app does not come up.
set -euo pipefail
cd $APP_DIR
branch=\$(cat $ETC_DIR/branch 2>/dev/null || echo main)
prev=\$(git rev-parse HEAD)
command -v pdftotext >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y poppler-utils >/dev/null 2>&1 || true
/usr/local/bin/siut-backup || true
git fetch --quiet origin "\$branch"
git reset --hard --quiet "origin/\$branch"
chown -R root:$APP_USER $APP_DIR; chmod -R g+rX,o-rwx $APP_DIR
if ! node --disable-warning=ExperimentalWarning --test test/*.test.js >/tmp/siut-test.log 2>&1; then
  cat /tmp/siut-test.log; git reset --hard --quiet "\$prev"; echo "Tests failed — kept \$prev"; exit 1
fi
systemctl restart siut
for i in \$(seq 1 20); do curl -fsS http://127.0.0.1:$PORT/api/health >/dev/null 2>&1 && { echo "Deployed \$(git rev-parse --short HEAD)"; exit 0; }; sleep 1; done
echo "Health check failed — rolling back to \$prev"
git reset --hard --quiet "\$prev"; systemctl restart siut; exit 1
EOF
chmod 755 /usr/local/bin/siut-backup /usr/local/bin/siut-update

cat > /etc/systemd/system/siut-backup.service <<EOF
[Unit]
Description=SIUT database backup
[Service]
Type=oneshot
ExecStart=/usr/local/bin/siut-backup
EOF
cat > /etc/systemd/system/siut-backup.timer <<EOF
[Unit]
Description=Daily SIUT database backup
[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now siut-backup.timer

# ---------------------------------------------------------------- DuckDNS
if [[ -n "$DUCKDNS_TOKEN" ]]; then
  log "Keeping DuckDNS ($DOMAIN) pointed at this server"
  sub="${DOMAIN%%.duckdns.org}"
  printf 'SUB=%s\nTOKEN=%s\n' "$sub" "$DUCKDNS_TOKEN" > "$ETC_DIR/duckdns.env"; chmod 600 "$ETC_DIR/duckdns.env"
  cat > /usr/local/bin/siut-duckdns <<'EOF'
#!/usr/bin/env bash
. /etc/siut/duckdns.env
curl -fsS "https://www.duckdns.org/update?domains=${SUB}&token=${TOKEN}&ip=" -o /dev/null
EOF
  chmod 700 /usr/local/bin/siut-duckdns
  echo "*/5 * * * * root /usr/local/bin/siut-duckdns" > /etc/cron.d/siut-duckdns
  /usr/local/bin/siut-duckdns && sleep 5 || warn "DuckDNS update failed — check the token."
fi

# ---------------------------------------------------------------- web server
# If Caddy already serves ports 80/443 (other sites on this server), add SIUT to Caddy
# instead of Nginx. Caddy issues and renews the HTTPS certificate by itself.
USE_CADDY=0
scheme_override=""
if ss -ltnpH "( sport = :80 or sport = :443 )" | grep -q '"caddy"'; then USE_CADDY=1; fi

if [[ $USE_CADDY -eq 1 ]]; then
  log "Caddy already serves this server - adding $DOMAIN to Caddy (other sites stay as they are)"
  CADDYFILE=/etc/caddy/Caddyfile
  [[ -f $CADDYFILE ]] || die "Caddy is running but $CADDYFILE was not found. Send a screenshot of: systemctl cat caddy"
  # Nginx cannot share ports 80/443 with Caddy: make sure it never starts.
  systemctl disable --now nginx >/dev/null 2>&1 || true
  rm -f /etc/nginx/sites-enabled/siut
  backup="$CADDYFILE.bak-siut-$(date +%Y%m%d%H%M%S)"
  cp -a "$CADDYFILE" "$backup"
  # Replace our own block if it exists, otherwise append it.
  sed -i '/^# >>> siut >>>$/,/^# <<< siut <<<$/d' "$CADDYFILE"
  printf '\n# >>> siut >>>\n%s {\n\tencode gzip\n\treverse_proxy 127.0.0.1:%s\n}\n# <<< siut <<<\n' "$DOMAIN" "$PORT" >> "$CADDYFILE"
  if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/tmp/caddy-validate.log 2>&1; then
    cp -a "$backup" "$CADDYFILE"
    cat /tmp/caddy-validate.log
    die "Caddy rejected the new config - restored the original Caddyfile, nothing changed."
  fi
  systemctl reload caddy
  WITH_SSL=0   # certificate handled by Caddy
  scheme_override=https
  public_ip=$(curl -fsS -4 https://api.ipify.org || true)
  dns_ip=$(dig +short A "$DOMAIN" @1.1.1.1 | tail -n1)
  echo "Server IP: ${public_ip:-unknown} - $DOMAIN points to: ${dns_ip:-nothing}"
  if [[ -n "$public_ip" && "$dns_ip" != "$public_ip" ]]; then
    warn "$DOMAIN does not point to this server yet - set it at https://www.duckdns.org; Caddy gets the certificate as soon as it does."
  fi
  sleep 8
else
log "Configuring Nginx for $DOMAIN"
cat > /etc/nginx/sites-available/siut <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 2m;
    server_tokens off;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 90s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/siut /etc/nginx/sites-enabled/siut
# Remove only the stock welcome page, never a site someone configured.
if [[ -L /etc/nginx/sites-enabled/default ]] && grep -q "Default server configuration" /etc/nginx/sites-available/default 2>/dev/null; then
  rm -f /etc/nginx/sites-enabled/default
fi
nginx -t
systemctl enable nginx
systemctl reload nginx || systemctl restart nginx

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full' >/dev/null
fi

# ---------------------------------------------------------------- HTTPS
if [[ $WITH_SSL -eq 1 ]]; then
  log "Checking DNS for $DOMAIN"
  public_ip=$(curl -fsS -4 https://api.ipify.org || true)
  dns_ip=$(dig +short A "$DOMAIN" @1.1.1.1 | tail -n1)
  echo "Server IP: ${public_ip:-unknown} — $DOMAIN points to: ${dns_ip:-nothing}"
  if [[ -n "$public_ip" && "$dns_ip" != "$public_ip" ]]; then
    warn "$DOMAIN does not point to this server yet. Set the IP at https://www.duckdns.org (or pass --duckdns-token), then run this command again."
    WITH_SSL=0
  fi
fi

if [[ $WITH_SSL -eq 1 ]]; then
  log "Requesting the Let's Encrypt certificate"
  if [[ -n "$EMAIL" ]]; then acct=(--email "$EMAIL"); else acct=(--register-unsafely-without-email); fi
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos "${acct[@]}" --redirect --keep-until-expiring
  nginx -t && systemctl reload nginx
  systemctl enable --now certbot.timer 2>/dev/null || true
fi
fi

# ---------------------------------------------------------------- GitHub Actions deploy access
log "Preparing the GitHub Actions deploy account"
id "$DEPLOY_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$DEPLOY_USER"
echo "$DEPLOY_USER ALL=(root) NOPASSWD: /usr/local/bin/siut-update" > /etc/sudoers.d/siut-deploy
chmod 440 /etc/sudoers.d/siut-deploy
visudo -cf /etc/sudoers.d/siut-deploy >/dev/null
key=/root/siut-actions-key
if [[ ! -f $key ]]; then ssh-keygen -q -t ed25519 -N "" -C "github-actions-siut" -f "$key"; fi
install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 700 "/home/$DEPLOY_USER/.ssh"
# The key can only run the update command — nothing else.
echo "command=\"sudo /usr/local/bin/siut-update\",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty $(cat $key.pub)" \
  > "/home/$DEPLOY_USER/.ssh/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"; chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"

# ---------------------------------------------------------------- final check
log "Final check"
scheme=http; [[ $WITH_SSL -eq 1 || "$scheme_override" == https ]] && scheme=https
if curl -fsS --max-time 15 "$scheme://$DOMAIN/api/health"; then
  echo; log "SIUT is live at $scheme://$DOMAIN"
else
  warn "The app runs locally but $scheme://$DOMAIN is not reachable from here yet (DNS or firewall: open ports 80 and 443)."
fi

cat <<EOF

------------------------------------------------------------------
 Useful commands
   systemctl status siut         app status
   journalctl -u siut -f         live logs
   sudo siut-update              deploy the latest code from GitHub
   sudo siut-backup              back up the database now ($BACKUP_DIR)
   nano $ETC_DIR/siut.env        settings (AI key, sign-ups)

 Automatic deploys from GitHub Actions — add these repository secrets
 (GitHub → Settings → Secrets and variables → Actions):
   SSH_HOST = ${public_ip:-<server IP>}
   SSH_USER = $DEPLOY_USER
   SSH_KEY  = output of:  sudo cat $key
------------------------------------------------------------------
EOF
