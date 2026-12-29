-- CreateTable
CREATE TABLE "jellyfin_links" (
    "user_id" TEXT NOT NULL,
    "jellyfin_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMPTZ(3),

    CONSTRAINT "jellyfin_links_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "jellyfin_plays" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "series" TEXT,
    "seconds" INTEGER NOT NULL,
    "played_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "jellyfin_plays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jellyfin_items" (
    "id" TEXT NOT NULL,
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jellyfin_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jellyfin_links_jellyfin_id_key" ON "jellyfin_links"("jellyfin_id");

-- CreateIndex
CREATE INDEX "jellyfin_plays_user_id_played_at_idx" ON "jellyfin_plays"("user_id", "played_at");

-- AddForeignKey
ALTER TABLE "jellyfin_plays" ADD CONSTRAINT "jellyfin_plays_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "jellyfin_links"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
