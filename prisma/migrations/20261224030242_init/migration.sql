-- CreateEnum
CREATE TYPE "content_state" AS ENUM ('STORED', 'EXCLUDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "session_kind" AS ENUM ('VOICE', 'ONLINE', 'GAME');

-- CreateEnum
CREATE TYPE "session_end" AS ENUM ('OBSERVED', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "case_type" AS ENUM ('WARN', 'NOTE', 'TIMEOUT', 'UNTIMEOUT', 'KICK', 'BAN', 'UNBAN', 'PURGE', 'SLOWMODE', 'LOCK', 'UNLOCK', 'LOCKDOWN', 'LOCKDOWN_LIFT', 'RECOVERY');

-- CreateEnum
CREATE TYPE "case_source" AS ENUM ('COMMAND', 'AUTOMOD', 'ESCALATION', 'SYSTEM', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "case_status" AS ENUM ('PENDING', 'APPLIED', 'FAILED', 'VOIDED');

-- CreateEnum
CREATE TYPE "snapshot_reason" AS ENUM ('SCHEDULED', 'MANUAL', 'LOCKDOWN', 'PRE_RECOVERY');

-- CreateEnum
CREATE TYPE "recovery_status" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'REJECTED');

-- CreateTable
CREATE TABLE "guilds" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "case_sequence" INTEGER NOT NULL DEFAULT 0,
    "observing_since" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "guilds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "members" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "is_bot" BOOLEAN NOT NULL DEFAULT false,
    "account_created_at" TIMESTAMPTZ(3) NOT NULL,
    "joined_at" TIMESTAMPTZ(3),
    "left_at" TIMESTAMPTZ(3),
    "join_count" INTEGER NOT NULL DEFAULT 0,
    "verified_at" TIMESTAMPTZ(3),
    "roles_selected_at" TIMESTAMPTZ(3),
    "onboarding_completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "members_pkey" PRIMARY KEY ("guild_id","user_id")
);

-- CreateTable
CREATE TABLE "privacy_opt_outs" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "privacy_opt_outs_pkey" PRIMARY KEY ("guild_id","user_id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "is_bot" BOOLEAN NOT NULL,
    "content" TEXT,
    "content_state" "content_state" NOT NULL,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "reply_to_id" TEXT,
    "recovered" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "edited_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_revisions" (
    "message_id" TEXT NOT NULL,
    "edited_at" TIMESTAMPTZ(3) NOT NULL,
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "previous" TEXT,

    CONSTRAINT "message_revisions_pkey" PRIMARY KEY ("message_id","edited_at")
);

-- CreateTable
CREATE TABLE "event_log" (
    "id" BIGSERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "user_id" TEXT,
    "actor_id" TEXT,
    "channel_id" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_sessions" (
    "id" UUID NOT NULL,
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" "session_kind" NOT NULL,
    "subject" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "start_observed" BOOLEAN NOT NULL,
    "observed_until" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" "session_end",
    "stream_seconds" INTEGER NOT NULL DEFAULT 0,
    "camera_seconds" INTEGER NOT NULL DEFAULT 0,
    "muted_seconds" INTEGER NOT NULL DEFAULT 0,
    "deafened_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "activity_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_user_stats" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "replies" INTEGER NOT NULL DEFAULT 0,
    "attachments" INTEGER NOT NULL DEFAULT 0,
    "edits" INTEGER NOT NULL DEFAULT 0,
    "deletions" INTEGER NOT NULL DEFAULT 0,
    "reactions_given" INTEGER NOT NULL DEFAULT 0,
    "reactions_received" INTEGER NOT NULL DEFAULT 0,
    "commands" INTEGER NOT NULL DEFAULT 0,
    "voice_seconds" INTEGER NOT NULL DEFAULT 0,
    "stream_seconds" INTEGER NOT NULL DEFAULT 0,
    "camera_seconds" INTEGER NOT NULL DEFAULT 0,
    "online_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_user_stats_pkey" PRIMARY KEY ("guild_id","user_id","day")
);

-- CreateTable
CREATE TABLE "daily_game_stats" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "game" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_game_stats_pkey" PRIMARY KEY ("guild_id","user_id","game","day")
);

-- CreateTable
CREATE TABLE "daily_channel_stats" (
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "voice_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_channel_stats_pkey" PRIMARY KEY ("guild_id","channel_id","day")
);

-- CreateTable
CREATE TABLE "flush_receipts" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flush_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "observation_gaps" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3) NOT NULL,
    "cause" TEXT NOT NULL,

    CONSTRAINT "observation_gaps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "heartbeat" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "beat_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "heartbeat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_cases" (
    "guild_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "type" "case_type" NOT NULL,
    "source" "case_source" NOT NULL,
    "status" "case_status" NOT NULL DEFAULT 'PENDING',
    "target_id" TEXT,
    "moderator_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "audit_entry_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "moderation_cases_pkey" PRIMARY KEY ("guild_id","number")
);

-- CreateTable
CREATE TABLE "case_edits" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "editor_id" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "edited_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_edits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_snapshots" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "reason" "snapshot_reason" NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hash" TEXT NOT NULL,
    "channels" JSONB NOT NULL,
    "hidden_channels" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "channel_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_locks" (
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "locked_by" TEXT NOT NULL,
    "locked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockdown_id" INTEGER,

    CONSTRAINT "channel_locks_pkey" PRIMARY KEY ("guild_id","channel_id")
);

-- CreateTable
CREATE TABLE "lockdowns" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "started_by" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_by" TEXT,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "lockdowns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_requests" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "snapshot_id" INTEGER NOT NULL,
    "recreate" BOOLEAN NOT NULL,
    "status" "recovery_status" NOT NULL DEFAULT 'PENDING',
    "requested_by" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "result" JSONB,

    CONSTRAINT "recovery_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_menus" (
    "id" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "style" TEXT NOT NULL,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "options" JSONB NOT NULL DEFAULT '[]',
    "channel_id" TEXT,
    "message_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_menus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_cache" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "api_cache_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "error_records" (
    "id" SERIAL NOT NULL,
    "source" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "stack" TEXT,
    "guild_id" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "error_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "members_guild_id_left_at_joined_at_idx" ON "members"("guild_id", "left_at", "joined_at");

-- CreateIndex
CREATE INDEX "messages_guild_id_created_at_idx" ON "messages"("guild_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_guild_id_author_id_created_at_idx" ON "messages"("guild_id", "author_id", "created_at");

-- CreateIndex
CREATE INDEX "messages_guild_id_channel_id_created_at_idx" ON "messages"("guild_id", "channel_id", "created_at");

-- CreateIndex
CREATE INDEX "message_revisions_guild_id_edited_at_idx" ON "message_revisions"("guild_id", "edited_at");

-- CreateIndex
CREATE INDEX "message_revisions_guild_id_author_id_idx" ON "message_revisions"("guild_id", "author_id");

-- CreateIndex
CREATE INDEX "event_log_guild_id_occurred_at_idx" ON "event_log"("guild_id", "occurred_at");

-- CreateIndex
CREATE INDEX "event_log_guild_id_category_occurred_at_idx" ON "event_log"("guild_id", "category", "occurred_at");

-- CreateIndex
CREATE INDEX "event_log_guild_id_type_occurred_at_idx" ON "event_log"("guild_id", "type", "occurred_at");

-- CreateIndex
CREATE INDEX "event_log_guild_id_user_id_occurred_at_idx" ON "event_log"("guild_id", "user_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "event_log_guild_id_key_key" ON "event_log"("guild_id", "key");

-- CreateIndex
CREATE INDEX "activity_sessions_ended_at_idx" ON "activity_sessions"("ended_at");

-- CreateIndex
CREATE INDEX "activity_sessions_guild_id_user_id_kind_started_at_idx" ON "activity_sessions"("guild_id", "user_id", "kind", "started_at");

-- CreateIndex
CREATE INDEX "activity_sessions_guild_id_kind_started_at_idx" ON "activity_sessions"("guild_id", "kind", "started_at");

-- CreateIndex
CREATE INDEX "daily_user_stats_guild_id_day_idx" ON "daily_user_stats"("guild_id", "day");

-- CreateIndex
CREATE INDEX "daily_game_stats_guild_id_day_idx" ON "daily_game_stats"("guild_id", "day");

-- CreateIndex
CREATE INDEX "daily_channel_stats_guild_id_day_idx" ON "daily_channel_stats"("guild_id", "day");

-- CreateIndex
CREATE INDEX "flush_receipts_created_at_idx" ON "flush_receipts"("created_at");

-- CreateIndex
CREATE INDEX "observation_gaps_guild_id_started_at_idx" ON "observation_gaps"("guild_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_cases_audit_entry_id_key" ON "moderation_cases"("audit_entry_id");

-- CreateIndex
CREATE INDEX "moderation_cases_guild_id_target_id_created_at_idx" ON "moderation_cases"("guild_id", "target_id", "created_at");

-- CreateIndex
CREATE INDEX "moderation_cases_guild_id_created_at_idx" ON "moderation_cases"("guild_id", "created_at");

-- CreateIndex
CREATE INDEX "moderation_cases_expires_at_idx" ON "moderation_cases"("expires_at");

-- CreateIndex
CREATE INDEX "case_edits_guild_id_number_idx" ON "case_edits"("guild_id", "number");

-- CreateIndex
CREATE INDEX "channel_snapshots_guild_id_created_at_idx" ON "channel_snapshots"("guild_id", "created_at");

-- CreateIndex
CREATE INDEX "channel_locks_lockdown_id_idx" ON "channel_locks"("lockdown_id");

-- CreateIndex
CREATE INDEX "lockdowns_guild_id_ended_at_idx" ON "lockdowns"("guild_id", "ended_at");

-- CreateIndex
CREATE INDEX "recovery_requests_guild_id_status_idx" ON "recovery_requests"("guild_id", "status");

-- CreateIndex
CREATE INDEX "recovery_requests_snapshot_id_idx" ON "recovery_requests"("snapshot_id");

-- CreateIndex
CREATE INDEX "role_menus_guild_id_idx" ON "role_menus"("guild_id");

-- CreateIndex
CREATE INDEX "api_cache_expires_at_idx" ON "api_cache"("expires_at");

-- CreateIndex
CREATE INDEX "error_records_occurred_at_idx" ON "error_records"("occurred_at");

-- AddForeignKey
ALTER TABLE "case_edits" ADD CONSTRAINT "case_edits_guild_id_number_fkey" FOREIGN KEY ("guild_id", "number") REFERENCES "moderation_cases"("guild_id", "number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_locks" ADD CONSTRAINT "channel_locks_lockdown_id_fkey" FOREIGN KEY ("lockdown_id") REFERENCES "lockdowns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_requests" ADD CONSTRAINT "recovery_requests_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "channel_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
