-- Schéma généré par `npm run gen:db-schema` depuis une base migrée. Ne pas éditer.

CREATE TABLE `_data_steps` (
  `name` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `applied_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `_migrations` (
  `name` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `applied_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_daily` (
  `site_id` int NOT NULL,
  `day` int NOT NULL,
  `views` int NOT NULL DEFAULT '0',
  `events` int NOT NULL DEFAULT '0',
  `sessions` int NOT NULL DEFAULT '0',
  `visitors` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`site_id`,`day`),
  CONSTRAINT `fk_audience_daily_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_events` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `site_id` int NOT NULL,
  `session_id` bigint NOT NULL,
  `ts` bigint NOT NULL,
  `kind` tinyint NOT NULL DEFAULT '0',
  `path_id` int DEFAULT NULL,
  `name_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_audience_events_window` (`site_id`,`ts`,`kind`,`path_id`,`name_id`),
  KEY `idx_audience_events_session` (`session_id`),
  KEY `idx_audience_events_funnel` (`site_id`,`ts`,`session_id`),
  CONSTRAINT `fk_audience_event_session` FOREIGN KEY (`session_id`) REFERENCES `audience_sessions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_audience_event_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_funnel_steps` (
  `id` int NOT NULL AUTO_INCREMENT,
  `funnel_id` int NOT NULL,
  `site_id` int NOT NULL,
  `position` int NOT NULL,
  `match_kind` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `label_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_audience_funnel_step` (`funnel_id`,`position`),
  KEY `idx_audience_funnel_steps_site` (`site_id`),
  CONSTRAINT `fk_audience_step_funnel` FOREIGN KEY (`funnel_id`) REFERENCES `audience_funnels` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_audience_step_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_funnels` (
  `id` int NOT NULL AUTO_INCREMENT,
  `site_id` int NOT NULL,
  `name_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_audience_funnel_name` (`site_id`,`name_ref`),
  KEY `idx_audience_funnels_order` (`site_id`,`sort_order`),
  CONSTRAINT `fk_audience_funnel_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_labels` (
  `id` int NOT NULL AUTO_INCREMENT,
  `site_id` int NOT NULL,
  `kind` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `label_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_audience_label` (`site_id`,`kind`,`label_ref`),
  CONSTRAINT `fk_audience_label_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_sessions` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `site_id` int NOT NULL,
  `visitor_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL,
  `started_at` bigint NOT NULL,
  `last_at` bigint NOT NULL,
  `views` int NOT NULL DEFAULT '0',
  `entry_path_id` int DEFAULT NULL,
  `referrer_id` int DEFAULT NULL,
  `browser_id` int DEFAULT NULL,
  `os_id` int DEFAULT NULL,
  `device_id` int DEFAULT NULL,
  `timezone_id` int DEFAULT NULL,
  `language_id` int DEFAULT NULL,
  `identity_id` int DEFAULT NULL,
  `tz_offset` smallint DEFAULT NULL,
  `screen_width` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_audience_sessions_window` (`site_id`,`started_at`,`visitor_ref`),
  KEY `idx_audience_sessions_recent` (`site_id`,`visitor_ref`,`last_at`),
  KEY `idx_audience_sessions_last` (`site_id`,`last_at`),
  KEY `idx_audience_sessions_visitors` (`site_id`,`last_at`,`visitor_ref`),
  CONSTRAINT `fk_audience_session_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `audience_sites` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `public_key` char(27) COLLATE utf8mb4_general_ci NOT NULL,
  `name_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `platform` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'web',
  `visitor_mode` varchar(12) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'anonymous',
  `origins` text COLLATE utf8mb4_general_ci,
  `active` tinyint NOT NULL DEFAULT '1',
  `retention_days` int NOT NULL DEFAULT '180',
  `submission_retention_days` int NOT NULL DEFAULT '365',
  `forms_auto` tinyint NOT NULL DEFAULT '0',
  `submission_ip_quota` int NOT NULL DEFAULT '5',
  `submission_ban_quota` int NOT NULL DEFAULT '60',
  `form_hourly_quota` int NOT NULL DEFAULT '200',
  `event_ip_quota` int NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `last_event_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_audience_site_key` (`public_key`),
  UNIQUE KEY `uniq_audience_site_name` (`workspace_id`,`name_ref`),
  KEY `idx_audience_sites_order` (`workspace_id`,`sort_order`),
  CONSTRAINT `fk_audience_site_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `backup_destinations` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `path_style` tinyint NOT NULL DEFAULT '1',
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unknown',
  `checked_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_backup_destinations_workspace` (`workspace_id`),
  KEY `idx_backup_destinations_device` (`device_id`),
  CONSTRAINT `fk_bkp_dest_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_bkp_dest_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `backup_jobs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `destination_id` int NOT NULL,
  `source_kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `source_id` int DEFAULT NULL,
  `enabled` tinyint NOT NULL DEFAULT '1',
  `schedule_kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'daily',
  `schedule_hour` tinyint NOT NULL DEFAULT '3',
  `schedule_weekday` tinyint NOT NULL DEFAULT '0',
  `schedule_day` tinyint NOT NULL DEFAULT '1',
  `keep_last` smallint NOT NULL DEFAULT '7',
  `encryption` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'server',
  `next_run_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_backup_jobs_workspace` (`workspace_id`),
  KEY `idx_backup_jobs_due` (`next_run_at`),
  KEY `idx_backup_jobs_destination` (`destination_id`),
  CONSTRAINT `fk_bkp_job_destination` FOREIGN KEY (`destination_id`) REFERENCES `backup_destinations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bkp_job_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `backup_runs` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `job_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'running',
  `started_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  `finished_at` bigint DEFAULT NULL,
  `size_bytes` bigint NOT NULL DEFAULT '0',
  `checksum` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `encrypted` tinyint NOT NULL DEFAULT '0',
  `triggered_by_user_id` int DEFAULT NULL,
  `pruned` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_backup_runs_job` (`job_id`,`started_at`),
  KEY `idx_backup_runs_workspace` (`workspace_id`,`started_at`),
  KEY `idx_backup_runs_keep` (`job_id`,`status`,`pruned`,`started_at`),
  KEY `fk_bkp_run_user` (`triggered_by_user_id`),
  CONSTRAINT `fk_bkp_run_job` FOREIGN KEY (`job_id`) REFERENCES `backup_jobs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bkp_run_user` FOREIGN KEY (`triggered_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_bkp_run_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `database_alerts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `database_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `enabled` tinyint NOT NULL DEFAULT '1',
  `combinator` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'and',
  `firing` tinyint NOT NULL DEFAULT '0',
  `last_check_at` bigint DEFAULT NULL,
  `last_fired_at` bigint DEFAULT NULL,
  `last_error` text COLLATE utf8mb4_general_ci,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_database_alerts_db` (`database_id`),
  KEY `fk_database_alert_workspace` (`workspace_id`),
  CONSTRAINT `fk_database_alert_db` FOREIGN KEY (`database_id`) REFERENCES `database_connections` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_database_alert_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `database_connections` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `engine` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'mysql',
  `security_tier` enum('open','guarded') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `name_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `monitor_enabled` tinyint NOT NULL DEFAULT '0',
  `interval_seconds` int NOT NULL DEFAULT '300',
  `last_check_at` bigint DEFAULT NULL,
  `last_elapsed_ms` int DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unknown',
  `last_error` text COLLATE utf8mb4_general_ci,
  `server_version` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `size_bytes` bigint DEFAULT NULL,
  `table_count` int DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci,
  `access_content` text COLLATE utf8mb4_general_ci,
  `access_secret_enc` text COLLATE utf8mb4_general_ci,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `kpis` text COLLATE utf8mb4_general_ci,
  `kpi_values` text COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_database_name` (`workspace_id`,`name_ref`),
  KEY `idx_database_connections_due` (`monitor_enabled`,`last_check_at`),
  CONSTRAINT `fk_database_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `debug_runs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `origin` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` enum('e2e','bench','load') COLLATE utf8mb4_general_ci NOT NULL,
  `status` enum('running','passed','failed','aborted') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'running',
  `started` bigint NOT NULL,
  `finished` bigint DEFAULT NULL,
  `user_id` int DEFAULT NULL,
  `report` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_debug_runs_origin_kind` (`origin`,`kind`,`id`),
  KEY `fk_debug_runs_user` (`user_id`),
  CONSTRAINT `fk_debug_runs_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `deploy_targets` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `credential_id` int DEFAULT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `provider` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'dokploy',
  `target_kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'application',
  `external_id` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `synced_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_deploy_target` (`workspace_id`,`credential_id`,`external_id`),
  UNIQUE KEY `uniq_deploy_target_device` (`workspace_id`,`device_id`,`external_id`),
  KEY `fk_deploy_target_credential` (`credential_id`),
  KEY `fk_deploy_target_device` (`device_id`),
  CONSTRAINT `fk_deploy_target_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_deploy_target_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `deployments` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `target_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `external_id` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'queued',
  `triggered_by_user_id` int DEFAULT NULL,
  `started_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  `finished_at` bigint DEFAULT NULL,
  `notified` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_deployments_time` (`target_id`,`started_at`),
  KEY `idx_deployments_status` (`status`,`started_at`),
  KEY `fk_deployments_workspace` (`workspace_id`),
  KEY `fk_deployments_user` (`triggered_by_user_id`),
  KEY `idx_deployments_external` (`target_id`,`external_id`),
  CONSTRAINT `fk_deployments_target` FOREIGN KEY (`target_id`) REFERENCES `deploy_targets` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_deployments_user` FOREIGN KEY (`triggered_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_deployments_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_baseline` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(24) COLLATE utf8mb4_general_ci NOT NULL,
  `item_key` varchar(512) COLLATE utf8mb4_general_ci NOT NULL,
  `item_hash` binary(32) NOT NULL,
  `first_seen` bigint NOT NULL,
  `last_seen` bigint NOT NULL,
  `samples` int unsigned NOT NULL DEFAULT '1',
  `attrs` json NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_baseline_item` (`device_id`,`kind`,`item_hash`),
  KEY `idx_baseline_seen` (`device_id`,`kind`,`last_seen`),
  CONSTRAINT `fk_baseline_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_findings` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `rule` varchar(48) COLLATE utf8mb4_general_ci NOT NULL,
  `dedup_hash` binary(32) NOT NULL,
  `severity` tinyint NOT NULL,
  `state` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `subject` varchar(512) COLLATE utf8mb4_general_ci NOT NULL,
  `evidence` json NOT NULL,
  `snapshot_ts` bigint DEFAULT NULL,
  `first_seen` bigint NOT NULL,
  `last_seen` bigint NOT NULL,
  `occurrences` int unsigned NOT NULL DEFAULT '1',
  `notified` tinyint NOT NULL DEFAULT '0',
  `acked_by` int DEFAULT NULL,
  `acked_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_finding_dedup` (`device_id`,`dedup_hash`),
  KEY `idx_finding_open` (`device_id`,`state`,`severity`),
  KEY `idx_finding_prune` (`state`,`last_seen`),
  KEY `fk_finding_acked_by` (`acked_by`),
  CONSTRAINT `fk_finding_acked_by` FOREIGN KEY (`acked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_finding_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_link_codes` (
  `code` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `expires_at` bigint NOT NULL,
  `max_uses` int NOT NULL DEFAULT '1',
  `uses` int NOT NULL DEFAULT '0',
  `used_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`code`),
  KEY `idx_link_codes_user` (`user_id`),
  KEY `fk_linkcode_workspace` (`workspace_id`),
  CONSTRAINT `fk_linkcode_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_linkcode_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_metrics` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `ts` bigint NOT NULL,
  `cpu_percent` float NOT NULL,
  `mem_used_bytes` bigint NOT NULL,
  `mem_total_bytes` bigint NOT NULL,
  `disk_used_bytes` bigint NOT NULL,
  `disk_total_bytes` bigint NOT NULL,
  `net_rx_bytes` bigint NOT NULL,
  `net_tx_bytes` bigint NOT NULL,
  `users_count` int NOT NULL,
  `load_avg_1` float DEFAULT NULL,
  `cpu_temp_c` float DEFAULT NULL,
  `uptime_seconds` bigint DEFAULT NULL,
  `process_count` int DEFAULT NULL,
  `active_connections` int DEFAULT NULL,
  `gpu_percent` float DEFAULT NULL,
  `disk_read_bytes` bigint DEFAULT NULL,
  `disk_write_bytes` bigint DEFAULT NULL,
  `battery_percent` float DEFAULT NULL,
  `battery_charging` tinyint DEFAULT NULL,
  `pinned` tinyint NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_metrics_device_ts` (`device_id`,`ts`),
  KEY `idx_metrics_prune` (`pinned`,`ts`),
  KEY `idx_metrics_device_pinned_ts` (`device_id`,`pinned`,`ts`),
  CONSTRAINT `fk_metrics_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_presence` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `ts` bigint NOT NULL,
  `online` tinyint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_presence_device_ts` (`device_id`,`ts`),
  KEY `idx_presence_ts` (`ts`),
  CONSTRAINT `fk_presence_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `device_process_samples` (
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `ts` bigint NOT NULL,
  `kind` enum('top','all') COLLATE utf8mb4_general_ci NOT NULL,
  `proc_count` int unsigned NOT NULL,
  `payload_bytes` int unsigned NOT NULL,
  `payload` mediumblob NOT NULL,
  `pinned` tinyint NOT NULL DEFAULT '0',
  PRIMARY KEY (`device_id`,`ts`),
  KEY `idx_procsamples_pinned` (`device_id`,`pinned`,`ts`),
  KEY `idx_procsamples_prune` (`pinned`,`ts`),
  KEY `idx_procsamples_thin` (`kind`,`pinned`,`ts`),
  CONSTRAINT `fk_procsamples_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `devices` (
  `id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `owner_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `name` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `fingerprint` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `platform` varchar(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'linux',
  `status` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  `token_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `token_hash_prev` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_seen` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `report_json` text COLLATE utf8mb4_general_ci,
  `retention_days` int DEFAULT NULL,
  `terminal_default_user` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `terminal_close_on_exit` tinyint NOT NULL DEFAULT '1',
  `metric_interval_seconds` int DEFAULT NULL,
  `process_capture` enum('off','top','all') COLLATE utf8mb4_general_ci DEFAULT NULL,
  `status_before_delete` varchar(20) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `delete_error` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `paused_at` bigint DEFAULT NULL,
  `paused_until` bigint DEFAULT NULL,
  `agent_version` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `agent_target` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `device_key` char(44) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `device_key_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_workspace_fingerprint` (`workspace_id`,`fingerprint`),
  KEY `idx_devices_owner` (`owner_id`),
  KEY `idx_devices_status` (`status`),
  KEY `idx_devices_workspace` (`workspace_id`),
  CONSTRAINT `fk_device_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_device_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `feature_domains` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `host` varchar(253) COLLATE utf8mb4_general_ci NOT NULL,
  `token` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `dns_state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  `dns_error` varchar(255) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `probe_state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  `probe_error` varchar(255) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `verified_at` bigint DEFAULT NULL,
  `checked_at` bigint DEFAULT NULL,
  `failures` int NOT NULL DEFAULT '0',
  `next_probe_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_feature_domains_host` (`feature`,`host`),
  KEY `idx_feature_domains_ws` (`workspace_id`,`feature`),
  KEY `idx_feature_domains_due` (`next_probe_at`),
  CONSTRAINT `fk_feature_domains_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `feature_kv` (
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `k` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `mode` enum('server','session','none') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'server',
  `value` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `updated` bigint NOT NULL,
  PRIMARY KEY (`workspace_id`,`feature`,`k`),
  CONSTRAINT `fk_feature_kv_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `feature_maintenance` (
  `feature` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `level` enum('requests','full','preview') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'requests',
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated_by` int DEFAULT NULL,
  PRIMARY KEY (`feature`),
  KEY `fk_feature_maintenance_user` (`updated_by`),
  CONSTRAINT `fk_feature_maintenance_user` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `feedback` (
  `id` int NOT NULL AUTO_INCREMENT,
  `uid` int NOT NULL,
  `workspace_id` int DEFAULT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `message` text COLLATE utf8mb4_general_ci NOT NULL,
  `snapshot` json DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'new',
  `ip` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `app_version` varchar(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `handled_at` bigint DEFAULT NULL,
  `handled_by` int DEFAULT NULL,
  `anonymized_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_feedback_created` (`created`),
  KEY `idx_feedback_uid_created` (`uid`,`created`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `finance_accounts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'checking',
  `color` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'blue',
  `initial_balance` bigint NOT NULL DEFAULT '0',
  `opened_on` date NOT NULL,
  `archived` tinyint NOT NULL DEFAULT '0',
  `sort_order` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_finance_accounts_ws` (`workspace_id`,`archived`,`sort_order`),
  CONSTRAINT `fk_fin_account_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `finance_categories` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `flow` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'expense',
  `color` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'blue',
  `icon` varchar(40) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'other',
  `role` varchar(10) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_finance_categories_ws` (`workspace_id`,`flow`,`sort_order`),
  CONSTRAINT `fk_fin_category_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `finance_config` (
  `workspace_id` int NOT NULL,
  `invoicing_account_id` int DEFAULT NULL,
  `invoicing_category_id` int DEFAULT NULL,
  `invoicing_version` varchar(120) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `legal_status` varchar(10) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `micro_activity` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `provision_rate_bp` int DEFAULT NULL,
  `income_tax_prepaid` tinyint NOT NULL DEFAULT '0',
  `declaration_period` varchar(10) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `tracking_since` date DEFAULT NULL,
  PRIMARY KEY (`workspace_id`),
  KEY `fk_fin_config_inv_account` (`invoicing_account_id`),
  KEY `fk_fin_config_inv_category` (`invoicing_category_id`),
  CONSTRAINT `fk_fin_config_inv_account` FOREIGN KEY (`invoicing_account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_fin_config_inv_category` FOREIGN KEY (`invoicing_category_id`) REFERENCES `finance_categories` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_fin_config_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `finance_recurring` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `account_id` int NOT NULL,
  `transfer_account_id` int DEFAULT NULL,
  `category_id` int DEFAULT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'expense',
  `amount` bigint NOT NULL DEFAULT '0',
  `vat_amount` bigint DEFAULT NULL,
  `frequency` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'monthly',
  `interval_count` int NOT NULL DEFAULT '1',
  `next_date` date NOT NULL,
  `anchor_day` tinyint DEFAULT NULL,
  `end_date` date DEFAULT NULL,
  `last_posted_date` date DEFAULT NULL,
  `automatic` tinyint NOT NULL DEFAULT '0',
  `active` tinyint NOT NULL DEFAULT '1',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_finance_recurring_due` (`workspace_id`,`active`,`next_date`),
  KEY `fk_fin_recurring_account` (`account_id`),
  KEY `fk_fin_recurring_transfer` (`transfer_account_id`),
  KEY `fk_fin_recurring_category` (`category_id`),
  CONSTRAINT `fk_fin_recurring_account` FOREIGN KEY (`account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fin_recurring_category` FOREIGN KEY (`category_id`) REFERENCES `finance_categories` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_fin_recurring_transfer` FOREIGN KEY (`transfer_account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fin_recurring_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `finance_transactions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `account_id` int NOT NULL,
  `transfer_account_id` int DEFAULT NULL,
  `category_id` int DEFAULT NULL,
  `recurring_id` int DEFAULT NULL,
  `source` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `source_ref` varchar(40) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'expense',
  `amount` bigint NOT NULL DEFAULT '0',
  `vat_amount` bigint DEFAULT NULL,
  `date` date NOT NULL,
  `cleared` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_finance_tx_occurrence` (`recurring_id`,`date`),
  UNIQUE KEY `uniq_finance_tx_source` (`workspace_id`,`source`,`source_ref`),
  KEY `idx_finance_tx_ws_date` (`workspace_id`,`date`,`id`),
  KEY `idx_finance_tx_account` (`account_id`,`date`),
  KEY `idx_finance_tx_transfer` (`transfer_account_id`,`date`),
  KEY `idx_finance_tx_category` (`category_id`,`date`),
  CONSTRAINT `fk_fin_tx_account` FOREIGN KEY (`account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fin_tx_category` FOREIGN KEY (`category_id`) REFERENCES `finance_categories` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_fin_tx_recurring` FOREIGN KEY (`recurring_id`) REFERENCES `finance_recurring` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_fin_tx_transfer` FOREIGN KEY (`transfer_account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fin_tx_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_apps` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_appstores_apps_ws` (`workspace_id`,`sort_order`),
  CONSTRAINT `fk_ft_appstores_apps_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_countries` (
  `app_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `day` int NOT NULL,
  `country` char(2) COLLATE utf8mb4_general_ci NOT NULL,
  `downloads` int NOT NULL,
  PRIMARY KEY (`app_id`,`store`,`day`,`country`),
  KEY `idx_ft_appstores_countries_day` (`day`),
  CONSTRAINT `fk_ft_appstores_countries_app` FOREIGN KEY (`app_id`) REFERENCES `ft_appstores_apps` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_daily` (
  `app_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `day` int NOT NULL,
  `downloads` int DEFAULT NULL,
  `updates` int DEFAULT NULL,
  `uninstalls` int DEFAULT NULL,
  `active_devices` int DEFAULT NULL,
  `rating_avg` decimal(4,3) DEFAULT NULL,
  `rating_count` int DEFAULT NULL,
  `crash_rate` decimal(9,6) DEFAULT NULL,
  `anr_rate` decimal(9,6) DEFAULT NULL,
  `vitals_users` int DEFAULT NULL,
  PRIMARY KEY (`app_id`,`store`,`day`),
  CONSTRAINT `fk_ft_appstores_daily_app` FOREIGN KEY (`app_id`) REFERENCES `ft_appstores_apps` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_listings` (
  `id` int NOT NULL AUTO_INCREMENT,
  `app_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `source_id` int DEFAULT NULL,
  `external_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `state` mediumtext COLLATE utf8mb4_general_ci,
  `history_from` int DEFAULT NULL,
  `synced_day` int DEFAULT NULL,
  `metrics_synced_at` bigint DEFAULT NULL,
  `reviews_synced_at` bigint DEFAULT NULL,
  `rating_synced_at` bigint DEFAULT NULL,
  `last_sync_at` bigint DEFAULT NULL,
  `sync_error` varchar(300) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_appstores_listing_store` (`app_id`,`store`),
  UNIQUE KEY `uniq_ft_appstores_listing_ref` (`workspace_id`,`external_ref`),
  KEY `idx_ft_appstores_listings_source` (`source_id`),
  CONSTRAINT `fk_ft_appstores_listings_app` FOREIGN KEY (`app_id`) REFERENCES `ft_appstores_apps` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_appstores_listings_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_revenue` (
  `app_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `day` int NOT NULL,
  `currency` char(3) COLLATE utf8mb4_general_ci NOT NULL,
  `amount` decimal(16,3) NOT NULL DEFAULT '0.000',
  `units` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`app_id`,`store`,`day`,`currency`),
  CONSTRAINT `fk_ft_appstores_revenue_app` FOREIGN KEY (`app_id`) REFERENCES `ft_appstores_apps` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_reviews` (
  `id` int NOT NULL AUTO_INCREMENT,
  `app_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `external_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `rating` tinyint NOT NULL,
  `created_at` bigint NOT NULL,
  `replied_at` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_appstores_review` (`app_id`,`store`,`external_ref`),
  KEY `idx_ft_appstores_reviews_list` (`app_id`,`created_at`),
  CONSTRAINT `fk_ft_appstores_reviews_app` FOREIGN KEY (`app_id`) REFERENCES `ft_appstores_apps` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_appstores_sources` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `store` enum('apple','google') COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `capabilities` varchar(100) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `checked_at` bigint DEFAULT NULL,
  `failing_since` bigint DEFAULT NULL,
  `failing_error` varchar(300) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `failing_count` int NOT NULL DEFAULT '0',
  `failing_notified` tinyint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_appstores_sources_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_appstores_sources_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_answers` (
  `form_id` int NOT NULL,
  `field_id` int NOT NULL,
  `value_id` int NOT NULL,
  `hits` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`form_id`,`field_id`,`value_id`),
  KEY `idx_ft_audience_answers_field` (`form_id`,`field_id`,`hits`),
  CONSTRAINT `fk_ft_audience_answer_form` FOREIGN KEY (`form_id`) REFERENCES `ft_audience_forms` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_bans` (
  `site_id` int NOT NULL,
  `ip_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL,
  `until` bigint NOT NULL,
  PRIMARY KEY (`site_id`,`ip_ref`),
  KEY `idx_ft_audience_bans_until` (`until`),
  CONSTRAINT `fk_ft_audience_bans_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_form_labels` (
  `id` int NOT NULL AUTO_INCREMENT,
  `form_id` int NOT NULL,
  `kind` varchar(6) COLLATE utf8mb4_general_ci NOT NULL,
  `label_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_audience_form_label` (`form_id`,`kind`,`label_ref`),
  CONSTRAINT `fk_ft_audience_form_label_form` FOREIGN KEY (`form_id`) REFERENCES `ft_audience_forms` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_forms` (
  `id` int NOT NULL AUTO_INCREMENT,
  `site_id` int NOT NULL,
  `name_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `mode` varchar(6) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'auto',
  `form_schema` text COLLATE utf8mb4_general_ci,
  `is_open` tinyint NOT NULL DEFAULT '1',
  `closed_at` bigint DEFAULT NULL,
  `closed_reason` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `submissions` int NOT NULL DEFAULT '0',
  `received` int NOT NULL DEFAULT '0',
  `last_at` bigint DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_audience_form` (`site_id`,`name_ref`),
  KEY `idx_ft_audience_forms_site` (`site_id`,`sort_order`),
  CONSTRAINT `fk_ft_audience_form_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_submissions` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `form_id` int NOT NULL,
  `site_id` int NOT NULL,
  `ts` bigint NOT NULL,
  `ip_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `session_id` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_audience_submissions_form` (`form_id`,`ts`,`id`),
  KEY `idx_ft_audience_submissions_site` (`site_id`,`ts`),
  KEY `idx_ft_audience_submissions_session` (`session_id`),
  KEY `idx_ft_audience_submissions_ip` (`form_id`,`ip_ref`,`ts`),
  CONSTRAINT `fk_ft_audience_submission_form` FOREIGN KEY (`form_id`) REFERENCES `ft_audience_forms` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_audience_submission_session` FOREIGN KEY (`session_id`) REFERENCES `audience_sessions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_audience_usage` (
  `workspace_id` int NOT NULL,
  `month` int NOT NULL,
  `events` bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (`workspace_id`,`month`),
  CONSTRAINT `fk_ft_audience_usage_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_convert_fx_rates` (
  `quote` char(3) COLLATE utf8mb4_general_ci NOT NULL,
  `rate` decimal(24,10) NOT NULL,
  `as_of` char(10) COLLATE utf8mb4_general_ci NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`quote`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_convert_fx_state` (
  `id` tinyint unsigned NOT NULL,
  `last_attempt_at` bigint NOT NULL DEFAULT '0',
  `last_success_at` bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_convert_jobs` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `user_id` int NOT NULL,
  `kind` enum('video','audio','image','document') COLLATE utf8mb4_general_ci NOT NULL,
  `source_format` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `target_format` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `options` json NOT NULL,
  `original_name_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `input_bytes` bigint unsigned NOT NULL,
  `output_bytes` bigint unsigned DEFAULT NULL,
  `phase` enum('awaiting_upload','uploading','queued','running','done','error','canceled','expired') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'awaiting_upload',
  `progress_permille` smallint unsigned NOT NULL DEFAULT '0',
  `attempts` tinyint unsigned NOT NULL DEFAULT '0',
  `error_code` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `error_enc` text COLLATE utf8mb4_general_ci,
  `created` bigint NOT NULL,
  `started_at` bigint DEFAULT NULL,
  `finished_at` bigint DEFAULT NULL,
  `expires_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_convert_jobs_ws` (`workspace_id`,`created`),
  KEY `idx_ft_convert_jobs_phase` (`phase`,`created`),
  KEY `idx_ft_convert_jobs_expiry` (`phase`,`expires_at`),
  CONSTRAINT `fk_ft_convert_jobs_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_asset_keys` (
  `asset_id` int NOT NULL,
  `key_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`asset_id`,`key_hash`),
  KEY `idx_ft_cve_asset_keys_hash` (`key_hash`),
  CONSTRAINT `fk_ft_cve_asset_keys_asset` FOREIGN KEY (`asset_id`) REFERENCES `ft_cve_assets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_assets` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `source` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `ref` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `status` enum('pending','ok','error') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'pending',
  `excluded` tinyint(1) NOT NULL DEFAULT '0',
  `revision` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `digest` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `checked_at` bigint DEFAULT NULL,
  `scanned_at` bigint DEFAULT NULL,
  `refresh_asked` tinyint(1) NOT NULL DEFAULT '0',
  `announced` tinyint(1) NOT NULL DEFAULT '0',
  `error_enc` text COLLATE utf8mb4_general_ci,
  `summary_enc` text COLLATE utf8mb4_general_ci,
  `inventory_enc` mediumtext COLLATE utf8mb4_general_ci,
  `created` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_cve_assets_ref` (`workspace_id`,`source`,`ref`),
  CONSTRAINT `fk_ft_cve_assets_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_entries` (
  `cve_id` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `published` bigint NOT NULL,
  `last_modified` bigint NOT NULL,
  `severity` enum('none','low','medium','high','critical') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'none',
  `score` decimal(3,1) DEFAULT NULL,
  `vector` varchar(320) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `cwe` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `summary` text COLLATE utf8mb4_general_ci NOT NULL,
  `refs` json NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`cve_id`),
  KEY `idx_cve_published` (`published`),
  KEY `idx_cve_severity_published` (`severity`,`published`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_eol_products` (
  `product` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `body` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`product`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_favorites` (
  `workspace_id` int NOT NULL,
  `cve_id` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` int NOT NULL,
  `created` bigint NOT NULL,
  PRIMARY KEY (`workspace_id`,`cve_id`),
  KEY `idx_cve_fav_created` (`workspace_id`,`created`),
  CONSTRAINT `fk_cve_fav_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_finding_assets` (
  `finding_id` int NOT NULL,
  `asset_id` int NOT NULL,
  `covered` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`finding_id`,`asset_id`),
  KEY `idx_ft_cve_finding_assets_asset` (`asset_id`),
  CONSTRAINT `fk_ft_cve_finding_assets_asset` FOREIGN KEY (`asset_id`) REFERENCES `ft_cve_assets` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_cve_finding_assets_finding` FOREIGN KEY (`finding_id`) REFERENCES `ft_cve_findings` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_findings` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kind` enum('vuln','eol','deprecated','outdated') COLLATE utf8mb4_general_ci NOT NULL,
  `origin` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `subject_key` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `advisory_id` varchar(80) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `severity` enum('none','low','medium','high','critical') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'none',
  `score` decimal(3,1) DEFAULT NULL,
  `state` enum('open','ignored','resolved') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `first_seen` bigint NOT NULL,
  `last_seen` bigint NOT NULL,
  `resolved_at` bigint DEFAULT NULL,
  `due_at` bigint DEFAULT NULL,
  `notified_stage` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `content_enc` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `ignored_by` int DEFAULT NULL,
  `ignored_at` bigint DEFAULT NULL,
  `reason_enc` text COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_cve_findings_subject` (`workspace_id`,`kind`,`subject_key`),
  KEY `idx_ft_cve_findings_state` (`workspace_id`,`state`,`kind`),
  CONSTRAINT `fk_ft_cve_findings_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_osv_queries` (
  `pkg_key` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `vuln_ids` text COLLATE utf8mb4_general_ci NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`pkg_key`),
  KEY `idx_ft_cve_osv_queries_fetched` (`fetched_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_osv_vulns` (
  `id` varchar(80) COLLATE utf8mb4_general_ci NOT NULL,
  `body` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_cve_osv_vulns_fetched` (`fetched_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_pkg_meta` (
  `pkg_key` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `body` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`pkg_key`),
  KEY `idx_ft_cve_pkg_meta_fetched` (`fetched_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_products` (
  `cve_id` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `vendor` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `product` varchar(150) COLLATE utf8mb4_general_ci NOT NULL,
  `version` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `start_incl` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `start_excl` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `end_incl` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `end_excl` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  KEY `idx_ft_cve_products_product` (`vendor`,`product`),
  KEY `idx_ft_cve_products_cve` (`cve_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_state` (
  `k` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `v` bigint NOT NULL,
  PRIMARY KEY (`k`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_cve_watched` (
  `vendor` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `product` varchar(150) COLLATE utf8mb4_general_ci NOT NULL,
  `requested_at` bigint NOT NULL,
  `backfill_index` int NOT NULL DEFAULT '0',
  `backfilled_at` bigint DEFAULT NULL,
  PRIMARY KEY (`vendor`,`product`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_deploy_credentials` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `provider` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'dokploy',
  `label` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `base_url` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `author_user_id` int DEFAULT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `unreachable_since` bigint DEFAULT NULL,
  `unreachable_error` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `unreachable_notified` tinyint(1) NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_deploy_credentials_workspace` (`workspace_id`),
  KEY `fk_ft_deploy_credentials_device` (`device_id`),
  KEY `fk_ft_deploy_credentials_author` (`author_user_id`),
  CONSTRAINT `fk_ft_deploy_credentials_author` FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_deploy_credentials_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_deploy_credentials_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_bank_links` (
  `account_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `connection_id` int NOT NULL,
  `external_account_id` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `since` date NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`account_id`),
  UNIQUE KEY `uniq_ft_finance_bank_links_remote` (`connection_id`,`external_account_id`),
  KEY `idx_ft_finance_bank_links_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_finance_bank_links_account` FOREIGN KEY (`account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_finance_bank_links_connection` FOREIGN KEY (`connection_id`) REFERENCES `ft_finance_connections` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_finance_bank_links_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_connections` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `provider` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'ok',
  `error` varchar(300) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `valid_until` bigint DEFAULT NULL,
  `warned_until` bigint DEFAULT NULL,
  `last_sync_at` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_finance_connections_ws` (`workspace_id`,`created`),
  KEY `idx_ft_finance_connections_due` (`status`,`last_sync_at`),
  CONSTRAINT `fk_ft_finance_connections_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_imports` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `account_id` int NOT NULL,
  `format` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `first_date` date DEFAULT NULL,
  `last_date` date DEFAULT NULL,
  `line_count` int NOT NULL DEFAULT '0',
  `new_count` int NOT NULL DEFAULT '0',
  `closing_balance` bigint DEFAULT NULL,
  `closing_date` date DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_finance_imports_account` (`account_id`,`created`),
  KEY `fk_ft_finance_imports_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_finance_imports_account` FOREIGN KEY (`account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_finance_imports_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_reminders` (
  `workspace_id` int NOT NULL,
  `period_key` varchar(10) COLLATE utf8mb4_general_ci NOT NULL,
  `stage` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `sent` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`workspace_id`,`period_key`,`stage`),
  CONSTRAINT `fk_ft_finance_reminders_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_rules` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `direction` varchar(3) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `category_id` int NOT NULL,
  `vat_rate_bp` int DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `hits` int NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_finance_rules_ws` (`workspace_id`,`sort_order`),
  KEY `fk_ft_finance_rules_category` (`category_id`),
  CONSTRAINT `fk_ft_finance_rules_category` FOREIGN KEY (`category_id`) REFERENCES `finance_categories` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_finance_rules_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_finance_statement_lines` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `account_id` int NOT NULL,
  `import_id` int DEFAULT NULL,
  `external_id` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `date` date NOT NULL,
  `direction` varchar(3) COLLATE utf8mb4_general_ci NOT NULL,
  `amount` bigint NOT NULL,
  `transaction_id` int DEFAULT NULL,
  `ignored` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_finance_lines_external` (`account_id`,`external_id`),
  UNIQUE KEY `uniq_ft_finance_lines_tx` (`transaction_id`,`account_id`),
  KEY `idx_ft_finance_lines_pending` (`workspace_id`,`transaction_id`,`ignored`,`date`),
  KEY `fk_ft_finance_lines_import` (`import_id`),
  CONSTRAINT `fk_ft_finance_lines_account` FOREIGN KEY (`account_id`) REFERENCES `finance_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_finance_lines_import` FOREIGN KEY (`import_id`) REFERENCES `ft_finance_imports` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_finance_lines_tx` FOREIGN KEY (`transaction_id`) REFERENCES `finance_transactions` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_finance_lines_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_git_credentials` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `label` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_git_credentials_workspace` (`workspace_id`),
  CONSTRAINT `fk_ft_git_credentials_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_clients` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'company',
  `payment_terms_days` int DEFAULT NULL,
  `default_vat_bp` int DEFAULT NULL,
  `archived` tinyint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL,
  `updated` bigint NOT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_invoicing_clients_ws` (`workspace_id`,`archived`,`id`),
  CONSTRAINT `fk_ft_invoicing_clients_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_deductions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `doc_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `deducted_doc_id` int NOT NULL,
  `amount` bigint NOT NULL,
  `created` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_invoicing_deductions_pair` (`doc_id`,`deducted_doc_id`),
  KEY `idx_ft_invoicing_deductions_src` (`deducted_doc_id`),
  KEY `idx_ft_invoicing_deductions_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_invoicing_deductions_doc` FOREIGN KEY (`doc_id`) REFERENCES `ft_invoicing_docs` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_invoicing_deductions_src` FOREIGN KEY (`deducted_doc_id`) REFERENCES `ft_invoicing_docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_docs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `client_id` int DEFAULT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `parent_doc_id` int DEFAULT NULL,
  `is_deposit` tinyint NOT NULL DEFAULT '0',
  `status` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'draft',
  `archived` tinyint NOT NULL DEFAULT '0',
  `seq_year` smallint DEFAULT NULL,
  `number` int DEFAULT NULL,
  `number_label` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `issued_on` date DEFAULT NULL,
  `due_on` date DEFAULT NULL,
  `valid_until` date DEFAULT NULL,
  `deposit_bp` int DEFAULT NULL,
  `performed_on` date DEFAULT NULL,
  `currency` char(3) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'EUR',
  `vat_regime` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'standard',
  `total_net` bigint DEFAULT NULL,
  `total_vat` bigint DEFAULT NULL,
  `total_gross` bigint DEFAULT NULL,
  `public_token` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `accepted_at` bigint DEFAULT NULL,
  `sent_at` bigint DEFAULT NULL,
  `reminded_at` bigint DEFAULT NULL,
  `issuer_snapshot` mediumtext COLLATE utf8mb4_general_ci,
  `client_snapshot` mediumtext COLLATE utf8mb4_general_ci,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created_by` int NOT NULL,
  `issued_by` int DEFAULT NULL,
  `created` bigint NOT NULL,
  `updated` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_invoicing_docs_number` (`workspace_id`,`kind`,`seq_year`,`number`),
  UNIQUE KEY `uniq_ft_invoicing_docs_token` (`public_token`),
  KEY `idx_ft_invoicing_docs_ws` (`workspace_id`,`kind`,`status`,`issued_on`),
  KEY `idx_ft_invoicing_docs_due` (`workspace_id`,`kind`,`status`,`due_on`),
  KEY `idx_ft_invoicing_docs_client` (`client_id`,`issued_on`),
  KEY `idx_ft_invoicing_docs_parent` (`parent_doc_id`,`kind`,`status`),
  CONSTRAINT `fk_ft_invoicing_docs_client` FOREIGN KEY (`client_id`) REFERENCES `ft_invoicing_clients` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_invoicing_docs_parent` FOREIGN KEY (`parent_doc_id`) REFERENCES `ft_invoicing_docs` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_invoicing_docs_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_lines` (
  `id` int NOT NULL AUTO_INCREMENT,
  `doc_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'service',
  `quantity_milli` bigint NOT NULL DEFAULT '1000',
  `unit` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unit',
  `unit_price` bigint NOT NULL DEFAULT '0',
  `vat_bp` int NOT NULL DEFAULT '0',
  `net_amount` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_invoicing_lines_doc` (`doc_id`,`sort_order`,`id`),
  KEY `idx_ft_invoicing_lines_ws` (`workspace_id`),
  KEY `idx_ft_invoicing_lines_vat` (`doc_id`,`vat_bp`),
  CONSTRAINT `fk_ft_invoicing_lines_doc` FOREIGN KEY (`doc_id`) REFERENCES `ft_invoicing_docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_payments` (
  `id` int NOT NULL AUTO_INCREMENT,
  `doc_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `paid_on` date NOT NULL,
  `amount` bigint NOT NULL,
  `method` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'transfer',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_invoicing_payments_doc` (`doc_id`,`paid_on`),
  KEY `idx_ft_invoicing_payments_ws` (`workspace_id`,`paid_on`),
  CONSTRAINT `fk_ft_invoicing_payments_doc` FOREIGN KEY (`doc_id`) REFERENCES `ft_invoicing_docs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_invoicing_settings` (
  `workspace_id` int NOT NULL,
  `currency` char(3) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'EUR',
  `time_zone` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'Europe/Paris',
  `vat_regime` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'standard',
  `default_vat_bp` int NOT NULL DEFAULT '2000',
  `payment_terms_days` int NOT NULL DEFAULT '30',
  `quote_validity_days` int NOT NULL DEFAULT '30',
  `default_deposit_bp` int NOT NULL DEFAULT '0',
  `quote_prefix` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'D',
  `invoice_prefix` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'F',
  `credit_prefix` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'A',
  `number_reset` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'yearly',
  `number_start` int NOT NULL DEFAULT '1',
  `number_pad` tinyint NOT NULL DEFAULT '4',
  `mail_sender_id` int DEFAULT NULL,
  `domain_id` int DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `updated` bigint NOT NULL,
  PRIMARY KEY (`workspace_id`),
  CONSTRAINT `fk_ft_invoicing_settings_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mail_bodies` (
  `message_id` bigint NOT NULL,
  `body_enc` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `size_bytes` int NOT NULL,
  `fetched_at` bigint NOT NULL,
  PRIMARY KEY (`message_id`),
  KEY `idx_ft_mail_bodies_fetched` (`fetched_at`),
  CONSTRAINT `fk_ft_mail_bodies_message` FOREIGN KEY (`message_id`) REFERENCES `mail_messages` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mail_rules` (
  `id` int NOT NULL AUTO_INCREMENT,
  `account_id` int NOT NULL,
  `folder_id` int DEFAULT NULL,
  `query_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `mark_read` tinyint NOT NULL DEFAULT '0',
  `enabled` tinyint NOT NULL DEFAULT '1',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_mail_rules_account` (`account_id`),
  KEY `idx_ft_mail_rules_folder` (`folder_id`),
  CONSTRAINT `fk_ft_mail_rules_account` FOREIGN KEY (`account_id`) REFERENCES `mail_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_mail_rules_folder` FOREIGN KEY (`folder_id`) REFERENCES `mail_folders` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_blobs` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `mailbox_id` int NOT NULL,
  `ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `size` int NOT NULL,
  `refs` int NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_blobs_ref` (`ref`),
  KEY `idx_ft_mailserver_blobs_mailbox` (`mailbox_id`),
  CONSTRAINT `fk_ft_mailserver_blobs_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_credentials` (
  `id` int NOT NULL AUTO_INCREMENT,
  `mailbox_id` int NOT NULL,
  `label` varchar(80) COLLATE utf8mb4_general_ci NOT NULL,
  `secret_hash` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `origin` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'user',
  `save_sent` tinyint(1) NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `created_by` int NOT NULL DEFAULT '0',
  `last_used_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_mailserver_credentials_mailbox` (`mailbox_id`),
  CONSTRAINT `fk_ft_mailserver_credentials_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_daily` (
  `mailbox_id` int NOT NULL,
  `day` char(10) COLLATE utf8mb4_general_ci NOT NULL,
  `received` int NOT NULL DEFAULT '0',
  `sent` int NOT NULL DEFAULT '0',
  `rejected` int NOT NULL DEFAULT '0',
  `bounced` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`mailbox_id`,`day`),
  CONSTRAINT `fk_ft_mailserver_daily_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_domain_keys` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `host` varchar(253) COLLATE utf8mb4_general_ci NOT NULL,
  `selector` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `private_key` text COLLATE utf8mb4_general_ci NOT NULL,
  `public_key` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_domain_keys_host` (`host`),
  KEY `fk_ft_mailserver_domain_keys_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_mailserver_domain_keys_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_events` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `mailbox_id` int NOT NULL,
  `ts` bigint NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `size` int NOT NULL DEFAULT '0',
  `spf` tinyint NOT NULL DEFAULT '0',
  `dkim` tinyint NOT NULL DEFAULT '0',
  `dmarc` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_mailserver_events_mailbox` (`mailbox_id`,`ts`),
  KEY `idx_ft_mailserver_events_ts` (`ts`),
  CONSTRAINT `fk_ft_mailserver_events_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_folders` (
  `id` int NOT NULL AUTO_INCREMENT,
  `mailbox_id` int NOT NULL,
  `path` varchar(255) COLLATE utf8mb4_bin NOT NULL,
  `special_use` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `uid_validity` int unsigned NOT NULL,
  `uid_next` int unsigned NOT NULL DEFAULT '1',
  `subscribed` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_folders_path` (`mailbox_id`,`path`),
  CONSTRAINT `fk_ft_mailserver_folders_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_mailboxes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `domain_id` int NOT NULL,
  `local_part` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `address` varchar(320) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `password_hash` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `password_set_at` bigint NOT NULL,
  `quota_bytes` bigint NOT NULL,
  `used_bytes` bigint NOT NULL DEFAULT '0',
  `message_count` int NOT NULL DEFAULT '0',
  `outbound_daily_limit` int NOT NULL DEFAULT '200',
  `blob_key` text COLLATE utf8mb4_general_ci NOT NULL,
  `uid_validity_seq` int unsigned NOT NULL DEFAULT '1',
  `banner_dismissed` tinyint(1) NOT NULL DEFAULT '0',
  `last_delivery_at` bigint DEFAULT NULL,
  `last_login_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_mailboxes_address` (`address`),
  KEY `idx_ft_mailserver_mailboxes_ws` (`workspace_id`),
  KEY `idx_ft_mailserver_mailboxes_domain` (`domain_id`),
  CONSTRAINT `fk_ft_mailserver_mailboxes_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_messages` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `mailbox_id` int NOT NULL,
  `folder_id` int NOT NULL,
  `uid` int unsigned NOT NULL,
  `flags` smallint NOT NULL DEFAULT '0',
  `keywords` varchar(255) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `internal_date` bigint NOT NULL,
  `size` int NOT NULL,
  `blob_id` bigint NOT NULL,
  `meta` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_messages_uid` (`folder_id`,`uid`),
  KEY `idx_ft_mailserver_messages_mailbox` (`mailbox_id`),
  KEY `idx_ft_mailserver_messages_blob` (`blob_id`),
  CONSTRAINT `fk_ft_mailserver_messages_folder` FOREIGN KEY (`folder_id`) REFERENCES `ft_mailserver_folders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_queue` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `mailbox_id` int NOT NULL,
  `blob_id` bigint NOT NULL,
  `status` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'queued',
  `attempts` int NOT NULL DEFAULT '0',
  `next_attempt_at` bigint NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_mailserver_queue_due` (`status`,`next_attempt_at`),
  KEY `idx_ft_mailserver_queue_mailbox` (`mailbox_id`),
  CONSTRAINT `fk_ft_mailserver_queue_mailbox` FOREIGN KEY (`mailbox_id`) REFERENCES `ft_mailserver_mailboxes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_mailserver_tls` (
  `id` int NOT NULL AUTO_INCREMENT,
  `hostname` varchar(253) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `directory` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `sealed` text COLLATE utf8mb4_general_ci NOT NULL,
  `cert_pem` mediumtext COLLATE utf8mb4_general_ci,
  `not_after` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_mailserver_tls` (`hostname`,`kind`,`directory`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_moderation_hits` (
  `id` int NOT NULL AUTO_INCREMENT,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `rule_id` int DEFAULT NULL,
  `kind` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `reason` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `label` varchar(200) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `sha256` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `size` bigint DEFAULT NULL,
  `workspace_id` int DEFAULT NULL,
  `user_id` int DEFAULT NULL,
  `dedupe_key` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `count` int NOT NULL DEFAULT '1',
  `first_seen` bigint NOT NULL DEFAULT (unix_timestamp()),
  `last_seen` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_moderation_hit` (`dedupe_key`),
  KEY `idx_ft_moderation_hits_seen` (`last_seen`),
  KEY `idx_ft_moderation_hits_ws` (`workspace_id`),
  KEY `fk_ft_moderation_hit_rule` (`rule_id`),
  KEY `fk_ft_moderation_hit_user` (`user_id`),
  CONSTRAINT `fk_ft_moderation_hit_rule` FOREIGN KEY (`rule_id`) REFERENCES `ft_moderation_rules` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_moderation_hit_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ft_moderation_hit_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_moderation_meta` (
  `k` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `v` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`k`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_moderation_rules` (
  `id` int NOT NULL AUTO_INCREMENT,
  `kind` varchar(12) COLLATE utf8mb4_general_ci NOT NULL,
  `pattern` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `reason` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `label` varchar(200) COLLATE utf8mb4_general_ci NOT NULL,
  `exposure` varchar(12) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'everywhere',
  `source` varchar(12) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'manual',
  `created_by` int DEFAULT NULL,
  `hits` int NOT NULL DEFAULT '0',
  `last_hit` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_moderation_rule` (`kind`,`pattern`),
  KEY `idx_ft_moderation_rules_source` (`source`,`created`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_pdf_signatures` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `user_id` int NOT NULL,
  `role` enum('signature','initials') COLLATE utf8mb4_general_ci NOT NULL,
  `data_enc` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ft_pdf_signatures_user` (`user_id`,`created`),
  KEY `fk_ft_pdf_signatures_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_pdf_signatures_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_projects_appstores_links` (
  `project_id` int NOT NULL,
  `app_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`app_id`),
  KEY `idx_ft_projects_appstores_links_app` (`app_id`),
  KEY `fk_ft_projects_appstores_links_workspace` (`workspace_id`),
  CONSTRAINT `fk_ft_projects_appstores_links_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_projects_appstores_links_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_projects_dashboard_tiles` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `tile_key` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `hidden` tinyint NOT NULL DEFAULT '0',
  `database_id` int DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `last_number` double DEFAULT NULL,
  `last_error` varchar(512) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_check_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_projects_dashboard_tile` (`project_id`,`tile_key`),
  KEY `idx_ft_projects_dashboard_order` (`project_id`,`sort_order`,`id`),
  KEY `idx_ft_projects_dashboard_database` (`database_id`,`workspace_id`),
  CONSTRAINT `fk_ft_projects_dashboard_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_projects_hosting_links` (
  `project_id` int NOT NULL,
  `pack_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`pack_id`),
  KEY `idx_ft_projects_hosting_links_pack` (`pack_id`),
  KEY `fk_ft_projects_hosting_links_workspace` (`workspace_id`),
  CONSTRAINT `fk_ft_projects_hosting_links_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_projects_hosting_links_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_projects_public` (
  `project_id` int NOT NULL,
  `public_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `published_at` bigint DEFAULT NULL,
  `domain_id` int DEFAULT NULL,
  `slug` varchar(48) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `domain_at` bigint DEFAULT NULL,
  `show_dates` tinyint(1) NOT NULL DEFAULT '0',
  `show_assignees` tinyint(1) NOT NULL DEFAULT '0',
  `show_subtasks` tinyint(1) NOT NULL DEFAULT '0',
  `theme` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'auto',
  `accent` varchar(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`),
  UNIQUE KEY `uniq_ft_projects_public_ref` (`public_ref`),
  UNIQUE KEY `uniq_ft_projects_public_slug` (`domain_id`,`slug`),
  CONSTRAINT `fk_ft_projects_public_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_projects_whiteboard_links` (
  `project_id` int NOT NULL,
  `board_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`board_id`),
  KEY `idx_ft_projects_whiteboard_links_board` (`board_id`),
  KEY `fk_ft_projects_whiteboard_links_workspace` (`workspace_id`),
  CONSTRAINT `fk_ft_projects_whiteboard_links_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_projects_whiteboard_links_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_sentinel_device_config` (
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint NOT NULL DEFAULT '0',
  `learning_until` bigint DEFAULT NULL,
  `integrity_minutes` int NOT NULL DEFAULT '360',
  `auth_events` tinyint NOT NULL DEFAULT '1',
  `pin_evidence` tinyint NOT NULL DEFAULT '1',
  `last_integrity_at` bigint DEFAULT NULL,
  `snapshot_ticks` bigint NOT NULL DEFAULT '0',
  `persistence_format` int DEFAULT NULL,
  PRIMARY KEY (`device_id`),
  CONSTRAINT `fk_ft_sentinel_device_config_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_daily` (
  `link_id` int NOT NULL,
  `day` int NOT NULL,
  `clicks` int NOT NULL DEFAULT '0',
  `visits` int NOT NULL DEFAULT '0',
  `bots` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`link_id`,`day`),
  CONSTRAINT `fk_ft_shortlinks_daily_link` FOREIGN KEY (`link_id`) REFERENCES `ft_shortlinks_links` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_dims` (
  `link_id` int NOT NULL,
  `day` int NOT NULL,
  `kind` varchar(10) COLLATE utf8mb4_general_ci NOT NULL,
  `value` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `visits` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`link_id`,`day`,`kind`,`value`),
  KEY `idx_ft_shortlinks_dims_day` (`day`),
  CONSTRAINT `fk_ft_shortlinks_dims_link` FOREIGN KEY (`link_id`) REFERENCES `ft_shortlinks_links` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_labels` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kind` varchar(10) COLLATE utf8mb4_general_ci NOT NULL,
  `label_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_shortlinks_label` (`workspace_id`,`kind`,`label_ref`),
  CONSTRAINT `fk_ft_shortlinks_labels_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_links` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `user_id` int DEFAULT NULL,
  `code` char(6) COLLATE utf8mb4_general_ci NOT NULL,
  `domain_id` int DEFAULT NULL,
  `slug` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `password_hash` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `expires_at` bigint DEFAULT NULL,
  `max_visits` int DEFAULT NULL,
  `visits_total` bigint NOT NULL DEFAULT '0',
  `clicks_total` bigint NOT NULL DEFAULT '0',
  `enabled` tinyint NOT NULL DEFAULT '1',
  `blocked_at` bigint DEFAULT NULL,
  `blocked_reason` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `check_enabled` tinyint NOT NULL DEFAULT '1',
  `check_state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unknown',
  `check_error` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `checked_at` bigint DEFAULT NULL,
  `check_due` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_shortlinks_code` (`code`),
  UNIQUE KEY `uniq_ft_shortlinks_slug` (`domain_id`,`slug`),
  KEY `idx_ft_shortlinks_ws` (`workspace_id`,`created`),
  KEY `idx_ft_shortlinks_check` (`check_enabled`,`check_due`),
  CONSTRAINT `fk_ft_shortlinks_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_reports` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ref` char(12) COLLATE utf8mb4_general_ci NOT NULL,
  `link_id` int DEFAULT NULL,
  `workspace_id` int DEFAULT NULL,
  `reason` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(10) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `decision` varchar(1000) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `handled_by` int DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `closed_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_shortlinks_report_ref` (`ref`),
  KEY `idx_ft_shortlinks_reports_status` (`status`,`created`),
  KEY `idx_ft_shortlinks_reports_link` (`link_id`),
  CONSTRAINT `fk_ft_shortlinks_report_link` FOREIGN KEY (`link_id`) REFERENCES `ft_shortlinks_links` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_seen` (
  `day` int NOT NULL,
  `link_id` int NOT NULL,
  `visitor_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`day`,`link_id`,`visitor_ref`),
  KEY `idx_ft_shortlinks_seen_link` (`link_id`),
  CONSTRAINT `fk_ft_shortlinks_seen_link` FOREIGN KEY (`link_id`) REFERENCES `ft_shortlinks_links` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_shortlinks_usage` (
  `workspace_id` int NOT NULL,
  `month` char(7) COLLATE utf8mb4_general_ci NOT NULL,
  `visits` int NOT NULL DEFAULT '0',
  `notified` tinyint NOT NULL DEFAULT '0',
  PRIMARY KEY (`workspace_id`,`month`),
  CONSTRAINT `fk_ft_shortlinks_usage_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_uptime_deploy_sources` (
  `service_id` int NOT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `ref_id` int NOT NULL,
  `position` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`service_id`,`kind`,`ref_id`),
  CONSTRAINT `fk_ft_uptime_deploy_sources_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_uptime_integrity_readings` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `service_id` int NOT NULL,
  `checked_at` bigint NOT NULL,
  `outcome` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `file_count` int DEFAULT NULL,
  `slowest_ms` int DEFAULT NULL,
  `detail` text COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`id`),
  KEY `idx_ft_uptime_integrity_readings_service` (`service_id`,`checked_at`),
  CONSTRAINT `fk_ft_uptime_integrity_readings_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_uptime_page_services` (
  `page_id` int NOT NULL,
  `service_id` int NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `label` text COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`page_id`,`service_id`),
  KEY `idx_ft_uptime_page_services_service` (`service_id`),
  CONSTRAINT `fk_ft_uptime_page_services_page` FOREIGN KEY (`page_id`) REFERENCES `ft_uptime_pages` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ft_uptime_page_services_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_uptime_pages` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `public_ref` char(16) COLLATE utf8mb4_general_ci NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `domain_id` int DEFAULT NULL,
  `theme` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'auto',
  `show_errors` tinyint(1) NOT NULL DEFAULT '0',
  `show_latency` tinyint(1) NOT NULL DEFAULT '0',
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_uptime_pages_ref` (`public_ref`),
  UNIQUE KEY `uniq_ft_uptime_pages_domain` (`domain_id`),
  KEY `idx_ft_uptime_pages_ws` (`workspace_id`),
  CONSTRAINT `fk_ft_uptime_pages_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_whiteboard_boards` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `user_id` int DEFAULT NULL,
  `updated_by` int DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `scene` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `scene_bytes` int unsigned NOT NULL DEFAULT '0',
  `version` int unsigned NOT NULL DEFAULT '0',
  `preview` mediumtext COLLATE utf8mb4_general_ci,
  `preview_bytes` int unsigned NOT NULL DEFAULT '0',
  `preview_version` int unsigned NOT NULL DEFAULT '0',
  `background` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `theme` varchar(5) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `board_key` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `key_kid` int unsigned DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_ft_whiteboard_boards_ws` (`workspace_id`,`updated`),
  CONSTRAINT `fk_ft_whiteboard_boards_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_whiteboard_files` (
  `id` int NOT NULL AUTO_INCREMENT,
  `board_id` int NOT NULL,
  `file_id` varchar(64) COLLATE utf8mb4_bin NOT NULL,
  `mime` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `bytes` int unsigned NOT NULL,
  `object_key` varchar(48) COLLATE utf8mb4_bin NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `orphaned_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ft_whiteboard_files_board` (`board_id`,`file_id`),
  UNIQUE KEY `uniq_ft_whiteboard_files_object` (`object_key`),
  KEY `idx_ft_whiteboard_files_orphan` (`orphaned_at`),
  CONSTRAINT `fk_ft_whiteboard_files_board` FOREIGN KEY (`board_id`) REFERENCES `ft_whiteboard_boards` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `ft_whiteboard_key` (
  `id` tinyint NOT NULL DEFAULT '1',
  `sealed` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_ft_whiteboard_key_single` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_branches` (
  `id` int NOT NULL AUTO_INCREMENT,
  `repo_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `name_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `head_sha` char(40) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `ahead_count` int DEFAULT NULL,
  `behind_count` int DEFAULT NULL,
  `compared_sha` varchar(96) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `is_default` tinyint NOT NULL DEFAULT '0',
  `updated_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_branch` (`repo_id`,`name_ref`),
  KEY `fk_git_branch_workspace` (`workspace_id`),
  CONSTRAINT `fk_git_branch_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_git_branch_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_commit_authors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `repo_id` int NOT NULL,
  `author_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `workspace_id` int NOT NULL,
  `user_id` int DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_author` (`repo_id`,`author_ref`),
  KEY `fk_git_author_workspace` (`workspace_id`),
  KEY `fk_git_author_user` (`user_id`),
  CONSTRAINT `fk_git_author_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_git_author_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_git_author_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_commits` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `repo_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `sha` char(40) COLLATE utf8mb4_general_ci NOT NULL,
  `committed_at` bigint NOT NULL,
  `author_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `parents` json DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_commit` (`repo_id`,`sha`),
  KEY `idx_git_commits_time` (`repo_id`,`committed_at`),
  KEY `fk_git_commit_workspace` (`workspace_id`),
  CONSTRAINT `fk_git_commit_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_git_commit_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_pull_requests` (
  `id` int NOT NULL AUTO_INCREMENT,
  `repo_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `number` int NOT NULL,
  `state` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL,
  `merged_at` bigint DEFAULT NULL,
  `closed_at` bigint DEFAULT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_pull` (`repo_id`,`number`),
  KEY `idx_git_pulls_time` (`repo_id`,`updated_at`),
  KEY `fk_git_pull_workspace` (`workspace_id`),
  CONSTRAINT `fk_git_pull_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_git_pull_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_releases` (
  `id` int NOT NULL AUTO_INCREMENT,
  `repo_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `tag_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `published_at` bigint NOT NULL,
  `is_prerelease` tinyint NOT NULL DEFAULT '0',
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_release` (`repo_id`,`tag_ref`),
  KEY `idx_git_releases_time` (`repo_id`,`published_at`),
  KEY `fk_git_release_workspace` (`workspace_id`),
  CONSTRAINT `fk_git_release_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_git_release_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `git_repos` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `credential_id` int DEFAULT NULL,
  `provider` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'github',
  `slug_ref` char(32) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint NOT NULL DEFAULT '1',
  `sort_order` int NOT NULL DEFAULT '0',
  `default_branch` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `last_sync_at` bigint DEFAULT NULL,
  `last_sync_error` text COLLATE utf8mb4_general_ci,
  `sync_state` text COLLATE utf8mb4_general_ci,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_git_repo` (`workspace_id`,`slug_ref`),
  KEY `idx_git_repos_due` (`enabled`,`last_sync_at`),
  KEY `fk_git_repo_credential` (`credential_id`),
  CONSTRAINT `fk_git_repo_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `instance_settings` (
  `name` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `origin` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `value` text COLLATE utf8mb4_general_ci NOT NULL,
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated_by` int DEFAULT NULL,
  PRIMARY KEY (`name`,`origin`),
  KEY `fk_instance_settings_user` (`updated_by`),
  CONSTRAINT `fk_instance_settings_user` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `item_role_grants` (
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `item_id` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `role_id` int NOT NULL,
  `access` varchar(8) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `extra_overrides` json DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`feature`,`item_id`,`role_id`),
  KEY `idx_item_grants_role` (`role_id`),
  CONSTRAINT `fk_item_grant_role` FOREIGN KEY (`role_id`) REFERENCES `workspace_roles` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_item_grant_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `item_shares` (
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `item_id` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `home_workspace_id` int NOT NULL,
  `shared_by_user_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `sort_order` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`workspace_id`,`feature`,`item_id`),
  KEY `idx_item_shares_home` (`home_workspace_id`,`feature`,`item_id`),
  KEY `fk_item_share_user` (`shared_by_user_id`),
  CONSTRAINT `fk_item_share_home` FOREIGN KEY (`home_workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_item_share_user` FOREIGN KEY (`shared_by_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_item_share_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `login_history` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `session_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `label` varchar(120) COLLATE utf8mb4_general_ci NOT NULL,
  `ip` varchar(45) COLLATE utf8mb4_general_ci NOT NULL,
  `steps` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `trusted` tinyint(1) NOT NULL,
  `logged_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_login_history_user` (`user_id`,`logged_at`),
  KEY `idx_login_history_logged` (`logged_at`),
  CONSTRAINT `fk_login_history_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `logs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `uid` int NOT NULL DEFAULT '0',
  `ip` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `source` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'system',
  `category` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `level` int NOT NULL DEFAULT '0',
  `action` varchar(64) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `description` text COLLATE utf8mb4_general_ci NOT NULL,
  `metadata` json DEFAULT NULL,
  `date` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_logs_uid` (`uid`),
  KEY `idx_logs_date` (`date`),
  KEY `idx_logs_source` (`source`),
  KEY `idx_logs_category` (`category`),
  KEY `idx_logs_action` (`action`),
  KEY `idx_logs_level` (`level`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `mail_accounts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `display_name_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `email_address_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `security_tier` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `auth_method` varchar(20) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'password',
  `enabled` tinyint NOT NULL DEFAULT '1',
  `allow_remote_images` tinyint NOT NULL DEFAULT '0',
  `sync_interval_seconds` int NOT NULL DEFAULT '600',
  `last_sync_at` bigint DEFAULT NULL,
  `last_sync_status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'ok',
  `last_error_at` bigint DEFAULT NULL,
  `last_sync_error_enc` text COLLATE utf8mb4_general_ci,
  `credentials_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_mail_accounts_user` (`user_id`),
  KEY `idx_mail_accounts_sync_due` (`enabled`,`security_tier`,`last_sync_at`),
  KEY `idx_mail_accounts_workspace` (`workspace_id`),
  CONSTRAINT `fk_mail_account_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mail_account_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `mail_folders` (
  `id` int NOT NULL AUTO_INCREMENT,
  `account_id` int NOT NULL,
  `parent_id` int DEFAULT NULL,
  `imap_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `name_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `special_use` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'other',
  `sort_order` int NOT NULL DEFAULT '0',
  `uid_validity` bigint DEFAULT NULL,
  `last_seen_uid` bigint DEFAULT NULL,
  `first_seen_uid` bigint DEFAULT NULL,
  `unread_count` int NOT NULL DEFAULT '0',
  `total_count` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_mail_folders_account` (`account_id`),
  KEY `fk_mail_folder_parent` (`parent_id`),
  CONSTRAINT `fk_mail_folder_account` FOREIGN KEY (`account_id`) REFERENCES `mail_accounts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mail_folder_parent` FOREIGN KEY (`parent_id`) REFERENCES `mail_folders` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `mail_messages` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `folder_id` int NOT NULL,
  `uid` bigint NOT NULL,
  `envelope_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `date` bigint NOT NULL,
  `seen` tinyint NOT NULL DEFAULT '0',
  `flagged` tinyint NOT NULL DEFAULT '0',
  `answered` tinyint NOT NULL DEFAULT '0',
  `has_attachments` tinyint NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mail_messages_folder_uid` (`folder_id`,`uid`),
  KEY `idx_mail_messages_folder_date` (`folder_id`,`date`),
  CONSTRAINT `fk_mail_message_folder` FOREIGN KEY (`folder_id`) REFERENCES `mail_folders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `mail_settings` (
  `workspace_id` int NOT NULL,
  `external_scan_enabled_default` tinyint NOT NULL DEFAULT '0',
  `trusted_image_domains` text COLLATE utf8mb4_general_ci,
  `body_render_mode` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'embedded',
  PRIMARY KEY (`workspace_id`),
  CONSTRAINT `fk_mail_settings_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `note_folders` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_note_folders_user` (`user_id`),
  KEY `idx_note_folders_workspace` (`workspace_id`),
  CONSTRAINT `fk_note_folder_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_note_folder_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `notes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `folder_id` int DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `is_private` tinyint NOT NULL DEFAULT '0',
  `archived_at` bigint DEFAULT NULL,
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_notes_user` (`user_id`),
  KEY `idx_notes_workspace` (`workspace_id`),
  KEY `idx_notes_folder` (`folder_id`),
  KEY `idx_notes_archived` (`user_id`,`archived_at`),
  CONSTRAINT `fk_note_folder` FOREIGN KEY (`folder_id`) REFERENCES `note_folders` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_note_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_note_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `notification_channels` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `label_enc` text COLLATE utf8mb4_general_ci,
  `target_enc` text COLLATE utf8mb4_general_ci,
  `mail_account_id` int DEFAULT NULL,
  `enabled` tinyint NOT NULL DEFAULT '1',
  `position` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_notif_channels_ws_feature` (`workspace_id`,`feature`,`position`),
  CONSTRAINT `fk_notif_channel_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `notification_route_channels` (
  `route_id` int NOT NULL,
  `channel_id` int NOT NULL,
  PRIMARY KEY (`route_id`,`channel_id`),
  KEY `idx_notif_rc_channel` (`channel_id`),
  CONSTRAINT `fk_notif_rc_channel` FOREIGN KEY (`channel_id`) REFERENCES `notification_channels` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notif_rc_route` FOREIGN KEY (`route_id`) REFERENCES `notification_routes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `notification_routes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `item_id` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_notif_route` (`workspace_id`,`feature`,`item_id`),
  CONSTRAINT `fk_notif_route_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `password_resets` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `token_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `expires_at` bigint NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_password_reset_user` (`user_id`),
  UNIQUE KEY `uniq_password_reset_token` (`token_hash`),
  KEY `idx_password_reset_expires` (`expires_at`),
  CONSTRAINT `fk_password_resets_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `passwords` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `date` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_passwords_user` (`user_id`),
  KEY `idx_passwords_workspace` (`workspace_id`),
  CONSTRAINT `fk_password_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_password_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `pending_signups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(320) COLLATE utf8mb4_general_ci NOT NULL,
  `username` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `token_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `watch_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `plan` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `opened_at` bigint DEFAULT NULL,
  `completed_at` bigint DEFAULT NULL,
  `expires_at` bigint NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `terms_accepted_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_pending_signup_email` (`email`),
  UNIQUE KEY `uniq_pending_signup_token` (`token_hash`),
  UNIQUE KEY `uniq_pending_signup_watch` (`watch_hash`),
  KEY `idx_pending_signup_username` (`username`),
  KEY `idx_pending_signup_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_audience_links` (
  `project_id` int NOT NULL,
  `site_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`site_id`),
  KEY `idx_project_audience_links_site` (`site_id`),
  KEY `fk_pal_workspace` (`workspace_id`),
  CONSTRAINT `fk_pal_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pal_site` FOREIGN KEY (`site_id`) REFERENCES `audience_sites` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pal_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_card_deps` (
  `card_id` int NOT NULL,
  `blocked_by_card_id` int NOT NULL,
  `project_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`card_id`,`blocked_by_card_id`),
  KEY `idx_card_deps_blocker` (`blocked_by_card_id`),
  KEY `fk_dep_project` (`project_id`),
  CONSTRAINT `fk_dep_blocker` FOREIGN KEY (`blocked_by_card_id`) REFERENCES `project_cards` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_dep_card` FOREIGN KEY (`card_id`) REFERENCES `project_cards` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_dep_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_card_reads` (
  `card_id` int NOT NULL,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `last_read_message_id` bigint NOT NULL DEFAULT '0',
  `read_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`card_id`,`user_id`),
  KEY `idx_card_reads_user` (`user_id`,`workspace_id`),
  KEY `fk_read_workspace` (`workspace_id`),
  CONSTRAINT `fk_read_card` FOREIGN KEY (`card_id`) REFERENCES `project_cards` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_read_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_read_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_cards` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `column_id` int DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `author_user_id` int DEFAULT NULL,
  `assignee_user_id` int DEFAULT NULL,
  `priority` tinyint NOT NULL DEFAULT '0',
  `start_date` bigint DEFAULT NULL,
  `due_date` bigint DEFAULT NULL,
  `estimate_minutes` int DEFAULT NULL,
  `required_open_count` int NOT NULL DEFAULT '0',
  `milestone_id` int DEFAULT NULL,
  `archived_at` bigint DEFAULT NULL,
  `message_count` int NOT NULL DEFAULT '0',
  `last_message_at` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_project_cards_column` (`column_id`,`archived_at`,`sort_order`),
  KEY `idx_project_cards_project` (`project_id`,`archived_at`),
  KEY `idx_project_cards_assignee` (`workspace_id`,`assignee_user_id`,`archived_at`),
  KEY `idx_project_cards_dates` (`project_id`,`due_date`),
  KEY `fk_card_milestone` (`milestone_id`),
  KEY `fk_card_author` (`author_user_id`),
  KEY `fk_card_assignee` (`assignee_user_id`),
  CONSTRAINT `fk_card_assignee` FOREIGN KEY (`assignee_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_card_author` FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_card_column` FOREIGN KEY (`column_id`) REFERENCES `project_columns` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_card_milestone` FOREIGN KEY (`milestone_id`) REFERENCES `project_milestones` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_card_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_card_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_columns` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `counts_as_done` tinyint NOT NULL DEFAULT '0',
  `wip_limit` int DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_project_columns_project` (`project_id`,`sort_order`),
  KEY `fk_column_workspace` (`workspace_id`),
  CONSTRAINT `fk_column_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_column_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_database_links` (
  `project_id` int NOT NULL,
  `database_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`database_id`),
  KEY `idx_project_database_links_db` (`database_id`),
  KEY `fk_pdl_workspace` (`workspace_id`),
  CONSTRAINT `fk_pdl_database` FOREIGN KEY (`database_id`) REFERENCES `database_connections` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pdl_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pdl_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_deploy_links` (
  `project_id` int NOT NULL,
  `target_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`target_id`),
  KEY `idx_project_deploy_links_target` (`target_id`),
  KEY `fk_pdpl_workspace` (`workspace_id`),
  CONSTRAINT `fk_pdpl_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pdpl_target` FOREIGN KEY (`target_id`) REFERENCES `deploy_targets` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pdpl_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_events` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `actor_user_id` int DEFAULT NULL,
  `kind` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `ref_type` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `ref_id` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_project_events_project` (`project_id`,`created`),
  KEY `fk_event_workspace` (`workspace_id`),
  KEY `fk_event_actor` (`actor_user_id`),
  CONSTRAINT `fk_event_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_event_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_messages` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `card_id` int NOT NULL,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `author_user_id` int DEFAULT NULL,
  `mentions` json DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `edited` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_project_messages_card` (`card_id`,`id`),
  KEY `fk_message_project` (`project_id`),
  KEY `fk_message_workspace` (`workspace_id`),
  KEY `fk_message_author` (`author_user_id`),
  CONSTRAINT `fk_message_author` FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_message_card` FOREIGN KEY (`card_id`) REFERENCES `project_cards` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_message_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_message_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_milestones` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `due_date` bigint NOT NULL,
  `reached_at` bigint DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_project_milestones_project` (`project_id`,`due_date`),
  KEY `fk_milestone_workspace` (`workspace_id`),
  CONSTRAINT `fk_milestone_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_milestone_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_repo_links` (
  `project_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `repo_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`repo_id`),
  KEY `idx_project_repo_links_repo` (`repo_id`),
  KEY `fk_prl_workspace` (`workspace_id`),
  CONSTRAINT `fk_prl_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_prl_repo` FOREIGN KEY (`repo_id`) REFERENCES `git_repos` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_prl_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `project_uptime_links` (
  `project_id` int NOT NULL,
  `service_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`project_id`,`service_id`),
  KEY `idx_project_uptime_links_service` (`service_id`),
  KEY `fk_pul_workspace` (`workspace_id`),
  CONSTRAINT `fk_pul_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pul_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pul_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `projects` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `user_id` int DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
  `security_tier` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open',
  `version_source` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'manual',
  `show_overview` tinyint NOT NULL DEFAULT '0',
  `show_timeline` tinyint NOT NULL DEFAULT '1',
  `sort_order` int NOT NULL DEFAULT '0',
  `start_date` bigint DEFAULT NULL,
  `due_date` bigint DEFAULT NULL,
  `archived_at` bigint DEFAULT NULL,
  `content` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_projects_workspace` (`workspace_id`,`archived_at`,`sort_order`),
  KEY `fk_project_user` (`user_id`),
  CONSTRAINT `fk_project_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_project_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `quota_pauses` (
  `quota_key` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `item_id` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `owner_user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`quota_key`,`item_id`),
  KEY `idx_quota_pauses_owner` (`owner_user_id`),
  KEY `fk_quota_pauses_ws` (`workspace_id`),
  CONSTRAINT `fk_quota_pauses_owner` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_quota_pauses_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `quota_rechecks` (
  `owner_user_id` int NOT NULL,
  `due_at` bigint NOT NULL,
  PRIMARY KEY (`owner_user_id`),
  KEY `idx_quota_rechecks_due` (`due_at`),
  CONSTRAINT `fk_quota_rechecks_owner` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `refresh_tokens` (
  `jti` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` int NOT NULL,
  `session_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `token_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `expires_at` bigint NOT NULL,
  `created_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  `revoked_at` bigint DEFAULT NULL,
  PRIMARY KEY (`jti`),
  KEY `idx_refresh_tokens_user` (`user_id`),
  KEY `idx_refresh_tokens_session` (`session_id`),
  CONSTRAINT `fk_refresh_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `remote_instances` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `label` varchar(60) COLLATE utf8mb4_general_ci NOT NULL,
  `origin` varchar(255) COLLATE utf8mb4_general_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_remote_instance_origin` (`user_id`,`origin`),
  KEY `idx_remote_instances_user` (`user_id`,`sort_order`),
  CONSTRAINT `fk_remote_instance_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sentinel_allowlist` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `rule` varchar(48) COLLATE utf8mb4_general_ci NOT NULL,
  `subject` varchar(512) COLLATE utf8mb4_general_ci NOT NULL,
  `subject_hash` binary(32) NOT NULL,
  `reason` varchar(255) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_by` int NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_allow` (`workspace_id`,`device_id`,`rule`,`subject_hash`),
  KEY `idx_allow_lookup` (`workspace_id`,`rule`),
  KEY `fk_allow_device` (`device_id`),
  KEY `fk_allow_user` (`created_by`),
  CONSTRAINT `fk_allow_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_allow_user` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_allow_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `server_auth_salt` (
  `id` tinyint NOT NULL DEFAULT '1',
  `salt` binary(16) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_server_auth_salt_single` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `server_ref_key` (
  `id` tinyint NOT NULL DEFAULT '1',
  `sealed` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `chk_server_ref_key_single` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `site_maintenance` (
  `id` tinyint NOT NULL DEFAULT '1',
  `active` tinyint(1) NOT NULL DEFAULT '0',
  `message` varchar(1000) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `env_notice_dismissed` tinyint(1) NOT NULL DEFAULT '0',
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated_by` int DEFAULT NULL,
  `priority` tinyint(1) NOT NULL DEFAULT '0',
  `priority_updated` bigint DEFAULT NULL,
  `priority_by` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk_site_maintenance_user` (`updated_by`),
  KEY `fk_site_maintenance_priority_user` (`priority_by`),
  CONSTRAINT `fk_site_maintenance_priority_user` FOREIGN KEY (`priority_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_site_maintenance_user` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `chk_site_maintenance_single` CHECK ((`id` = 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_device_files` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `rel_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `rel_path_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'file',
  `hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `size` bigint NOT NULL,
  `mtime` bigint NOT NULL,
  `mode` smallint DEFAULT NULL,
  `synced_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_sync_device_file` (`share_id`,`device_id`,`rel_path_hash`),
  KEY `idx_sync_device_files_device` (`device_id`),
  CONSTRAINT `fk_sdf_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sdf_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_events` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `rel_path` varchar(1024) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `message` varchar(500) COLLATE utf8mb4_general_ci NOT NULL,
  `level` enum('error','notice') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'error',
  `count` int unsigned NOT NULL DEFAULT '1',
  `first_seen` bigint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `resolved` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sync_events_share` (`share_id`,`created`),
  KEY `fk_sync_event_device` (`device_id`),
  KEY `idx_sync_events_open` (`share_id`,`resolved`,`created`),
  CONSTRAINT `fk_sync_event_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sync_event_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_exclusions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `pattern` varchar(512) COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_sync_exclusions_share` (`share_id`),
  CONSTRAINT `fk_sync_exclusion_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_files` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `rel_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `rel_path_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'file',
  `hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `size` bigint NOT NULL,
  `mtime` bigint NOT NULL,
  `mode` smallint DEFAULT NULL,
  `source_device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `state` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'present',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_sync_file` (`share_id`,`rel_path_hash`),
  KEY `idx_sync_files_hash` (`share_id`,`hash`),
  KEY `fk_sync_file_device` (`source_device_id`),
  KEY `idx_sync_files_stats` (`share_id`,`state`,`size`),
  KEY `idx_sync_files_updated` (`share_id`,`updated`),
  KEY `idx_sync_files_path` (`share_id`,`rel_path`(255)),
  CONSTRAINT `fk_sync_file_device` FOREIGN KEY (`source_device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sync_file_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_meta` (
  `k` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `v` text COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`k`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_sessions` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `state` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'scanning',
  `files_total` int NOT NULL DEFAULT '0',
  `bytes_total` bigint NOT NULL DEFAULT '0',
  `files_done` int NOT NULL DEFAULT '0',
  `bytes_done` bigint NOT NULL DEFAULT '0',
  `error` varchar(500) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `started` bigint NOT NULL DEFAULT (unix_timestamp()),
  `finished` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sync_sessions_share` (`share_id`,`started`),
  KEY `fk_sync_session_device` (`device_id`),
  CONSTRAINT `fk_sync_session_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sync_session_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_share_devices` (
  `id` int NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `device_id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `local_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
  `last_sync_at` bigint DEFAULT NULL,
  `baseline_fingerprint` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `planned_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_sync_share_device` (`share_id`,`device_id`),
  KEY `idx_sync_share_devices_device` (`device_id`),
  CONSTRAINT `fk_ssd_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ssd_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_shares` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `name` varchar(120) COLLATE utf8mb4_general_ci NOT NULL,
  `storage_key` varchar(100) COLLATE utf8mb4_general_ci NOT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
  `sort_order` int NOT NULL DEFAULT '0',
  `backup_prune_enabled` tinyint NOT NULL DEFAULT '0',
  `backup_limit_bytes` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  `conflict_policy` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'newest',
  `snapshot_enabled` tinyint NOT NULL DEFAULT '1',
  `snapshot_interval_hours` int NOT NULL DEFAULT '24',
  `snapshot_keep_days` int NOT NULL DEFAULT '30',
  `rate_up_bps` bigint DEFAULT NULL,
  `rate_down_bps` bigint DEFAULT NULL,
  `trash_keep_days` int NOT NULL DEFAULT '7',
  `integrity_scan_enabled` tinyint NOT NULL DEFAULT '1',
  `sensitive_writes` tinyint NOT NULL DEFAULT '0',
  `sensitive_report` tinyint NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_sync_shares_storage_key` (`storage_key`),
  KEY `idx_sync_shares_user` (`user_id`),
  KEY `fk_sync_share_workspace` (`workspace_id`),
  CONSTRAINT `fk_sync_share_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sync_share_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_snapshot_files` (
  `snapshot_id` bigint NOT NULL,
  `rel_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `rel_path_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `kind` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'file',
  `hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `size` bigint NOT NULL,
  `mtime` bigint NOT NULL,
  `mode` smallint DEFAULT NULL,
  PRIMARY KEY (`snapshot_id`,`rel_path_hash`),
  KEY `idx_sync_snapshot_files_hash` (`hash`),
  CONSTRAINT `fk_sync_snapshot_file_snapshot` FOREIGN KEY (`snapshot_id`) REFERENCES `sync_snapshots` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_snapshots` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'auto',
  `label` varchar(120) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `file_count` int NOT NULL DEFAULT '0',
  `total_bytes` bigint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_sync_snapshots_share` (`share_id`,`created`),
  CONSTRAINT `fk_sync_snapshot_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `sync_versions` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `share_id` int NOT NULL,
  `rel_path` varchar(1024) COLLATE utf8mb4_general_ci NOT NULL,
  `hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `size` bigint NOT NULL,
  `mtime` bigint DEFAULT NULL,
  `source_device_id` char(36) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `reason` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_sync_versions_share` (`share_id`,`created`),
  KEY `idx_sync_versions_hash` (`share_id`,`hash`),
  KEY `fk_sync_version_device` (`source_device_id`),
  KEY `idx_sync_versions_size` (`share_id`,`size`),
  CONSTRAINT `fk_sync_version_device` FOREIGN KEY (`source_device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_sync_version_share` FOREIGN KEY (`share_id`) REFERENCES `sync_shares` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `trusted_browsers` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `token_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `label` varchar(120) COLLATE utf8mb4_general_ci NOT NULL,
  `created_at` bigint NOT NULL,
  `last_used_at` bigint NOT NULL,
  `expires_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_trusted_browsers_token` (`token_hash`),
  KEY `idx_trusted_browsers_user` (`user_id`),
  CONSTRAINT `fk_trusted_browsers_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `uptime_checks` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `service_id` int NOT NULL,
  `checked_at` bigint NOT NULL,
  `up` tinyint NOT NULL,
  `integrity_down` tinyint NOT NULL DEFAULT '0',
  `http_status` int DEFAULT NULL,
  `response_ms` int DEFAULT NULL,
  `error` text COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`id`),
  KEY `idx_uptime_checks_service` (`service_id`,`checked_at`),
  CONSTRAINT `fk_uptime_check_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `uptime_daily` (
  `service_id` int NOT NULL,
  `day` bigint NOT NULL,
  `checks` int NOT NULL DEFAULT '0',
  `up_checks` int NOT NULL DEFAULT '0',
  `integrity_down` int NOT NULL DEFAULT '0',
  `total_ms` bigint NOT NULL DEFAULT '0',
  `ms_samples` int NOT NULL DEFAULT '0',
  `min_ms` int DEFAULT NULL,
  `max_ms` int DEFAULT NULL,
  PRIMARY KEY (`service_id`,`day`),
  CONSTRAINT `fk_uptime_daily_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `uptime_incidents` (
  `id` int NOT NULL AUTO_INCREMENT,
  `service_id` int NOT NULL,
  `started_at` bigint NOT NULL,
  `ended_at` bigint DEFAULT NULL,
  `http_status` int DEFAULT NULL,
  `integrity_down` tinyint NOT NULL DEFAULT '0',
  `error` text COLLATE utf8mb4_general_ci,
  `notified` tinyint NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_uptime_incidents_service` (`service_id`,`started_at`),
  CONSTRAINT `fk_uptime_incident_service` FOREIGN KEY (`service_id`) REFERENCES `uptime_services` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `uptime_services` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `content` text COLLATE utf8mb4_general_ci NOT NULL,
  `method` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'GET',
  `expected_status` int DEFAULT NULL,
  `interval_seconds` int NOT NULL DEFAULT '60',
  `timeout_seconds` int NOT NULL DEFAULT '10',
  `failure_threshold` int NOT NULL DEFAULT '2',
  `retention_days` int DEFAULT NULL,
  `enabled` tinyint NOT NULL DEFAULT '1',
  `sort_order` int NOT NULL DEFAULT '0',
  `status` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'unknown',
  `consecutive_failures` int NOT NULL DEFAULT '0',
  `last_checked_at` bigint DEFAULT NULL,
  `last_response_ms` int DEFAULT NULL,
  `last_http_status` int DEFAULT NULL,
  `last_error` text COLLATE utf8mb4_general_ci,
  `baseline_enc` text COLLATE utf8mb4_general_ci,
  `integrity_interval_seconds` int DEFAULT NULL,
  `integrity_checked_at` bigint DEFAULT NULL,
  `integrity_failures` int NOT NULL DEFAULT '0',
  `integrity_verdict` text COLLATE utf8mb4_general_ci,
  `integrity_pending_since` bigint DEFAULT NULL,
  `deploy_hook_hash` char(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `deploy_hook_enc` text COLLATE utf8mb4_general_ci,
  `deploy_hook_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_uptime_services_deploy_hook` (`deploy_hook_hash`),
  KEY `idx_uptime_services_user` (`user_id`),
  KEY `idx_uptime_services_due` (`enabled`,`last_checked_at`),
  KEY `fk_uptime_service_workspace` (`workspace_id`),
  CONSTRAINT `fk_uptime_service_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_uptime_service_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_2fa` (
  `user_id` int NOT NULL,
  `secret_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `enabled` tinyint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `confirmed_at` bigint DEFAULT NULL,
  `last_used_counter` bigint DEFAULT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_2fa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_2fa_backup_codes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `code_hash` char(64) COLLATE utf8mb4_general_ci NOT NULL,
  `used_at` bigint DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_2fa_backup_user` (`user_id`),
  CONSTRAINT `fk_2fa_backup_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_client_keys` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `kid` int unsigned NOT NULL,
  `state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'current',
  `wrapped` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `recovery_wrapped` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `escrow` text COLLATE utf8mb4_general_ci,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_user_client_keys` (`user_id`,`kid`),
  CONSTRAINT `fk_user_client_keys_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_hidden_notices` (
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `feature` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `item_id` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`user_id`,`workspace_id`,`feature`,`item_id`),
  KEY `idx_user_hidden_notices_item` (`workspace_id`,`feature`,`item_id`),
  CONSTRAINT `fk_user_hidden_notices_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_hidden_notices_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_identity_keys` (
  `user_id` int NOT NULL,
  `public_key` char(43) COLLATE utf8mb4_general_ci NOT NULL,
  `wrapped` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `recovery_wrapped` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_user_identity_keys_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_identity_pins` (
  `user_id` int NOT NULL,
  `sealed` mediumtext COLLATE utf8mb4_general_ci NOT NULL,
  `revision` int unsigned NOT NULL DEFAULT '1',
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_user_identity_pins_identity` FOREIGN KEY (`user_id`) REFERENCES `user_identity_keys` (`user_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_phones` (
  `user_id` int NOT NULL,
  `phone_sealed` text COLLATE utf8mb4_general_ci NOT NULL,
  `verified_at` bigint NOT NULL,
  `sms_check` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_user_phones_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `user_secret_keys` (
  `user_id` int NOT NULL,
  `dek_wrapped` text COLLATE utf8mb4_general_ci NOT NULL,
  `open_dek_wrapped` text COLLATE utf8mb4_general_ci,
  `wrap_mode` enum('server','password') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'server',
  `kdf_salt` varbinary(32) DEFAULT NULL,
  `recovery_wrapped` text COLLATE utf8mb4_general_ci,
  `recovery_salt` varbinary(32) DEFAULT NULL,
  `recovery_version` int NOT NULL DEFAULT '1',
  `version` int NOT NULL DEFAULT '1',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_secret_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(320) COLLATE utf8mb4_general_ci NOT NULL,
  `username` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `password_hash` text COLLATE utf8mb4_general_ci NOT NULL,
  `auth_scheme` enum('password','key') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'password',
  `avatar` mediumtext COLLATE utf8mb4_general_ci NOT NULL DEFAULT (_utf8mb4'default-user.png'),
  `color` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '',
  `role` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'user',
  `status` enum('active','suspended') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'active',
  `personal_workspace_id` int NOT NULL,
  `default_workspace_id` int DEFAULT NULL,
  `settings` json NOT NULL,
  `re_auth_interval` int DEFAULT NULL,
  `step_up_interval` int unsigned NOT NULL DEFAULT '900',
  `login_email_check` tinyint(1) NOT NULL DEFAULT '1',
  `last_login` bigint NOT NULL DEFAULT '0',
  `last_seen` bigint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `terms_accepted_at` bigint DEFAULT NULL,
  `e2e_run` varchar(48) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  UNIQUE KEY `username` (`username`),
  UNIQUE KEY `uniq_personal_workspace` (`personal_workspace_id`),
  KEY `fk_user_default_workspace` (`default_workspace_id`),
  KEY `idx_users_e2e_run` (`e2e_run`),
  CONSTRAINT `fk_user_default_workspace` FOREIGN KEY (`default_workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `weather_locations` (
  `id` char(36) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `label` varchar(120) COLLATE utf8mb4_general_ci NOT NULL,
  `latitude` double NOT NULL,
  `longitude` double NOT NULL,
  `format` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'current',
  `days` int NOT NULL DEFAULT '7',
  `provider` varchar(32) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'open-meteo',
  `position` int NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `is_primary` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_weather_user` (`user_id`),
  KEY `idx_weather_workspace` (`workspace_id`),
  CONSTRAINT `fk_weather_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_weather_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `weather_provider_keys` (
  `workspace_id` int NOT NULL,
  `provider` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `key_enc` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`workspace_id`,`provider`),
  CONSTRAINT `fk_weatherkey_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_client_keys` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `kid` int unsigned NOT NULL,
  `state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'current',
  `escrow` text COLLATE utf8mb4_general_ci,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_workspace_client_keys` (`workspace_id`,`kid`),
  CONSTRAINT `fk_workspace_client_keys_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_feature_keys` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `feature` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `kid` int unsigned NOT NULL,
  `state` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'current',
  `created_by` int DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_workspace_feature_keys` (`workspace_id`,`kid`),
  KEY `idx_workspace_feature_keys_feature` (`workspace_id`,`feature`),
  KEY `fk_workspace_feature_keys_by` (`created_by`),
  CONSTRAINT `fk_workspace_feature_keys_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_workspace_feature_keys_feature` FOREIGN KEY (`workspace_id`, `feature`) REFERENCES `workspace_sealed_features` (`workspace_id`, `feature`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_invitations` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `email` varchar(320) COLLATE utf8mb4_general_ci NOT NULL,
  `role_id` int DEFAULT NULL,
  `invited_by` int NOT NULL,
  `created_at` bigint NOT NULL,
  `expires_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_workspace_invitation` (`workspace_id`,`email`),
  KEY `idx_workspace_invitations_email` (`email`),
  KEY `fk_invitation_role` (`role_id`),
  KEY `fk_invitation_inviter` (`invited_by`),
  CONSTRAINT `fk_invitation_inviter` FOREIGN KEY (`invited_by`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_invitation_role` FOREIGN KEY (`role_id`) REFERENCES `workspace_roles` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_invitation_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_key_departures` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `feature` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `user_id` int DEFAULT NULL,
  `left_at` bigint NOT NULL,
  `renewed_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_workspace_key_departures_feature` (`workspace_id`,`feature`),
  KEY `fk_workspace_key_departures_user` (`user_id`),
  CONSTRAINT `fk_workspace_key_departures_feature` FOREIGN KEY (`workspace_id`, `feature`) REFERENCES `workspace_sealed_features` (`workspace_id`, `feature`) ON DELETE CASCADE,
  CONSTRAINT `fk_workspace_key_departures_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_member_keys` (
  `key_id` bigint NOT NULL,
  `workspace_id` int NOT NULL,
  `user_id` int NOT NULL,
  `sealed` varchar(160) COLLATE utf8mb4_general_ci NOT NULL,
  `sender_key` char(43) COLLATE utf8mb4_general_ci NOT NULL,
  `sealed_by` int DEFAULT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`key_id`,`user_id`),
  KEY `idx_workspace_member_keys_user` (`user_id`),
  KEY `idx_workspace_member_keys_ws` (`workspace_id`),
  KEY `fk_workspace_member_keys_by` (`sealed_by`),
  CONSTRAINT `fk_workspace_member_keys_by` FOREIGN KEY (`sealed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_workspace_member_keys_key` FOREIGN KEY (`key_id`) REFERENCES `workspace_feature_keys` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_workspace_member_keys_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_workspace_member_keys_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_members` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `workspace_id` int NOT NULL,
  `role_id` int DEFAULT NULL,
  `date` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_member` (`user_id`,`workspace_id`),
  UNIQUE KEY `uniq_workspace_member` (`workspace_id`,`user_id`),
  KEY `idx_workspace_members_user` (`user_id`),
  KEY `idx_workspace_members_workspace` (`workspace_id`),
  KEY `fk_member_role` (`role_id`),
  CONSTRAINT `fk_member_role` FOREIGN KEY (`role_id`) REFERENCES `workspace_roles` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_roles` (
  `id` int NOT NULL AUTO_INCREMENT,
  `workspace_id` int NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `color` char(7) COLLATE utf8mb4_general_ci NOT NULL DEFAULT '#22d3ee',
  `position` int NOT NULL DEFAULT '0',
  `capabilities` json NOT NULL,
  `features` json NOT NULL,
  `all_features` tinyint NOT NULL DEFAULT '0',
  `is_default` tinyint NOT NULL DEFAULT '0',
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`id`),
  KEY `idx_workspace_roles_ws` (`workspace_id`,`position`),
  CONSTRAINT `fk_role_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_sealed_features` (
  `workspace_id` int NOT NULL,
  `feature` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `enabled_by` int DEFAULT NULL,
  `enabled_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  `unsealing_at` bigint DEFAULT NULL,
  PRIMARY KEY (`workspace_id`,`feature`),
  KEY `fk_workspace_sealed_features_by` (`enabled_by`),
  CONSTRAINT `fk_workspace_sealed_features_by` FOREIGN KEY (`enabled_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_workspace_sealed_features_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_secret_keys` (
  `workspace_id` int NOT NULL,
  `dek_wrapped` text COLLATE utf8mb4_general_ci NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `updated` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`workspace_id`),
  CONSTRAINT `fk_workspace_dek` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspace_spent_keys` (
  `workspace_id` int NOT NULL,
  `kid` int unsigned NOT NULL,
  `feature` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `lost` tinyint(1) NOT NULL DEFAULT '0',
  `spent_at` bigint NOT NULL DEFAULT (unix_timestamp()),
  PRIMARY KEY (`workspace_id`,`kid`),
  CONSTRAINT `fk_workspace_spent_keys_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE `workspaces` (
  `id` int NOT NULL AUTO_INCREMENT,
  `kind` enum('personal','shared') COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'shared',
  `name` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `logo` varchar(256) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'default-workspace.png',
  `owner_user_id` int NOT NULL,
  `features` json NOT NULL,
  `created` bigint NOT NULL DEFAULT (unix_timestamp()),
  `theme` mediumtext COLLATE utf8mb4_general_ci,
  `home_layout` mediumtext COLLATE utf8mb4_general_ci,
  PRIMARY KEY (`id`),
  KEY `idx_workspaces_owner` (`owner_user_id`,`kind`),
  CONSTRAINT `fk_workspace_owner` FOREIGN KEY (`owner_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
