CREATE TABLE `agent_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`api_key_id` text,
	`kind` text NOT NULL,
	`impact` text NOT NULL,
	`tool_name` text,
	`task` text NOT NULL,
	`description` text NOT NULL,
	`client_name` text,
	`client_version` text,
	`server_version` text NOT NULL,
	`content_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_feedback_user_created_idx` ON `agent_feedback` (`user_id`,`created_at`);