CREATE TABLE `mcp_write_lock` (
	`scope` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`acquired_at` integer NOT NULL
);
