-- CreateEnum
CREATE TYPE "presence_state" AS ENUM ('ONLINE', 'IDLE', 'DND');

-- CreateEnum
CREATE TYPE "presence_activity" AS ENUM ('CUSTOM', 'PLAYING', 'WATCHING', 'LISTENING', 'COMPETING');

-- CreateTable
CREATE TABLE "bot_presence" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "state" "presence_state" NOT NULL DEFAULT 'ONLINE',
    "activity" "presence_activity" NOT NULL DEFAULT 'CUSTOM',
    "text" TEXT,

    CONSTRAINT "bot_presence_pkey" PRIMARY KEY ("id")
);

