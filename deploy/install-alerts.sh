#!/usr/bin/env bash
# Install an optional local notification path without restarting ClickHouse or the collector.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$(pwd -P)
unit="$HOME/.config/systemd/user"
[[ $root != *" "* && -d state && -x bin/alertlog && -x tools/alertmanager ]]
test -x tools/amtool
tools/amtool check-config deploy/alertmanager.yml
mkdir -p "$unit" deploy/alertmanagers state/alertmanager
write_unit() {
  local name="$1" run="$2"
  cat >"$unit/lko-$name.service" <<EOF
[Unit]
Description=LiveKit Observer $name
[Service]
WorkingDirectory=$root
ExecStart=$run
NoNewPrivileges=true
UMask=0077
Restart=on-failure
RestartSec=4s
[Install]
WantedBy=default.target
EOF
}
write_unit alertlog "$root/bin/alertlog"
write_unit alertmanager "$root/tools/alertmanager --config.file=$root/deploy/alertmanager.yml --storage.path=$root/state/alertmanager --web.listen-address=127.0.0.1:19093 --cluster.listen-address="
systemctl --user daemon-reload
systemctl --user enable --now lko-alertlog.service lko-alertmanager.service
systemctl --user restart lko-alertlog.service lko-alertmanager.service
curl -fsS --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:19093/-/ready
printf '[{"targets":["127.0.0.1:19093"]}]\n' >deploy/alertmanagers/local.json.tmp
mv deploy/alertmanagers/local.json.tmp deploy/alertmanagers/local.json
systemctl --user kill --kill-whom=main --signal=HUP lko-prom.service
systemctl --user is-active lko-{prom,alertmanager,alertlog}.service
