import { MC9_QUERIES } from '../mc9/queries.js';

// PromQL used by the wall. APP_HEALTH_SCORE is the single base definition of
// the 0-9(-10) app health score; prometheus-homelab-rules records the identical
// expression as homelab:app_health_score, which Q.appScore prefers once it exists.
//
// KNOWN GAP: that precomputed metric is defined in a separate repo and still encodes the old
// 0-100 formula. Q.appScore's "or" prefers it when present, so the live wall keeps showing 0-100
// values until that definition is updated to match this expression — this file alone cannot fix it.
import { BENCHMARK_Q, BENCHMARK_SOURCE_AGE_Q } from './benchmarkQueries.js';

const CATALOG = 'group=~".+ · (UI|API)"';
const NODE = 'job="pve_node_exporter"';
// A network mount of another node's own pool reports the same bytes as that pool's own local
// reading under a different device+mountpoint, so it must be excluded here rather than deduped
// after the fact — the storage panel would otherwise count that capacity twice (D3 covers the
// true-shared-device case: one mountpoint, several hosts).
const FS = `${NODE},fstype!~"tmpfs|devtmpfs|overlay|squashfs|ramfs|fuse.*|nsfs|efivarfs|vfat|nfs.?|cifs|smb3|ceph.*|glusterfs"`;

// 0-9 is the normal scale (min(9, round(9 x 24h success ratio))); 10 is reserved for an app that
// had 100% success over the trailing 30d — a second, longer-window ratio decides that bonus tier,
// combined into this one expression so every consumer still makes a single query.
const RATIO_24H = `(sum by (name) (increase(gatus_results_total{${CATALOG},success="true"}[24h])) / sum by (name) (increase(gatus_results_total{${CATALOG}}[24h])))`;
const RATIO_30D = `(sum by (name) (increase(gatus_results_total{${CATALOG},success="true"}[30d])) / sum by (name) (increase(gatus_results_total{${CATALOG}}[30d])))`;

export const APP_HEALTH_SCORE = `
 (${RATIO_30D} == bool 1) * 10
 + (${RATIO_30D} != bool 1) * clamp_max(round(9 * ${RATIO_24H}), 9)`;

const APP_SCORE = `homelab:app_health_score or (${APP_HEALTH_SCORE})`;

// The router's own health check calls every model many times a day; every other caller is real use.
const REAL_USE = 'api_key_alias!="litellm-internal-health-check"';
// One count per finished router request: the +Inf bucket of its latency histogram (_count is unreliable).
const ROUTER_REQUESTS = `litellm_request_total_latency_metric_bucket{le="+Inf",${REAL_USE}}`;
// Each request's own end-to-end time, in seconds, over the last hour of real requests.
const requestTime = (q) => `histogram_quantile(${q}, sum by (model, le) (increase(litellm_request_total_latency_metric_bucket{${REAL_USE}}[1h])))`;
// Each request's mean decode speed, in tok/s. Speed is the inverse of time per token, so the 0.9
// quantile of time is the slow tail: "p90 104 tok/s" means 90% of requests decoded at least that fast.
const decodeSpeed = (q) => `1 / histogram_quantile(${q}, sum by (model_name, le) (increase(vllm:request_time_per_output_token_seconds_bucket[1h])))`;

export const Q = {
  ...MC9_QUERIES,
  ...BENCHMARK_Q,
  ...BENCHMARK_SOURCE_AGE_Q,
  appScore: APP_SCORE,
  // mc3 fleet list: the same per-name score, kept only for names with a Gatus series in the AI
  // catalog category (group "AI · UI" or "AI · API"). Q.appScore carries no group label to filter on.
  aiAppScore: `(${APP_SCORE}) and on (name) group by (name) (gatus_results_total{group=~"AI · .+"})`,
  uptime24h: `100 * sum(increase(gatus_results_total{${CATALOG},success="true"}[24h])) / sum(increase(gatus_results_total{${CATALOG}}[24h]))`,
  nodeCpu: `100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{${NODE},mode="idle"}[2m])))`,
  nodeCores: `count by (instance) (node_cpu_seconds_total{${NODE},mode="idle"})`,
  nodeMem: `100 * (1 - node_memory_MemAvailable_bytes{${NODE}} / node_memory_MemTotal_bytes{${NODE}})`,
  nodeMemTotal: `node_memory_MemTotal_bytes{${NODE}}`,
  nodeLoad: `node_load1{${NODE}}`,
  nodeTemp: `max by (instance) (node_hwmon_temp_celsius{${NODE}})`,
  nodeUptime: `time() - node_boot_time_seconds{${NODE}}`,
  // Busy % per accelerator (0-100), averaged over 5m.
  acceleratorBusy: 'accelerator:busy_percent:avg5m',
  fsSize: `node_filesystem_size_bytes{${FS}}`,
  fsAvail: `node_filesystem_avail_bytes{${FS}}`,
  pveStorageUsed: 'max by (id) (pve_disk_usage_bytes{id=~"storage/.*"})',
  wanRxBytes: 'sum by (port) (rate(unpoller_device_wan_receive_bytes_total[5m]))',
  wanTxBytes: 'sum by (port) (rate(unpoller_device_wan_transmit_bytes_total[5m]))',
  vlanRxBytes: 'sum by (network, vlan, sw_name, ap_name) (rate(unpoller_client_receive_bytes_total[5m]))',
  vlanTxBytes: 'sum by (network, vlan, sw_name, ap_name) (rate(unpoller_client_transmit_bytes_total[5m]))',
  deviceInfo: 'group by (name, model, type) (unpoller_device_info)',
  deviceRxBytes: 'sum by (name) (rate(unpoller_device_receive_bytes_total[5m]))',
  deviceTxBytes: 'sum by (name) (rate(unpoller_device_transmit_bytes_total[5m]))',
  fwFlowEvents: 'sum by (in_vlan, out_vlan, action) (rate(unifi_fw_events_total[5m]))',
  fwWanDrops: 'sum by (country_code, country) (rate(unifi_wan_drops_total[5m]))',
  fwRuleEvents: 'sum by (rule, action) (rate(unifi_fw_events_total[5m]))',
  llmState: 'max by (litellm_model_name) (litellm_deployment_state)',
  llmLocalModels: `group by (model) (increase(litellm_total_tokens_metric_total{tag_telemetry_billing_class_local="true",${REAL_USE}}[4d]) > 0)`,
  // MC1 and MC3 model lists: a model is listed once it served a real request in the last 4d. An
  // hour with no request leaves the percentiles with no row for that model: idle, not an error.
  llmUsed4d: `sum by (model) (increase(${ROUTER_REQUESTS}[4d])) > 0`,
  llmRequests1h: `sum by (model) (increase(${ROUTER_REQUESTS}[1h]))`,
  llmRequestP50: requestTime(0.5),
  llmRequestP90: requestTime(0.9),
  llmRequestP99: requestTime(0.99),
  llmTtftP50: `histogram_quantile(0.5, sum by (model, le) (increase(litellm_llm_api_time_to_first_token_metric_bucket{${REAL_USE}}[1h])))`,
  llmDecodeP50: decodeSpeed(0.5),
  llmDecodeP90: decodeSpeed(0.9),
  llmDecodeP99: decodeSpeed(0.99),
  // Unix time of each model's last real request.
  llmLastRequest: `tlast_change_over_time(sum by (model) (${ROUTER_REQUESTS})[4d:1m])`,
  // mc3
  llmTokensToday: `sum by (tag_telemetry_billing_class_local) (increase(litellm_total_tokens_metric_total{${REAL_USE}}[24h]))`,
  llmReqPerMin: `sum by (tag_telemetry_billing_class_local) (rate(litellm_proxy_total_requests_metric_total{${REAL_USE}}[5m])) * 60`,
  // Accelerator inventory rows retain their guest instance and accelerator labels.
  gpuModel: 'group by (accelerator, modelName, instance) (DCGM_FI_DEV_GPU_UTIL)',
  guestNode: 'group by (name, node) (pve_guest_info)',
  macChip: 'group by (accelerator, chip, instance) (macmon_gpu_usage_ratio)',
  // Mac host memory from macmon, one row per Mac. A Mac with no series has no row, so its card holds or shows pending.
  macRamUsed: 'max by (instance) (macmon_memory_ram_used_bytes)',
  macRamTotal: 'max by (instance) (macmon_memory_ram_total_bytes)',
  macSwapUsed: 'max by (instance) (macmon_memory_swap_used_bytes)',
  macSwapTotal: 'max by (instance) (macmon_memory_swap_total_bytes)',
  macPressure: 'max by (instance) (macmon_memory_pressure_percent)',
  // Physical memory footprint of each local model's serving process, per Mac: the model id is the token after --model.
  // Processes with no --model match leave no model label and are dropped by the reader; no series means no rows.
  // Process series carry the Mac's short name in `host`, not `instance`; copy it so shortHost() joins them to macmon.
  macModelMemory: 'label_replace(sum by (host, model) (process_phys_footprint_bytes{model!~"|unknown"}) or sum by (host, model) (label_replace(process_phys_footprint_bytes{process_cmdline=~".*mlx-lm-launch.*--model.*"}, "model", "$1", "process_cmdline", ".*--model ([^ ]+).*")), "instance", "$1", "host", "(.+)")',
  // Each model's serving URL. mc3 matches the URL's host against the host of the device series above.
  llmApiBase: 'max by (litellm_model_name, api_base, api_provider) (litellm_deployment_state)',
  // Requests in flight per local inference server, and across the whole router.
  vllmRunning: 'sum by (instance) (llamacpp:requests_processing{accelerator="gpu-primary"})',
  llamaRunning: 'sum by (instance) (llamacpp:requests_processing{accelerator="gpu-secondary"})',
  routerInFlight: 'sum(litellm_in_flight_requests)',
  // MC8: retain caller dimensions only on the token edges; all other queries aggregate early.
  // MC4 media acquisition panels. Keep each expression unique: queries.json is the feed allow-list.
  mc4QbitDownloadRate: 'media_qbit_download_bytes_per_second',
  mc4QbitUploadRate: 'media_qbit_upload_bytes_per_second',
  mc4QbitDhtNodes: 'media_qbit_dht_nodes',
  mc4QbitConnection: 'media_qbit_connected',
  mc4TorrentProgress: 'media_torrent_progress_ratio',
  mc4TorrentDownloadRate: 'media_torrent_download_bytes_per_second',
  mc4TorrentUploadRate: 'media_torrent_upload_bytes_per_second',
  mc4TorrentShareRatio: 'media_torrent_share_ratio',
  mc4LibraryDiskTotal: 'max(node_filesystem_size_bytes{job="guest_node_exporter",mountpoint="/data"})',
  mc4LibraryDiskAvailable: 'max(node_filesystem_avail_bytes{job="guest_node_exporter",mountpoint="/data"})',
  mc4LibraryItems: 'sum by (app) (media_library_item_bytes)',
  mc4PlexActiveSessions: 'media_plex_active_sessions',
  mc4PlexSessions: 'media_plex_session',
  mc4ArrQueue: 'sum by (app) (media_arr_queue_records)',
  mc4ArrHealthIssues: 'sum by (app) (media_arr_health_issues)',
  mc4VpnTunnel: 'max(node_network_up{job="guest_node_exporter",device="wg0"})',
  mc4VpnHandshake: 'download_vpn_wg_last_handshake_timestamp_seconds',
  mc4VpnKillswitch: 'download_vpn_killswitch_ok',
  mc4VpnPortForward: 'download_vpn_port_forward_active',
  mc4RecentlyAdded: 'topk(8, media_plex_recently_added_timestamp_seconds)',
  // MC2 edge traffic; the window label lets the page split these metrics from one query.
  mc2DropCountries: 'label_replace(sum by (country_code, country) (rate(unifi_wan_drops_total[5m])), "window", "rate", "country_code", ".+") or label_replace(sum by (country_code, country) (increase(unifi_wan_drops_total[1h])), "window", "hour", "country_code", ".+")',
  mc2DenyRules: 'sum by (rule) (rate(unifi_fw_events_total{action=~"deny|reject"}[5m]))',
  // Denied events arriving on a WAN port: the 5-minute rate and the 1-hour count, told apart by a `window` label.
  mc2WanDrops: 'label_replace(sum(rate(unifi_fw_events_total{in_vlan="wan",action=~"deny|reject"}[5m])), "window", "rate", "window", "") or label_replace(sum(increase(unifi_fw_events_total{in_vlan="wan",action=~"deny|reject"}[1h])), "window", "hour", "window", "")',
  mc8InputRate: `sum by (api_key_alias, team, model, api_provider, tag_telemetry_billing_class_local, tag_telemetry_billing_class_subscription, tag_telemetry_billing_class_paid, tag_telemetry_billing_class_free) (rate(litellm_input_tokens_metric_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8OutputRate: `sum by (api_key_alias, team, model, api_provider, tag_telemetry_billing_class_local, tag_telemetry_billing_class_subscription, tag_telemetry_billing_class_paid, tag_telemetry_billing_class_free) (rate(litellm_output_tokens_metric_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8InputSourceTime: `max by (api_key_alias, team, model, api_provider, tag_telemetry_billing_class_local, tag_telemetry_billing_class_subscription, tag_telemetry_billing_class_paid, tag_telemetry_billing_class_free) (tlast_over_time(litellm_input_tokens_metric_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8OutputSourceTime: `max by (api_key_alias, team, model, api_provider, tag_telemetry_billing_class_local, tag_telemetry_billing_class_subscription, tag_telemetry_billing_class_paid, tag_telemetry_billing_class_free) (tlast_over_time(litellm_output_tokens_metric_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8InFlight: 'sum(litellm_in_flight_requests{job="llm_router"})',
  // increase() also counts a new series' first small bucket value; rate() skips it.
  mc8TtftLocalP95: `histogram_quantile(0.95, sum by (le) (increase(litellm_llm_api_time_to_first_token_metric_bucket{job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m])))`,
  mc8TtftCloudP95: `histogram_quantile(0.95, sum by (le) (increase(litellm_llm_api_time_to_first_token_metric_bucket{job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m])))`,
  mc8RequestsPerMinute: `sum by (tag_telemetry_billing_class_local) (rate(litellm_proxy_total_requests_metric_total{job="llm_router",${REAL_USE}}[5m])) * 60`,
  mc8RequestsSourceTime: `max by (tag_telemetry_billing_class_local) (tlast_over_time(litellm_proxy_total_requests_metric_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8RequestLatencyLocalP50: `histogram_quantile(0.5, sum by (le) (increase(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m])))`,
  mc8RequestLatencyCloudP50: `histogram_quantile(0.5, sum by (le) (increase(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m])))`,
  mc8RequestLatencyLocalP95: `histogram_quantile(0.95, sum by (le) (increase(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m])))`,
  mc8RequestLatencyCloudP95: `histogram_quantile(0.95, sum by (le) (increase(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m])))`,
  mc8RequestLatencyLocalSourceTime: `max(tlast_over_time(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m]))`,
  mc8RequestLatencyCloudSourceTime: `max(tlast_over_time(litellm_request_total_latency_metric_bucket{job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m]))`,
  mc8Failures15m: `sum by (tag_telemetry_billing_class_local) (increase(litellm_deployment_failure_responses_total{job="llm_router",${REAL_USE}}[15m]))`,
  mc8Fallbacks15m: `sum by (tag_telemetry_billing_class_local) (increase(litellm_deployment_failed_fallbacks_total{job="llm_router",${REAL_USE}}[15m]))`,
  mc8Failures15mSourceTime: `max by (tag_telemetry_billing_class_local) (tlast_over_time(litellm_deployment_failure_responses_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8Fallbacks15mSourceTime: `max by (tag_telemetry_billing_class_local) (tlast_over_time(litellm_deployment_failed_fallbacks_total{job="llm_router",${REAL_USE}}[5m]))`,
  mc8TopModelsLocal: `topk(5, sum by (model, tag_telemetry_billing_class_local) (increase(litellm_request_total_latency_metric_bucket{le="+Inf",job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[1h])) > 0)`,
  mc8TopModelsCloud: `topk(5, sum by (model, tag_telemetry_billing_class_local) (increase(litellm_request_total_latency_metric_bucket{le="+Inf",job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[1h])) > 0)`,
  mc8TopModelsLocalSourceTime: `max by (model, tag_telemetry_billing_class_local) (tlast_over_time(litellm_request_total_latency_metric_bucket{le="+Inf",job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m]))`,
  mc8TopModelsCloudSourceTime: `max by (model, tag_telemetry_billing_class_local) (tlast_over_time(litellm_request_total_latency_metric_bucket{le="+Inf",job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m]))`,
  mc8Failures: 'sum by (model, api_provider) (increase(litellm_deployment_failure_responses_total{job="llm_router"}[1m]))',
  mc8Fallbacks: 'sum by (model, api_provider) (increase(litellm_deployment_failed_fallbacks_total{job="llm_router"}[1m]))',
  // Raw-series last sample times for the readings above, grouped like each reading.
  mc8InFlightSourceTime: 'max(tlast_over_time(litellm_in_flight_requests{job="llm_router"}[5m]))',
  mc8TtftLocalSourceTime: `max(tlast_over_time(litellm_llm_api_time_to_first_token_metric_bucket{job="llm_router",tag_telemetry_billing_class_local="true",${REAL_USE}}[5m]))`,
  mc8TtftCloudSourceTime: `max(tlast_over_time(litellm_llm_api_time_to_first_token_metric_bucket{job="llm_router",tag_telemetry_billing_class_local!="true",${REAL_USE}}[5m]))`,
  mc8VllmSourceTime: 'max by (instance) (tlast_over_time(llamacpp:requests_processing{accelerator="gpu-primary"}[5m]))',
  mc8LlamaSourceTime: 'max by (instance) (tlast_over_time(llamacpp:requests_processing{accelerator="gpu-secondary"}[5m]))',
  mc8FailuresSourceTime: 'max by (model, api_provider) (tlast_over_time(litellm_deployment_failure_responses_total{job="llm_router"}[5m]))',
  mc8FallbacksSourceTime: 'max by (model, api_provider) (tlast_over_time(litellm_deployment_failed_fallbacks_total{job="llm_router"}[5m]))',
  // Provider spend series exist only after that provider is used, so router liveness is the freshness signal.
  mc8SpendSourceTime: 'max(tlast_over_time(litellm_spend_metric_total{job="llm_router"}[5m]))',
  // Subtract each series before aggregating, including series absent at the UTC month boundary.
  // A counter reset can leave a series below its baseline; clamp it at zero so it never subtracts spend.
  mc8SpendCents: '100 * sum(clamp_min(max_over_time(litellm_spend_metric_total{job="llm_router",api_provider="openrouter"}[31d]) - (max_over_time(litellm_spend_metric_total{job="llm_router",api_provider="openrouter"}[31d] @ (time() - (scalar(day_of_month()) - 1) * 86400 - time() % 86400)) or max_over_time(litellm_spend_metric_total{job="llm_router",api_provider="openrouter"}[31d]) * 0), 0))',
};
