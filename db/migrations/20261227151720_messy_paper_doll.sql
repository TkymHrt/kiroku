-- void:allow-destructive
-- Archive the legacy summaries and verify the SQL backup before applying.
DROP TABLE `diary_summaries`;
--> statement-breakpoint
DROP TABLE `summary_history`;
--> statement-breakpoint
DROP TABLE `summary_mutation_receipts`;
