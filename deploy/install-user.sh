#!/usr/bin/env bash
# Run after extracting the application archive into ~/lk-media-observer.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
lan=${1:?server IPv4}
trusted=${2:?console IPv4}
deps=${3:?directory with extracted tools}
unit=$HOME/.config/systemd/user
mkdir -p "$unit" state/{ch,prom,grafana} deploy/targets tools
if [ ! -x tools/clickhouse ];then
  cp "$deps/clickhouse" tools/
  cp "$deps/prom/usr/bin/prometheus" tools/
  dpkg-deb -x "$deps/grafana.deb" tools/grafana
fi
chmod +x bin/observer
if [[ ! -s state/keys.env ]];then
  for key in OBSERVER_INGEST_KEY OBSERVER_ADMIN_KEY CLICKHOUSE_PASSWORD GF_SECURITY_ADMIN_PASSWORD;do
    echo "$key=$(openssl rand -hex 32)"
  done > state/keys.env
fi
source state/keys.env
cat >state/ch/config.xml <<EOF
<clickhouse>
<logger><level>warning</level><console>true</console></logger>
<listen_host>127.0.0.1</listen_host><http_port>18123</http_port><tcp_port>19000</tcp_port>
<path>$root/state/ch/db/</path><tmp_path>$root/state/ch/tmp/</tmp_path>
<user_files_path>$root/state/ch/files/</user_files_path>
<users_config>users.xml</users_config><default_profile>default</default_profile>
<max_server_memory_usage>3221225472</max_server_memory_usage>
<mark_cache_size>134217728</mark_cache_size><uncompressed_cache_size>67108864</uncompressed_cache_size>
</clickhouse>
EOF
cat >state/ch/users.xml <<EOF
<clickhouse><profiles><default><max_threads>4</max_threads><max_memory_usage>1610612736</max_memory_usage></default></profiles>
<users><default><password>$CLICKHOUSE_PASSWORD</password><networks><ip>127.0.0.1</ip></networks><profile>default</profile><quota>default</quota></default></users><quotas><default/></quotas></clickhouse>
EOF
cat >state/observer.env <<EOF
OBSERVER_ADDR=$lan:8790
OBSERVER_LOOPBACK=127.0.0.1:18790
OBSERVER_TRUSTED_IP=$trusted
CLICKHOUSE_URL=http://127.0.0.1:18123
OBSERVER_GRAFANA=http://127.0.0.1:13000
EOF
cat >state/grafana.env <<EOF
GF_SERVER_HTTP_ADDR=127.0.0.1
GF_SERVER_HTTP_PORT=13000
GF_SERVER_ROOT_URL=http://$lan:8790/grafana/
GF_SERVER_SERVE_FROM_SUB_PATH=true
GF_AUTH_ANONYMOUS_ENABLED=true
GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer
GF_AUTH_DISABLE_LOGIN_FORM=true
GF_USERS_ALLOW_SIGN_UP=false
GF_ANALYTICS_REPORTING_ENABLED=false
GF_ANALYTICS_CHECK_FOR_UPDATES=false
GF_PLUGINS_PREINSTALL_DISABLED=true
GF_PATHS_DATA=$root/state/grafana
GF_PATHS_LOGS=$root/state/grafana
GF_PATHS_PLUGINS=$root/state/grafana/plugins
GF_PATHS_PROVISIONING=$root/deploy/provisioning
OBSERVER_DASHBOARDS=$root/deploy/dashboards
PROMETHEUS_URL=http://127.0.0.1:19090
EOF
service(){
 local name=$1 run=$2 extra=${3:-}
 cat >"$unit/lko-$name.service" <<EOF
[Unit]
Description=LiveKit Observer $name
StartLimitIntervalSec=0
[Service]
WorkingDirectory=$root
$extra
ExecStart=$run
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=default.target
EOF
}
service ch "$root/tools/clickhouse server --config-file=$root/state/ch/config.xml"
service prom "$root/tools/prometheus --config.file=$root/deploy/prometheus.yml --web.listen-address=127.0.0.1:19090 --storage.tsdb.path=$root/state/prom --storage.tsdb.retention.time=14d"
service grafana "$root/tools/grafana/usr/share/grafana/bin/grafana server --homepath=$root/tools/grafana/usr/share/grafana" "EnvironmentFile=$root/state/grafana.env
Environment=GF_SECURITY_ADMIN_PASSWORD=$GF_SECURITY_ADMIN_PASSWORD"
service collector "$root/bin/observer" "EnvironmentFile=$root/state/keys.env
EnvironmentFile=$root/state/observer.env
EnvironmentFile=-$root/state/livekit.env"
systemctl --user daemon-reload
systemctl --user enable --now lko-{ch,prom,grafana,collector}.service
sleep 4
systemctl --user restart lko-collector
sleep 2
systemctl --user is-active lko-{ch,prom,grafana,collector}.service
curl -fsS http://127.0.0.1:18790/healthz
